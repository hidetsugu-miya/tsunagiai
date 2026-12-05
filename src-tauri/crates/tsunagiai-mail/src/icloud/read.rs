//! Every read is `EXAMINE` (read-only) and `BODY.PEEK`, so that reading changes nothing on iCloud: a mail that is only opened stays unread.

use std::{collections::HashSet, fmt};

use async_imap::{error::Error, types::Flag, Session};
use futures_util::TryStreamExt;
use mail_parser::MessageParser;
use tokio::io::{AsyncRead, AsyncWrite};

use super::{
    message::{node, parse, thread_detail, thread_item, Folder, Mail, Raw},
    threading::{
        find_group, group, group_with_linked, key_of, made_up_parts, thread_id, valid_key, Group,
        Node,
    },
};
use crate::gmail::{ThreadDetail, ThreadItem};

const INBOX_LIMIT: u32 = 50;
const SENT_WINDOW: u32 = 100;
const ROUNDS: usize = 3;
const IDS_PER_ROUND: usize = 20;
const MAX_THREAD_MAILS: usize = 200;

const FULL: &str = "(UID FLAGS INTERNALDATE BODY.PEEK[])";
/// A mail is not downloaded whole for its row: its header and the first 8192 bytes of its text are enough for the snippet.
pub(super) const ROW: &str = "(UID FLAGS INTERNALDATE BODY.PEEK[HEADER] BODY.PEEK[TEXT]<0.8192>)";
pub(super) const HEADERS: &str =
    "(UID INTERNALDATE BODY.PEEK[HEADER.FIELDS (MESSAGE-ID IN-REPLY-TO REFERENCES SUBJECT)])";

pub trait Io: AsyncRead + AsyncWrite + Unpin + Send + fmt::Debug {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send + fmt::Debug> Io for T {}

pub(super) fn failed(e: Error) -> String {
    format!("iCloud のメールを読めません: {e}")
}

async fn examine<S: Io>(
    session: &mut Session<S>,
    folder: Folder,
) -> Result<Option<async_imap::types::Mailbox>, String> {
    match session.examine(folder.name()).await {
        Ok(mailbox) => Ok(Some(mailbox)),
        Err(Error::No(_)) => Ok(None),
        Err(e) => Err(failed(e)),
    }
}

/// A mail asked for by `ROW` is its header followed by the head of its text, which reads as the mail cut short.
fn raw_of(folder: Folder, validity: u32, fetch: &async_imap::types::Fetch) -> Option<Raw> {
    Some(Raw {
        folder,
        uid: fetch.uid?,
        validity,
        seen: fetch.flags().any(|f| f == Flag::Seen),
        date_ms: fetch.internal_date().map_or(0, |d| d.timestamp_millis()),
        bytes: match fetch.body() {
            Some(body) => body.to_vec(),
            None => [fetch.header()?, fetch.text().unwrap_or_default()].concat(),
        },
    })
}

pub(super) async fn fetch<S: Io>(
    session: &mut Session<S>,
    folder: Folder,
    validity: u32,
    set: &str,
    by_uid: bool,
    query: &str,
) -> Result<Vec<Raw>, String> {
    let fetches: Vec<_> = if by_uid {
        session
            .uid_fetch(set, query)
            .await
            .map_err(failed)?
            .try_collect()
            .await
            .map_err(failed)?
    } else {
        session
            .fetch(set, query)
            .await
            .map_err(failed)?
            .try_collect()
            .await
            .map_err(failed)?
    };
    Ok(fetches
        .iter()
        .filter_map(|f| raw_of(folder, validity, f))
        .collect())
}

pub(super) fn uid_set(uids: &[u32]) -> String {
    uids.iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",")
}

pub(super) fn nodes_of(parser: &MessageParser, raws: &[Raw]) -> Vec<Node> {
    raws.iter().map(|r| node(r, &parse(parser, r))).collect()
}

pub async fn inbox_threads<S: Io>(
    session: &mut Session<S>,
    account: &str,
) -> Result<Vec<ThreadItem>, String> {
    let Some(inbox) = examine(session, Folder::Inbox).await? else {
        return Ok(Vec::new());
    };
    if inbox.exists == 0 {
        return Ok(Vec::new());
    }
    let first = inbox.exists.saturating_sub(INBOX_LIMIT - 1).max(1);
    let mut mails = fetch(
        session,
        Folder::Inbox,
        inbox.uid_validity.unwrap_or(0),
        &format!("{first}:{}", inbox.exists),
        false,
        ROW,
    )
    .await?;
    let in_inbox = mails.len();
    if let Some(sent) = examine(session, Folder::Sent)
        .await?
        .filter(|s| s.exists > 0)
    {
        let validity = sent.uid_validity.unwrap_or(0);
        let first = sent.exists.saturating_sub(SENT_WINDOW - 1).max(1);
        let headers = fetch(
            session,
            Folder::Sent,
            validity,
            &format!("{first}:{}", sent.exists),
            false,
            HEADERS,
        )
        .await?;
        let parser = MessageParser::new();
        let all: Vec<Raw> = mails.iter().cloned().chain(headers).collect();
        let nodes = nodes_of(&parser, &all);
        let replies: Vec<u32> = group(&nodes)
            .iter()
            .filter(|g| g.members.iter().any(|&i| i < in_inbox))
            .flat_map(|g| {
                g.members
                    .iter()
                    .filter(|&&i| i >= in_inbox)
                    .map(|&i| all[i].uid)
            })
            .collect();
        if !replies.is_empty() {
            mails.extend(
                fetch(
                    session,
                    Folder::Sent,
                    validity,
                    &uid_set(&replies),
                    true,
                    ROW,
                )
                .await?,
            );
        }
    }
    Ok(list_items(account, &mails, in_inbox))
}

fn list_items(account: &str, mails: &[Raw], in_inbox: usize) -> Vec<ThreadItem> {
    let parser = MessageParser::new();
    let parsed: Vec<Mail> = mails
        .iter()
        .map(|raw| Mail {
            raw,
            msg: parse(&parser, raw),
        })
        .collect();
    let nodes: Vec<Node> = parsed.iter().map(|m| node(m.raw, &m.msg)).collect();
    let mut items: Vec<ThreadItem> = group(&nodes)
        .into_iter()
        .filter(|g| g.members.iter().any(|&i| i < in_inbox))
        .map(|g| {
            let members: Vec<&Mail> = g.members.iter().map(|&i| &parsed[i]).collect();
            thread_item(account, thread_id(&g.key), &members)
        })
        .collect();
    items.sort_by_key(|i| std::cmp::Reverse(i.date_ms));
    items
}

pub(super) fn quote(id: &str) -> String {
    format!("\"{}\"", id.replace('\\', "\\\\").replace('"', "\\\""))
}

/// `OR` takes two keys, so a list of n keys is n-1 `OR`s written ahead of them.
fn any_of(criteria: &[String]) -> String {
    match criteria {
        [] => "ALL".to_owned(),
        [one] => one.clone(),
        [first, rest @ ..] => format!("OR {first} {}", any_of(rest)),
    }
}

/// iCloud's IMAP matches `HEADER` on Message-ID, References and In-Reply-To only with the angle brackets (`<...>`), so each ID is wrapped in them before quoting; what it finds is checked again by `threads`.
fn search_for(ids: &[String]) -> String {
    let criteria: Vec<String> = ids
        .iter()
        .filter(|id| valid_key(id))
        .flat_map(|id| {
            let value = quote(&format!("<{id}>"));
            ["Message-ID", "References", "In-Reply-To"].map(|h| format!("HEADER {h} {value}"))
        })
        .collect();
    any_of(&criteria)
}

/// What comes back may hold mails of other threads that a search matched by chance; `thread` picks the thread out.
pub async fn thread_mails<S: Io>(session: &mut Session<S>, key: &str) -> Result<Vec<Raw>, String> {
    thread_mails_in(
        session,
        key,
        &[Folder::Inbox, Folder::Sent],
        FULL,
        &mut None,
    )
    .await
}

fn scan_window(folder: Folder) -> u32 {
    match folder {
        Folder::Sent => SENT_WINDOW,
        Folder::Inbox | Folder::Archive | Folder::Trash => INBOX_LIMIT,
    }
}

/// Header-only parsing, so `Raw` is not cloned and no MIME body is parsed.
fn match_thread_uids<'a>(
    parser: &MessageParser,
    key: &str,
    raws: impl IntoIterator<Item = &'a Raw>,
) -> Option<Vec<(Folder, u32)>> {
    let refs: Vec<&Raw> = raws.into_iter().collect();
    let raw_nodes: Vec<Node> = refs
        .iter()
        .map(|raw| {
            let msg = parser.parse_headers(&raw.bytes).unwrap_or_default();
            node(raw, &msg)
        })
        .collect();
    let (nodes, groups) = group_with_linked(&raw_nodes);
    let found = find_group(&groups, &raw_nodes, &nodes, key)?;
    Some(
        found
            .members
            .iter()
            .map(|&i| (refs[i].folder, refs[i].uid))
            .collect(),
    )
}

/// The headers that a scan read, kept by the caller for the rest of one sync round: every changed thread that falls back to the scan reads the same newest mails, so the scan runs once for the round.
pub(super) struct Scanned {
    folders: Vec<Folder>,
    headers: Vec<Raw>,
}

pub(super) type ScanCache = Option<Scanned>;

/// The newest mails of each folder, and the folder that EXAMINE left selected with its UIDVALIDITY.
async fn scan_headers<S: Io>(
    session: &mut Session<S>,
    folders: &[Folder],
) -> Result<(Vec<Raw>, Option<(Folder, u32)>), String> {
    let mut scanned: Vec<Raw> = Vec::new();
    let mut last_examined: Option<(Folder, u32)> = None;
    for &folder in folders {
        let Some(mailbox) = examine(session, folder).await? else {
            // EXAMINE returning NO leaves no mailbox selected (RFC 3501 §6.3.2).
            last_examined = None;
            continue;
        };
        let validity = mailbox.uid_validity.unwrap_or(0);
        // Even an empty folder becomes the selected mailbox on EXAMINE OK.
        last_examined = Some((folder, validity));
        if mailbox.exists == 0 {
            continue;
        }
        let first = mailbox
            .exists
            .saturating_sub(scan_window(folder) - 1)
            .max(1);
        scanned.extend(
            fetch(
                session,
                folder,
                validity,
                &format!("{first}:{}", mailbox.exists),
                false,
                HEADERS,
            )
            .await?,
        );
    }
    Ok((scanned, last_examined))
}

/// Fallback for when `UID SEARCH HEADER` found no matching thread for `key`.
async fn scan_thread_in<S: Io>(
    session: &mut Session<S>,
    parser: &MessageParser,
    key: &str,
    folders: &[Folder],
    what: &str,
    mails: &mut Vec<Raw>,
    cache: &mut ScanCache,
) -> Result<(), String> {
    // A hit leaves no mailbox known as selected, so the fetch below examines again.
    let mut last_examined: Option<(Folder, u32)> = None;
    let headers: &[Raw] = match cache {
        Some(kept) if kept.folders == folders => &kept.headers,
        _ => {
            let (headers, last) = scan_headers(session, folders).await?;
            last_examined = last;
            &cache
                .insert(Scanned {
                    folders: folders.to_vec(),
                    headers,
                })
                .headers
        }
    };
    let scanned: Vec<Raw> = headers
        .iter()
        .filter(|raw| {
            !mails
                .iter()
                .any(|m| m.folder == raw.folder && m.uid == raw.uid)
        })
        .cloned()
        .collect();
    if scanned.is_empty() {
        return Ok(());
    }
    let Some(matched) = match_thread_uids(parser, key, mails.iter().chain(&scanned)) else {
        return Ok(());
    };
    if what == HEADERS {
        for raw in scanned {
            if matched.contains(&(raw.folder, raw.uid)) && mails.len() < MAX_THREAD_MAILS {
                mails.push(raw);
            }
        }
        return Ok(());
    }
    for &folder in folders {
        let mut new: Vec<u32> = matched
            .iter()
            .filter(|&&(f, u)| f == folder && !mails.iter().any(|m| m.folder == f && m.uid == u))
            .map(|&(_, u)| u)
            .collect();
        new.sort_unstable_by(|a, b| b.cmp(a));
        new.dedup();
        new.truncate(MAX_THREAD_MAILS.saturating_sub(mails.len()));
        if new.is_empty() {
            continue;
        }
        let validity = match last_examined {
            Some((f, v)) if f == folder => v,
            _ => {
                let Some(mailbox) = examine(session, folder).await?.filter(|m| m.exists > 0) else {
                    continue;
                };
                let v = mailbox.uid_validity.unwrap_or(0);
                last_examined = Some((folder, v));
                v
            }
        };
        mails.extend(fetch(session, folder, validity, &uid_set(&new), true, what).await?);
    }
    Ok(())
}

pub(super) async fn thread_mails_in<S: Io>(
    session: &mut Session<S>,
    key: &str,
    folders: &[Folder],
    what: &str,
    cache: &mut ScanCache,
) -> Result<Vec<Raw>, String> {
    if let Some((tag, validity, uid)) = made_up_parts(key) {
        // A mail with no Message-ID is a thread by itself, found by its place; a UIDVALIDITY that changed makes the place mean another mail.
        let folder = Folder::of_tag(tag).ok_or("スレッド ID が不正です")?;
        let mailbox = examine(session, folder).await?;
        let same = mailbox.filter(|m| m.uid_validity == Some(validity));
        return match same {
            Some(_) => fetch(session, folder, validity, &uid.to_string(), true, what).await,
            None => Ok(Vec::new()),
        };
    }
    let parser = MessageParser::new();
    let mut mails: Vec<Raw> = Vec::new();
    let mut asked: HashSet<String> = HashSet::new();
    let mut frontier = vec![key.to_owned()];
    for _ in 0..ROUNDS {
        frontier.truncate(IDS_PER_ROUND);
        if frontier.is_empty() {
            break;
        }
        asked.extend(frontier.iter().cloned());
        let query = search_for(&frontier);
        for &folder in folders {
            let Some(mailbox) = examine(session, folder).await?.filter(|m| m.exists > 0) else {
                continue;
            };
            let found = session.uid_search(&query).await.map_err(failed)?;
            let mut new: Vec<u32> = found
                .into_iter()
                .filter(|u| !mails.iter().any(|m| m.folder == folder && m.uid == *u))
                .collect();
            // Past the limit the newest stay: a thread that long is read from its end.
            new.sort_unstable_by(|a, b| b.cmp(a));
            new.truncate(MAX_THREAD_MAILS.saturating_sub(mails.len()));
            if new.is_empty() {
                continue;
            }
            let validity = mailbox.uid_validity.unwrap_or(0);
            mails.extend(fetch(session, folder, validity, &uid_set(&new), true, what).await?);
        }
        let mut next: Vec<String> = Vec::new();
        for n in nodes_of(&parser, &mails) {
            if valid_key(&n.own)
                && made_up_parts(&n.own).is_none()
                && !asked.contains(&n.own)
                && !next.contains(&n.own)
            {
                next.push(n.own);
            }
        }
        frontier = next;
    }
    if match_thread_uids(&parser, key, mails.iter()).is_none() {
        scan_thread_in(session, &parser, key, folders, what, &mut mails, cache).await?;
    }
    Ok(mails)
}

fn parsed_threads(mails: &[Raw]) -> (Vec<Mail<'_>>, Vec<Node>, Vec<Node>, Vec<Group>) {
    let parser = MessageParser::new();
    let parsed: Vec<Mail> = mails
        .iter()
        .map(|raw| Mail {
            raw,
            msg: parse(&parser, raw),
        })
        .collect();
    let raw_nodes: Vec<Node> = parsed.iter().map(|m| node(m.raw, &m.msg)).collect();
    let (nodes, groups) = group_with_linked(&raw_nodes);
    (parsed, raw_nodes, nodes, groups)
}

/// A mail that names `key` under another subject is not of it when a thread of `key` itself exists; when a subject mismatch cut the reference, falls back to the pre-`linked` reference.
pub(super) fn with_thread<T>(
    key: &str,
    mails: &[Raw],
    make: impl FnOnce(String, &[&Mail]) -> T,
) -> Option<T> {
    let (parsed, raw_nodes, nodes, groups) = parsed_threads(mails);
    let found = find_group(&groups, &raw_nodes, &nodes, key)?;
    let members: Vec<&Mail> = found.members.iter().map(|&i| &parsed[i]).collect();
    Some(make(thread_id(&found.key), &members))
}

pub(super) fn with_threads<T>(
    mails: &[Raw],
    wanted: impl Fn(&Mail, &Node) -> bool,
    make: impl Fn(String, &[&Mail]) -> T,
) -> Vec<T> {
    let (parsed, _, nodes, groups) = parsed_threads(mails);
    groups
        .into_iter()
        .filter(|g| g.members.iter().any(|&i| wanted(&parsed[i], &nodes[i])))
        .map(|g| {
            let members: Vec<&Mail> = g.members.iter().map(|&i| &parsed[i]).collect();
            make(thread_id(&g.key), &members)
        })
        .collect()
}

pub fn thread(id: &str, account: &str, mails: &[Raw], prefer_plain: bool) -> Option<ThreadDetail> {
    let key = key_of(id)?;
    with_thread(&key, mails, |_, members| {
        thread_detail(account, members, prefer_plain)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::icloud::{login_session, threading::made_up_key};
    use tokio::{
        io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
        net::{TcpListener, TcpStream},
        task::JoinHandle,
    };

    struct Stored {
        uid: u32,
        flags: &'static str,
        date: &'static str,
        raw: String,
    }

    struct Box {
        name: &'static str,
        validity: u32,
        mails: Vec<Stored>,
    }

    fn mail(
        id: Option<&str>,
        refs: &[&str],
        from: &str,
        to: &str,
        subject: &str,
        body: &str,
    ) -> String {
        let mut text = String::new();
        if let Some(id) = id {
            text += &format!("Message-ID: <{id}>\r\n");
        }
        if let Some(first) = refs.first() {
            let all: Vec<String> = refs.iter().map(|r| format!("<{r}>")).collect();
            text += &format!(
                "References: {}\r\nIn-Reply-To: <{first}>\r\n",
                all.join(" ")
            );
        }
        text + &format!("From: {from}\r\nTo: {to}\r\nSubject: {subject}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n{body}\r\n")
    }

    fn numbers(set: &str) -> Vec<u32> {
        set.split(',')
            .flat_map(|part| match part.split_once(':') {
                Some((a, b)) => (a.parse().unwrap()..=b.parse().unwrap()).collect::<Vec<u32>>(),
                None => vec![part.parse().unwrap()],
            })
            .collect()
    }

    fn quoted(command: &str) -> Vec<String> {
        let (mut out, mut current, mut inside, mut escaped) =
            (Vec::new(), String::new(), false, false);
        for c in command.chars() {
            match (inside, escaped, c) {
                (false, _, '"') => inside = true,
                (true, false, '\\') => escaped = true,
                (true, false, '"') => {
                    inside = false;
                    out.push(std::mem::take(&mut current));
                }
                (true, _, c) => {
                    escaped = false;
                    current.push(c);
                }
                _ => {}
            }
        }
        out
    }

    async fn serve(boxes: Vec<Box>) -> (TcpStream, JoinHandle<Vec<String>>) {
        serve_with(boxes, true).await
    }

    async fn serve_with(
        boxes: Vec<Box>,
        search_enabled: bool,
    ) -> (TcpStream, JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let (read, mut write) = stream.into_split();
            write.write_all(b"* OK IMAP ready\r\n").await.unwrap();
            let mut lines = BufReader::new(read).lines();
            let (mut seen, mut open) = (Vec::new(), None::<usize>);
            while let Some(line) = lines.next_line().await.unwrap() {
                seen.push(line.clone());
                let (tag, rest) = line.split_once(' ').unwrap();
                let (command, args) = rest.split_once(' ').unwrap_or((rest, ""));
                let mut reply = String::new();
                match command {
                    "LOGIN" => reply += &format!("{tag} OK Logged in\r\n"),
                    "EXAMINE" => match boxes.iter().position(|b| quoted(args) == [b.name]) {
                        Some(n) => {
                            open = Some(n);
                            let b = &boxes[n];
                            reply += &format!(
                                "* {} EXISTS\r\n* OK [UIDVALIDITY {}] ok\r\n{tag} OK [READ-ONLY] done\r\n",
                                b.mails.len(),
                                b.validity
                            );
                        }
                        None => reply += &format!("{tag} NO no such mailbox\r\n"),
                    },
                    "FETCH" | "UID" if args.starts_with("FETCH") || command == "FETCH" => {
                        let args = args.strip_prefix("FETCH ").unwrap_or(args);
                        let (set, query) = args.split_once(' ').unwrap();
                        let b = &boxes[open.unwrap()];
                        let wanted = numbers(set);
                        for (i, m) in b.mails.iter().enumerate() {
                            let key = if command == "UID" {
                                m.uid
                            } else {
                                i as u32 + 1
                            };
                            if !wanted.contains(&key) {
                                continue;
                            }
                            let head_end = m.raw.find("\r\n\r\n").unwrap() + 4;
                            let (section, data) = if query.contains("HEADER.FIELDS") {
                                (
                                    "BODY[HEADER.FIELDS (MESSAGE-ID IN-REPLY-TO REFERENCES SUBJECT)]"
                                        .to_owned(),
                                    m.raw[..head_end].to_owned(),
                                )
                            } else if query.contains("BODY.PEEK[TEXT]<0.8192>") {
                                let text = &m.raw[head_end..];
                                let head = &text[..text.len().min(8192)];
                                (
                                    format!(
                                        "BODY[HEADER] {{{head_end}}}\r\n{} BODY[TEXT]<0>",
                                        &m.raw[..head_end]
                                    ),
                                    head.to_owned(),
                                )
                            } else {
                                ("BODY[]".to_owned(), m.raw.clone())
                            };
                            let flags = if query.contains("FLAGS") {
                                format!(" FLAGS ({})", m.flags)
                            } else {
                                String::new()
                            };
                            reply += &format!(
                                "* {} FETCH (UID {}{flags} INTERNALDATE \"{}\" {section} {{{}}}\r\n{data})\r\n",
                                i + 1,
                                m.uid,
                                m.date,
                                data.len()
                            );
                        }
                        reply += &format!("{tag} OK Fetch completed\r\n");
                    }
                    "UID" => {
                        // UID SEARCH: iCloud only matches a Message-ID / References / In-Reply-To value when wrapped in `<...>` (checked on imap.mail.me.com:993).
                        let b = &boxes[open.unwrap()];
                        let needles = quoted(args);
                        let hits: Vec<String> = if search_enabled {
                            b.mails
                                .iter()
                                .filter(|m| {
                                    let head = &m.raw[..m.raw.find("\r\n\r\n").unwrap()];
                                    needles.iter().any(|n| {
                                        n.starts_with('<')
                                            && n.ends_with('>')
                                            && head.contains(n.as_str())
                                    })
                                })
                                .map(|m| m.uid.to_string())
                                .collect()
                        } else {
                            Vec::new()
                        };
                        reply += &format!(
                            "* SEARCH {}\r\n{tag} OK Search completed\r\n",
                            hits.join(" ")
                        );
                    }
                    "LOGOUT" => {
                        write
                            .write_all(
                                format!("* BYE bye\r\n{tag} OK LOGOUT completed\r\n").as_bytes(),
                            )
                            .await
                            .unwrap();
                        break;
                    }
                    _ => reply += &format!("{tag} BAD unknown\r\n"),
                }
                write.write_all(reply.as_bytes()).await.unwrap();
            }
            seen
        });
        (TcpStream::connect(addr).await.unwrap(), server)
    }

    const ALICE: &str = "Alice <alice@example.com>";
    const ME: &str = "me@icloud.com";

    fn boxes() -> Vec<Box> {
        let inbox = vec![
            Stored {
                uid: 10,
                flags: "\\Seen",
                date: "27-Nov-2026 10:00:00 +0900",
                raw: mail(Some("root@x"), &[], ALICE, ME, "Plan", "first"),
            },
            Stored {
                uid: 11,
                flags: "",
                date: "27-Nov-2026 12:00:00 +0900",
                raw: mail(
                    Some("a2@x"),
                    &["root@x", "mine@icloud"],
                    ALICE,
                    ME,
                    "Re: Plan",
                    "it's <b>fine</b> & done",
                ),
            },
            Stored {
                uid: 12,
                flags: "",
                date: "27-Nov-2026 13:00:00 +0900",
                raw: mail(None, &[], "Bob <bob@example.com>", ME, "Lunch", "noon?"),
            },
            Stored {
                uid: 13,
                flags: "",
                date: "27-Nov-2026 14:00:00 +0900",
                raw: mail(
                    Some("a3@x"),
                    &["a2@x"],
                    ALICE,
                    ME,
                    "Re: Re: Plan",
                    "last word",
                ),
            },
        ];
        let sent = vec![
            Stored {
                uid: 5,
                flags: "\\Seen",
                date: "27-Nov-2026 11:00:00 +0900",
                raw: mail(
                    Some("mine@icloud"),
                    &["root@x"],
                    ME,
                    ALICE,
                    "Re: Plan",
                    "my answer",
                ),
            },
            Stored {
                uid: 6,
                flags: "\\Seen",
                date: "26-Nov-2026 09:00:00 +0900",
                raw: mail(
                    Some("other@icloud"),
                    &[],
                    ME,
                    "carol@example.com",
                    "Unrelated",
                    "hi",
                ),
            },
        ];
        vec![
            Box {
                name: "INBOX",
                validity: 1700,
                mails: inbox,
            },
            Box {
                name: "Sent Messages",
                validity: 1800,
                mails: sent,
            },
        ]
    }

    fn assert_read_only(seen: &[String]) {
        for line in seen {
            for forbidden in ["SELECT", "STORE", "COPY", "EXPUNGE", "APPEND", "MOVE"] {
                assert!(!line.contains(forbidden), "{line}");
            }
            assert!(!line.contains("BODY["), "BODY[ without PEEK: {line}");
        }
    }

    #[tokio::test]
    async fn the_list_has_a_row_for_each_thread_with_the_replies_of_the_sent_folder_in_it() {
        let (stream, server) = serve(boxes()).await;
        let mut session = login_session(stream, ME, "pw").await.unwrap();
        let items = inbox_threads(&mut session, ME).await.unwrap();
        let _ = session.logout().await;
        let seen = server.await.unwrap();

        assert_eq!(items.len(), 2, "{items:?}");
        let plan = &items[0];
        assert_eq!(plan.id, thread_id("root@x"));
        assert_eq!(plan.account, ME);
        assert_eq!(plan.subject, "Plan");
        assert_eq!(plan.from_name, "Alice");
        assert_eq!(plan.from_address, "alice@example.com");
        assert_eq!(plan.snippet, "last word");
        assert!(plan.unread);
        let lunch = &items[1];
        assert_eq!(lunch.id, thread_id(&made_up_key("i", 1700, 12)));
        assert_eq!(
            (lunch.subject.as_str(), lunch.from_name.as_str()),
            ("Lunch", "Bob")
        );

        assert_read_only(&seen);
        assert!(
            seen.iter().any(|l| l.contains("EXAMINE \"INBOX\"")),
            "{seen:?}"
        );
        assert!(
            seen.iter().any(|l| l.contains(
                "FETCH 1:4 (UID FLAGS INTERNALDATE BODY.PEEK[HEADER] BODY.PEEK[TEXT]<0.8192>)"
            )),
            "{seen:?}"
        );
        assert!(
            seen.iter()
                .any(|l| l.contains("FETCH 1:2 (UID INTERNALDATE BODY.PEEK[HEADER.FIELDS")),
            "{seen:?}"
        );
        assert!(!seen.iter().any(|l| l.contains("BODY.PEEK[]")), "{seen:?}");
        let full: Vec<&String> = seen.iter().filter(|l| l.contains("UID FETCH")).collect();
        assert_eq!(full.len(), 1, "{seen:?}");
        assert!(
            full[0].contains(
                "UID FETCH 5 (UID FLAGS INTERNALDATE BODY.PEEK[HEADER] BODY.PEEK[TEXT]<0.8192>)"
            ),
            "{}",
            full[0]
        );
    }

    #[tokio::test]
    async fn the_snippet_of_a_row_is_escaped_as_gmails_is() {
        let mut b = boxes();
        b[0].mails.truncate(2);
        b[0].mails[1].uid = 11;
        let (stream, server) = serve(b).await;
        let mut session = login_session(stream, ME, "pw").await.unwrap();
        let items = inbox_threads(&mut session, ME).await.unwrap();
        let _ = session.logout().await;
        server.await.unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(
            items[0].snippet,
            "it&#39;s &lt;b&gt;fine&lt;/b&gt; &amp; done"
        );
    }

    #[tokio::test]
    async fn a_long_mail_is_asked_for_by_its_head_and_its_row_still_has_the_snippet_of_its_text() {
        let big = "<p>x</p>".repeat(5000);
        let raw = format!(
            "Message-ID: <big@x>\r\nFrom: {ALICE}\r\nTo: {ME}\r\nSubject: Big\r\nMIME-Version: 1.0\r\nContent-Type: multipart/alternative; boundary=\"b\"\r\n\r\n--b\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nthe plain words\r\n--b\r\nContent-Type: text/html; charset=utf-8\r\n\r\n{big}\r\n--b--\r\n"
        );
        assert!(raw.len() > 8192 * 4);
        let (stream, server) = serve(vec![Box {
            name: "INBOX",
            validity: 1,
            mails: vec![Stored {
                uid: 1,
                flags: "",
                date: "27-Nov-2026 10:00:00 +0900",
                raw,
            }],
        }])
        .await;
        let mut session = login_session(stream, ME, "pw").await.unwrap();
        let items = inbox_threads(&mut session, ME).await.unwrap();
        let _ = session.logout().await;
        let seen = server.await.unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].subject, "Big");
        assert_eq!(items[0].snippet, "the plain words");
        assert!(items[0].unread);
        assert!(!seen.iter().any(|l| l.contains("BODY.PEEK[]")), "{seen:?}");
        assert!(
            seen.iter().any(|l| l.contains("BODY.PEEK[TEXT]<0.8192>")),
            "{seen:?}"
        );
    }

    fn boxes_with_an_outsider() -> Vec<Box> {
        let inbox = vec![
            Stored {
                uid: 10,
                flags: "\\Seen",
                date: "27-Nov-2026 10:00:00 +0900",
                raw: mail(Some("root@x"), &[], ALICE, ME, "Plan", "first"),
            },
            Stored {
                uid: 11,
                flags: "\\Seen",
                date: "27-Nov-2026 11:00:00 +0900",
                raw: mail(Some("a2@x"), &["root@x"], ALICE, ME, "Re: Plan", "second"),
            },
            Stored {
                uid: 12,
                flags: "",
                date: "27-Nov-2026 12:00:00 +0900",
                raw: mail(
                    Some("evil@x"),
                    &["root@x"],
                    "Mallory <mallory@example.net>",
                    ME,
                    "You won",
                    "click here",
                ),
            },
        ];
        vec![Box {
            name: "INBOX",
            validity: 1700,
            mails: inbox,
        }]
    }

    #[tokio::test]
    async fn a_mail_that_names_a_message_id_under_another_subject_is_a_row_of_its_own_and_not_in_the_thread(
    ) {
        let (stream, server) = serve(boxes_with_an_outsider()).await;
        let mut session = login_session(stream, ME, "pw").await.unwrap();
        let items = inbox_threads(&mut session, ME).await.unwrap();
        let mails = thread_mails(&mut session, "root@x").await.unwrap();
        let _ = session.logout().await;
        server.await.unwrap();

        assert_eq!(items.len(), 2, "{items:?}");
        assert_eq!(items[0].id, thread_id("evil@x"));
        assert_eq!(items[0].subject, "You won");
        assert_eq!(items[1].id, thread_id("root@x"));
        assert_eq!(items[1].snippet, "second");
        assert!(!items[1].unread);

        let detail = thread(&thread_id("root@x"), ME, &mails, false).unwrap();
        let bodies: Vec<&str> = detail.messages.iter().map(|m| m.body.trim()).collect();
        assert_eq!(bodies, ["first", "second"]);
        assert_eq!(detail.reply.one.to[0].label, "Alice");
        let own = thread(&thread_id("evil@x"), ME, &mails, false).unwrap();
        assert_eq!(own.messages.len(), 1);
        assert_eq!(own.messages[0].body.trim(), "click here");
    }

    #[tokio::test]
    async fn an_empty_inbox_is_an_empty_list_and_a_missing_sent_folder_is_no_error() {
        let (stream, server) = serve(vec![Box {
            name: "INBOX",
            validity: 1,
            mails: vec![],
        }])
        .await;
        let mut session = login_session(stream, ME, "pw").await.unwrap();
        assert!(inbox_threads(&mut session, ME).await.unwrap().is_empty());
        let _ = session.logout().await;
        server.await.unwrap();

        let mut b = boxes();
        b.pop();
        let (stream, server) = serve(b).await;
        let mut session = login_session(stream, ME, "pw").await.unwrap();
        assert_eq!(inbox_threads(&mut session, ME).await.unwrap().len(), 2);
        let _ = session.logout().await;
        server.await.unwrap();
    }

    #[tokio::test]
    async fn a_thread_is_found_by_its_root_and_followed_through_the_replies_of_the_replies() {
        let (stream, server) = serve(boxes()).await;
        let mut session = login_session(stream, ME, "pw").await.unwrap();
        let mails = thread_mails(&mut session, "root@x").await.unwrap();
        let _ = session.logout().await;
        let seen = server.await.unwrap();
        assert_read_only(&seen);

        let id = thread_id("root@x");
        let detail = thread(&id, ME, &mails, false).unwrap();
        assert_eq!(detail.subject, "Plan");
        assert!(detail.unread);
        let bodies: Vec<&str> = detail.messages.iter().map(|m| m.body.trim()).collect();
        assert_eq!(
            bodies,
            ["first", "my answer", "it's <b>fine</b> & done", "last word"]
        );
        assert!(detail.messages.iter().all(|m| !m.html && !m.authenticated));
        assert_eq!(detail.messages[0].id, "i-1700-10");
        assert_eq!(detail.messages[1].id, "s-1800-5");
        assert_eq!(detail.messages[0].to_label, "To 自分 <me@icloud.com>");
        assert!(detail.pending_images.is_empty());
        assert_eq!(detail.reply.one.to[0].label, "Alice");
        assert!(thread(&thread_id("nothing@x"), ME, &mails, false).is_none());
        assert!(thread("not hex", ME, &mails, false).is_none());
    }

    #[tokio::test]
    async fn a_mail_with_no_message_id_is_a_thread_by_its_place_and_a_changed_validity_finds_nothing(
    ) {
        let key = made_up_key("i", 1700, 12);
        let (stream, server) = serve(boxes()).await;
        let mut session = login_session(stream, ME, "pw").await.unwrap();
        let mails = thread_mails(&mut session, &key).await.unwrap();
        let detail = thread(&thread_id(&key), ME, &mails, true).unwrap();
        assert_eq!(detail.subject, "Lunch");
        assert_eq!(detail.messages.len(), 1);

        let stale = made_up_key("i", 1699, 12);
        assert!(thread_mails(&mut session, &stale).await.unwrap().is_empty());
        let _ = session.logout().await;
        assert_read_only(&server.await.unwrap());
    }

    #[tokio::test]
    async fn a_thread_is_still_found_by_scanning_recent_headers_when_uid_search_returns_nothing() {
        let (stream, server) = serve_with(boxes(), false).await;
        let mut session = login_session(stream, ME, "pw").await.unwrap();
        let mails = thread_mails(&mut session, "root@x").await.unwrap();
        let headers_only =
            thread_mails_in(&mut session, "root@x", &[Folder::Inbox], HEADERS, &mut None)
                .await
                .unwrap();
        let _ = session.logout().await;
        let seen = server.await.unwrap();
        assert_read_only(&seen);

        let detail = thread(&thread_id("root@x"), ME, &mails, false).unwrap();
        let bodies: Vec<&str> = detail.messages.iter().map(|m| m.body.trim()).collect();
        assert_eq!(
            bodies,
            ["first", "my answer", "it's <b>fine</b> & done", "last word"]
        );
        assert!(
            seen.iter()
                .any(|l| l.contains("FETCH 1:4 (UID INTERNALDATE BODY.PEEK[HEADER.FIELDS")),
            "{seen:?}"
        );
        assert!(
            seen.iter()
                .any(|l| l.contains("UID FETCH 13,11,10 (UID FLAGS INTERNALDATE BODY.PEEK[])")),
            "{seen:?}"
        );
        assert!(
            seen.iter()
                .any(|l| l.contains("UID FETCH 5 (UID FLAGS INTERNALDATE BODY.PEEK[])")),
            "{seen:?}"
        );
        let uid_fetches_for_headers = seen
            .iter()
            .filter(|l| l.contains("UID FETCH") && l.contains("HEADER.FIELDS"))
            .count();
        assert_eq!(uid_fetches_for_headers, 0, "{seen:?}");
        assert_eq!(headers_only.len(), 3);
    }

    #[tokio::test]
    async fn threads_of_one_round_that_fall_back_to_the_scan_read_the_headers_once() {
        let folders = [Folder::Inbox, Folder::Sent];
        let keys = ["root@x", "a2@x"];
        let mut counts = Vec::new();
        let mut results = Vec::new();
        for shared in [true, false] {
            let (stream, server) = serve_with(boxes(), false).await;
            let mut session = login_session(stream, ME, "pw").await.unwrap();
            let mut cache: ScanCache = None;
            let mut found = Vec::new();
            for key in keys {
                let mut own: ScanCache = None;
                let mails = thread_mails_in(
                    &mut session,
                    key,
                    &folders,
                    ROW,
                    if shared { &mut cache } else { &mut own },
                )
                .await
                .unwrap();
                let mut places: Vec<(Folder, u32)> =
                    mails.iter().map(|m| (m.folder, m.uid)).collect();
                places.sort_by_key(|&(f, u)| (f.tag(), u));
                found.push(places);
            }
            let _ = session.logout().await;
            let seen = server.await.unwrap();
            assert_read_only(&seen);
            counts.push(
                seen.iter()
                    .filter(|l| !l.contains("UID FETCH") && l.contains("HEADER.FIELDS"))
                    .count(),
            );
            results.push(found);
        }
        // One scan of INBOX and of Sent Messages for the round, against one for each thread.
        assert_eq!(counts, [2, 4]);
        assert_eq!(results[0], results[1]);
        assert_eq!(
            results[0][0],
            [
                (Folder::Inbox, 10),
                (Folder::Inbox, 11),
                (Folder::Inbox, 13),
                (Folder::Sent, 5)
            ]
        );
    }

    #[tokio::test]
    async fn header_scan_re_examines_inbox_when_sent_folder_is_empty_or_missing() {
        let inbox_mail = || Stored {
            uid: 10,
            flags: "\\Seen",
            date: "27-Nov-2026 10:00:00 +0900",
            raw: mail(Some("solo@x"), &[], ALICE, ME, "Solo", "solo body"),
        };
        let (stream, server) = serve_with(
            vec![
                Box {
                    name: "INBOX",
                    validity: 1700,
                    mails: vec![inbox_mail()],
                },
                Box {
                    name: "Sent Messages",
                    validity: 1800,
                    mails: vec![],
                },
            ],
            false,
        )
        .await;
        let mut session = login_session(stream, ME, "pw").await.unwrap();
        let mails = thread_mails(&mut session, "solo@x").await.unwrap();
        let _ = session.logout().await;
        server.await.unwrap();
        let detail = thread(&thread_id("solo@x"), ME, &mails, false).unwrap();
        assert_eq!(detail.messages.len(), 1);
        assert_eq!(detail.messages[0].body.trim(), "solo body");

        let (stream, server) = serve_with(
            vec![Box {
                name: "INBOX",
                validity: 1700,
                mails: vec![inbox_mail()],
            }],
            false,
        )
        .await;
        let mut session = login_session(stream, ME, "pw").await.unwrap();
        let mails = thread_mails(&mut session, "solo@x").await.unwrap();
        let _ = session.logout().await;
        server.await.unwrap();
        let detail = thread(&thread_id("solo@x"), ME, &mails, false).unwrap();
        assert_eq!(detail.messages.len(), 1);
        assert_eq!(detail.messages[0].body.trim(), "solo body");
    }

    #[tokio::test]
    async fn a_reply_with_a_different_subject_from_its_parent_still_resolves_its_thread() {
        let inbox = vec![
            Stored {
                uid: 10,
                flags: "\\Seen",
                date: "27-Nov-2026 10:00:00 +0900",
                raw: mail(Some("parent@x"), &[], ALICE, ME, "Old topic", "parent body"),
            },
            Stored {
                uid: 11,
                flags: "",
                date: "27-Nov-2026 11:00:00 +0900",
                raw: mail(
                    Some("child@x"),
                    &["parent@x"],
                    ALICE,
                    ME,
                    "New topic",
                    "child body",
                ),
            },
        ];
        let (stream, server) = serve(vec![Box {
            name: "INBOX",
            validity: 1700,
            mails: inbox,
        }])
        .await;
        let mut session = login_session(stream, ME, "pw").await.unwrap();
        let mails = thread_mails(&mut session, "parent@x").await.unwrap();
        let _ = session.logout().await;
        server.await.unwrap();

        let parent_detail = thread(&thread_id("parent@x"), ME, &mails, false).unwrap();
        assert_eq!(parent_detail.subject, "Old topic");
        assert_eq!(parent_detail.messages.len(), 1);
        let child_detail = thread(&thread_id("child@x"), ME, &mails, false).unwrap();
        assert_eq!(child_detail.subject, "New topic");
        assert_eq!(child_detail.messages.len(), 1);
    }

    #[test]
    fn a_search_names_each_id_in_the_three_headers_between_quotes_with_the_escapes() {
        let query = search_for(&["a@x".to_owned()]);
        assert_eq!(
            query,
            r#"OR HEADER Message-ID "<a@x>" OR HEADER References "<a@x>" HEADER In-Reply-To "<a@x>""#
        );
        let two = search_for(&["a@x".to_owned(), "b@x".to_owned()]);
        assert_eq!(two.matches("OR ").count(), 5, "{two}");
        assert_eq!(quote(r#"a"b\c"#), r#""a\"b\\c""#);
        assert_eq!(search_for(&["a b".to_owned(), "é".to_owned()]), "ALL");
    }
}
