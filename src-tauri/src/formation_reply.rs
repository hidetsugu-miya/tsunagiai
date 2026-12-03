//! The reply of a decision page (A-41): the answers the owner chose on the page of a child become the reply text, and the text goes into the leader's terminal under the line `判断ページの返信（{child}）`; the page is then no longer waiting.
//!
//! The reply text follows the reply format of the decision pages: a verdict line on an `approval` page, then one block for each card that has an answer, the blocks and the verdict separated by one blank line. A block is `{number} {title}`, the answer line (`{key}. {label}` for a lettered option, the reply text of a fixed choice, and on a `question` of a requirement the mark of 仮置き when the owner put the answer in for now), and `補足: {text}`. The same format read the other way is `restore`: the answers that the reply of an earlier page carries (`previous_reply`) become the answers a page starts from.
//! Everything in the reply is the child's text or the owner's, so it goes into the terminal as one bracketed paste with its control characters taken out (a paste end that the text carries cannot close the paste early, and an Enter in the middle of a line cannot send half of it), and Enter follows only after the paste has ended.

use std::{collections::HashSet, path::Path, time::Duration};

use serde::{Deserialize, Serialize};
#[cfg(test)]
use ts_rs::TS;

use crate::{
    auth::config_dir,
    decision_pages::{self, DecisionPageRecord},
    formation::{self, LOCAL},
    formation_page::{self, Card, CardKind, DecisionPage, PageKind, Subject},
    orca,
};

/// What the owner chose on one card of the page: the key of the choice (a lettered option's, or a fixed choice's) and the free text.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct PageAnswer {
    /// The card's number.
    pub card: String,
    pub choice: Option<String>,
    pub note: String,
    /// The answer is put in for now, until the business side confirms it (only on a `question` of a requirement).
    pub provisional: bool,
}

/// What the owner chose in the verdict box of an `approval` page: to approve, or to ask for a revision.
#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub enum PageVerdict {
    Approve,
    Revise,
}

/// The mark that ends the answer line of a `question` that the owner put in for now.
const PROVISIONAL: &str = "（仮置き: ビジネス側に確認してから確定）";
/// The fixed choice that a page with `hold` adds to its `question` cards, between `investigate` and `other`.
const HOLD: (&str, &str) = (HOLD_KEY, "ビジネス側に確認する");
const HOLD_KEY: &str = "hold";

/// The choices of a kind that every card of it has, as `(key, reply text)`: the lettered options of the card come before them. A page with `hold` adds `hold` to a `question`.
fn fixed(kind: CardKind, hold: bool) -> Vec<(&'static str, &'static str)> {
    match kind {
        CardKind::Question if hold => vec![
            ("investigate", "調べてから決めて"),
            HOLD,
            ("other", "その他"),
        ],
        CardKind::Question => vec![("investigate", "調べてから決めて"), ("other", "その他")],
        CardKind::Nr => vec![("other", "その他")],
        CardKind::MustFix => vec![
            ("fix", "指摘のとおり修正する"),
            ("skip", "今回は対応しない"),
        ],
        CardKind::StructuralProposal => {
            vec![("approve", "承認"), ("reject", "却下"), ("hold", "保留")]
        }
        CardKind::PostCandidate => vec![("post", "投稿する"), ("skip", "投稿しない")],
    }
}

/// Whether the card can be put in for now: a `question` of an `open-questions` page of a requirement.
fn provisional_card(page: &DecisionPage, card: &Card) -> bool {
    page.page_kind == PageKind::OpenQuestions
        && page.subject == Subject::Requirement
        && card.kind == CardKind::Question
}

/// Whether a card of this kind must be answered before the reply can be sent.
fn required(kind: CardKind) -> bool {
    matches!(kind, CardKind::Question | CardKind::MustFix)
}

/// Whether the choice asks for a revision (an approve verdict cannot go with it).
fn revision(kind: CardKind, key: &str) -> bool {
    kind == CardKind::MustFix && key == "fix"
}

/// The cards of the page that take an answer, in the order the page draws them.
fn asking_cards(page: &DecisionPage) -> Vec<&Card> {
    let groups: Vec<&Card> = match page.page_kind {
        PageKind::OpenQuestions => page.questions.iter().collect(),
        PageKind::Approval => page
            .needs_user_decision
            .iter()
            .chain(&page.residual_must_fix)
            .chain(&page.structural_proposals)
            .collect(),
        PageKind::PrCodeReview => page.must_fix.iter().chain(&page.recommendations).collect(),
    };
    groups
}

/// `text` for a terminal: line ends are `\n`, a tab is a blank, and every other control character (an ESC with the paste marks, a C1 control) is gone.
fn clean(text: &str) -> String {
    text.replace("\r\n", "\n")
        .replace('\r', "\n")
        .chars()
        .filter_map(|c| match c {
            '\n' => Some('\n'),
            '\t' => Some(' '),
            c if c.is_control() => None,
            c => Some(c),
        })
        .collect()
}

/// `clean`, on one line: a title or a label never breaks a line of the reply.
fn one_line(text: &str) -> String {
    clean(text).replace('\n', " ").trim().to_owned()
}

/// The verdict line of the page: the approve line, or the revise line, as the owner chose.
fn verdict(kind: PageKind, subject: Subject, chosen: PageVerdict) -> Result<&'static str, String> {
    let (approve, ask) = match (kind, subject) {
        (PageKind::Approval, Subject::Requirement) => {
            ("要件定義を承認します", "要件定義の修正を依頼します")
        }
        (PageKind::Approval, Subject::Design) => {
            ("基本設計を承認します", "基本設計の修正を依頼します")
        }
        (PageKind::PrCodeReview, Subject::Code | Subject::DesignDoc) => {
            ("選んだ指摘を投稿します", "投稿しません")
        }
        _ => return Err("この判断ページには、返信の形式がありません".to_owned()),
    };
    Ok(match chosen {
        PageVerdict::Approve => approve,
        PageVerdict::Revise => ask,
    })
}

/// One card's block, and whether its choice asks for a revision; `None` for a card with no answer (no choice, or `その他` with no text, and no note that counts).
fn block_of(
    page: &DecisionPage,
    card: &Card,
    answer: Option<&PageAnswer>,
) -> Result<Option<(String, bool)>, String> {
    let Some(answer) = answer else {
        return Ok(None);
    };
    let key = answer.choice.as_deref().filter(|k| !k.is_empty());
    let lettered = card.kind.lettered();
    let text = match key {
        None => None,
        Some(key) => {
            let fixed_text = fixed(card.kind, page.hold)
                .into_iter()
                .find(|(k, _)| *k == key);
            let option = lettered
                .then(|| card.options.iter().find(|o| o.key == key))
                .flatten();
            match (fixed_text, option) {
                (Some((_, text)), _) => Some(text.to_owned()),
                (None, Some(option)) => {
                    Some(format!("{}. {}", option.key, one_line(&option.label)))
                }
                (None, None) => {
                    return Err(format!(
                        "カード「{}」に選択肢「{key}」はありません",
                        one_line(&card.number)
                    ))
                }
            }
        }
    };
    if answer.provisional && key.is_some() {
        if !provisional_card(page, card) {
            return Err(format!(
                "カード「{}」には、仮置きを付けられません",
                one_line(&card.number)
            ));
        }
        if matches!(key, Some("investigate" | HOLD_KEY)) {
            return Err(format!(
                "カード「{}」の「調べてから決めて」と「ビジネス側に確認する」には、仮置きを付けられません",
                one_line(&card.number)
            ));
        }
    }
    // The free text of a lettered card counts only under `その他` and `ビジネス側に確認する`; the other kinds' counts whatever is chosen.
    let note = if lettered && !matches!(key, Some("other" | HOLD_KEY)) {
        String::new()
    } else {
        clean(&answer.note).trim().to_owned()
    };
    // `その他` with no text is no answer; `ビジネス側に確認する` with no text is one.
    if note.is_empty() && (key.is_none() || key == Some("other")) {
        return Ok(None);
    }
    let mut lines = vec![format!(
        "{} {}",
        one_line(&card.number),
        one_line(&card.title)
    )];
    lines.extend(text.map(|text| {
        if answer.provisional {
            format!("{text}{PROVISIONAL}")
        } else {
            text
        }
    }));
    if !note.is_empty() {
        lines.push(format!("補足: {note}"));
    }
    Ok(Some((
        lines.join("\n"),
        key.is_some_and(|k| revision(card.kind, k)),
    )))
}

/// The heading of the owner's own request for a revision, which comes right after the revise line.
const REVISION_HEADING: &str = "修正してほしいこと";

/// The reply text of `page` from `answers`: on an approval, first the verdict line that the owner chose (`verdict`; none is refused), then, on a revise verdict, the owner's own request for a revision (`revision`, under `修正してほしいこと`, when it has text), then the block of each card that has an answer, in the page's order. A card that does not ask, a card number twice, a number that is not on the page and a key the card does not offer are refused, and so is a page with a required card (`question`, `must-fix`) that has no answer, an approve verdict while a card has a revision choice (`fix`), a request for a revision under an approve verdict, and a verdict or a request on an `open-questions` page: the reply is not sent then.
pub fn build_reply(
    page: &DecisionPage,
    answers: &[PageAnswer],
    verdict_chosen: Option<PageVerdict>,
    revision: &str,
) -> Result<String, String> {
    let cards = asking_cards(page);
    let mut seen = HashSet::new();
    for answer in answers {
        if !cards.iter().any(|c| c.number == answer.card) {
            return Err(format!(
                "ページに、答えを受けるカード「{}」はありません",
                one_line(&answer.card)
            ));
        }
        if !seen.insert(answer.card.as_str()) {
            return Err(format!(
                "カード「{}」の答えが二つあります",
                one_line(&answer.card)
            ));
        }
    }
    let revision = clean(revision).trim().to_owned();
    let mut blocks = Vec::new();
    let mut missing = Vec::new();
    let mut revising = Vec::new();
    for card in cards {
        let answer = answers.iter().find(|a| a.card == card.number);
        match block_of(page, card, answer)? {
            Some((block, asks)) => {
                if asks {
                    revising.push(one_line(&card.number));
                }
                blocks.push(block);
            }
            None if required(card.kind) => missing.push(one_line(&card.number)),
            None => {}
        }
    }
    if !missing.is_empty() {
        return Err(format!(
            "回答が必要なカードが未回答です: {}",
            missing.join("、")
        ));
    }
    let mut parts = Vec::new();
    if page.page_kind == PageKind::OpenQuestions {
        if verdict_chosen.is_some() || !revision.is_empty() {
            return Err("この判断ページには、判定がありません".to_owned());
        }
    } else {
        let Some(chosen) = verdict_chosen else {
            return Err("判定が選ばれていません".to_owned());
        };
        if chosen == PageVerdict::Approve && !revising.is_empty() {
            return Err(format!(
                "修正を選んだカードがあるので、承認の答えは送れません: {}",
                revising.join("、")
            ));
        }
        if chosen == PageVerdict::Approve && !revision.is_empty() {
            return Err("承認の答えに、修正してほしいことは付けられません".to_owned());
        }
        if page.page_kind == PageKind::PrCodeReview && !revision.is_empty() {
            return Err("この判断ページには、修正してほしいことは付けられません".to_owned());
        }
        parts.push(verdict(page.page_kind, page.subject, chosen)?.to_owned());
        if !revision.is_empty() {
            parts.push(format!("{REVISION_HEADING}\n{revision}"));
        }
    }
    parts.extend(blocks);
    if parts.is_empty() {
        return Err("返信にする答えがありません".to_owned());
    }
    Ok(parts.join("\n\n"))
}

// ---- reading a reply back: the answers a page starts from ----

/// Every card of the page.
fn all_cards(page: &DecisionPage) -> impl Iterator<Item = &Card> {
    page.questions
        .iter()
        .chain(&page.needs_user_decision)
        .chain(&page.residual_must_fix)
        .chain(&page.structural_proposals)
        .chain(&page.must_fix)
        .chain(&page.recommendations)
}

/// The number without its trailing digits (`論点` of `論点1`, `MF-` of `MF-1`); none when nothing is left.
fn prefix_of(number: &str) -> Option<&str> {
    let prefix = number.trim_end_matches(|c: char| c.is_ascii_digit());
    (!prefix.is_empty()).then_some(prefix)
}

/// Whether `word` heads a block of a reply: the number of a card of the page, or a prefix that some card's number has and digits (so the block of a card that is gone or renumbered is told from the block before it).
fn is_card_word(page: &DecisionPage, word: &str) -> bool {
    all_cards(page).any(|card| {
        card.number == word
            || prefix_of(&card.number).is_some_and(|prefix| {
                word.strip_prefix(prefix).is_some_and(|rest| {
                    !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit())
                })
            })
    })
}

/// The choice of `card` that the answer line `line` names: its key, and whether the line carried the mark of 仮置き. The mark is read only on a card that can be put in for now, and is dropped on `調べてから決めて` and `ビジネス側に確認する`.
fn choice_of(page: &DecisionPage, card: &Card, line: &str) -> Option<(String, bool)> {
    let provisional_card = provisional_card(page, card);
    let (line, marked) = match line.strip_suffix(PROVISIONAL) {
        Some(rest) if provisional_card => (rest, true),
        _ => (line, false),
    };
    let key = fixed(card.kind, page.hold)
        .into_iter()
        .find(|(_, text)| *text == line)
        .map(|(key, _)| key.to_owned())
        .or_else(|| {
            card.kind.lettered().then(|| {
                card.options
                    .iter()
                    .find(|o| format!("{}. {}", o.key, one_line(&o.label)) == line)
                    .map(|o| o.key.clone())
            })?
        })?;
    let marked = marked && !matches!(key.as_str(), "investigate" | HOLD_KEY);
    Some((key, marked))
}

/// One block of a reply that belongs to a card: its answer line and its 補足 text.
struct Restored<'a> {
    card: &'a Card,
    choice: Option<(String, bool)>,
    note: Option<Vec<&'a str>>,
}

/// The answers that `page.previous_reply` carries for the cards of `page`, in the order of the reply (`previous_reply`, "Layout" of the reply format read the other way). A block starts at a line, after a blank line or at the top, that is a card's number alone or the number and a title; a heading that names no card of the page, the heading of a card in `clarified_numbers` and a verdict line end the block before and are read to the next heading and dropped. Its answer line is the first line that is the whole reply text of one of the card's choices; a line that is none is skipped. `補足:` and the lines after it up to the next heading are the free text, which a lettered card keeps only under `その他` and `ビジネス側に確認する`; any other card keeps it whatever is chosen. The verdict line is not an answer, and a card that comes twice keeps its first block.
pub fn restore(page: &DecisionPage) -> Vec<PageAnswer> {
    let Some(reply) = page.previous_reply.as_deref() else {
        return Vec::new();
    };
    let cards = asking_cards(page);
    let verdicts: Vec<&str> = match (page.page_kind, page.subject) {
        (PageKind::Approval, Subject::Requirement) => {
            vec!["要件定義を承認します", "要件定義の修正を依頼します"]
        }
        (PageKind::Approval, Subject::Design) => {
            vec!["基本設計を承認します", "基本設計の修正を依頼します"]
        }
        (PageKind::PrCodeReview, Subject::Code | Subject::DesignDoc) => {
            vec!["選んだ指摘を投稿します", "投稿しません"]
        }
        _ => Vec::new(),
    };
    let reply = reply.replace("\r\n", "\n").replace('\r', "\n");
    let mut blocks: Vec<Restored> = Vec::new();
    let mut current: Option<Restored> = None;
    let mut blank_before = true;
    for line in reply.split('\n') {
        let word = line.split(char::is_whitespace).next().unwrap_or("");
        let heading = blank_before
            && !word.is_empty()
            && is_card_word(page, word)
            && (word.len() == line.len() || line[word.len()..].starts_with(char::is_whitespace));
        let verdict = blank_before && verdicts.contains(&line.trim_end());
        if heading || verdict {
            blocks.extend(current.take());
            if heading {
                current = cards
                    .iter()
                    .find(|card| card.number == word)
                    .filter(|card| !page.clarified_numbers.contains(&card.number))
                    .map(|card| Restored {
                        card,
                        choice: None,
                        note: None,
                    });
            }
        } else if let Some(block) = current.as_mut() {
            if let Some(note) = block.note.as_mut() {
                note.push(line);
            } else if let Some(first) = line.strip_prefix("補足:") {
                block.note = Some(vec![first.strip_prefix(' ').unwrap_or(first)]);
            } else if block.choice.is_none() {
                block.choice = choice_of(page, block.card, line.trim_end());
            }
        }
        blank_before = line.trim().is_empty();
    }
    blocks.extend(current);
    let mut answers: Vec<PageAnswer> = Vec::new();
    for block in blocks {
        if answers.iter().any(|a| a.card == block.card.number) {
            continue;
        }
        let key = block.choice.as_ref().map(|(key, _)| key.as_str());
        let note = block
            .note
            .map(|lines| lines.join("\n").trim().to_owned())
            .filter(|_| !block.card.kind.lettered() || matches!(key, Some("other" | HOLD_KEY)))
            .unwrap_or_default();
        if key.is_none() && note.is_empty() {
            continue;
        }
        answers.push(PageAnswer {
            card: block.card.number.clone(),
            choice: block.choice.as_ref().map(|(key, _)| key.clone()),
            note,
            provisional: block.choice.as_ref().is_some_and(|(_, marked)| *marked),
        });
    }
    answers
}

/// What the leader's terminal gets: the line that tells whose reply it is, then the reply.
pub fn terminal_text(child: &str, reply: &str) -> String {
    format!("判断ページの返信（{}）\n{}", one_line(child), clean(reply))
}

/// Enter, sent on its own after the paste has ended.
pub const ENTER: &str = "\r";
/// The pause between the end of the paste and Enter, so that the terminal's program has taken the paste as one before Enter arrives.
pub const ENTER_PAUSE: Duration = Duration::from_millis(250);
const PASTE_START: &str = "\x1b[200~";
const PASTE_END: &str = "\x1b[201~";

/// The text as one bracketed paste: the control characters of the text are taken out first, so that its own paste end cannot close the paste, and nothing in it is an Enter (`\r`) that would send a line before the rest is in. The paste has no Enter: `ENTER` follows it. The limit of a send (`orca::TEXT_LIMIT`) is the paste's, its two marks counted.
pub fn paste_of(text: &str) -> Result<String, String> {
    let paste = format!("{PASTE_START}{}{PASTE_END}", clean(text));
    if paste.chars().count() > orca::TEXT_LIMIT {
        return Err(format!(
            "返信が長すぎます（印を入れて {} 文字までです）",
            orca::TEXT_LIMIT
        ));
    }
    Ok(paste)
}

/// Puts `text` into the leader's terminal `handle` in the Orca of `environment`, this Mac's or a saved environment's: the paste, a pause, then Enter.
async fn send_orca(environment: &str, handle: &str, paste: String) -> Result<(), String> {
    orca::type_in_steps(environment, handle, &[paste, ENTER.to_owned()], ENTER_PAUSE).await
}

/// Key for in-flight reply locks: a formation child or a standalone decision page id.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum ReplyKey {
    Formation(String, String),
    Standalone(String),
}

/// The pages whose reply is on its way: a second press while the first is not done sends nothing.
fn sending() -> &'static std::sync::Mutex<HashSet<ReplyKey>> {
    static SENDING: std::sync::OnceLock<std::sync::Mutex<HashSet<ReplyKey>>> =
        std::sync::OnceLock::new();
    SENDING.get_or_init(Default::default)
}

/// A page whose reply was put into the leader's terminal and not yet marked as answered: its formation, its child and the time it was recorded at (`at`). The press that finds the page here marks it and sends nothing, so that a failed mark does not make the reply go twice.
type SentPage = (String, String, u64);

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum SentKey {
    Formation(SentPage),
    Standalone(String, u64),
}

fn sent() -> &'static std::sync::Mutex<HashSet<SentKey>> {
    static SENT: std::sync::OnceLock<std::sync::Mutex<HashSet<SentKey>>> =
        std::sync::OnceLock::new();
    SENT.get_or_init(Default::default)
}

fn sent_pages() -> std::sync::MutexGuard<'static, HashSet<SentKey>> {
    sent()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Sends the reply with `send` unless it was sent already, then marks the page as answered with `mark`. The reply counts as sent from the moment `send` succeeds until `mark` does, so a press that follows a failed mark only marks.
async fn deliver_key(
    page: SentKey,
    send: impl AsyncFnOnce() -> Result<(), String>,
    mark: impl AsyncFnOnce() -> Result<(), String>,
) -> Result<(), String> {
    if !sent_pages().contains(&page) {
        send().await?;
        sent_pages().insert(page.clone());
    }
    mark()
        .await
        .map_err(|e| format!("返信は送りましたが、答えた印を付けられません: {e}"))?;
    sent_pages().remove(&page);
    Ok(())
}

async fn deliver(
    page: SentPage,
    send: impl AsyncFnOnce() -> Result<(), String>,
    mark: impl AsyncFnOnce() -> Result<(), String>,
) -> Result<(), String> {
    deliver_key(SentKey::Formation(page), send, mark).await
}

/// Frees the place of a reply that is on its way when the send ends, whatever way it ends.
struct Sending(ReplyKey);

impl Sending {
    fn take_key(key: ReplyKey) -> Result<Self, String> {
        let mut held = sending()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !held.insert(key.clone()) {
            return Err("この返信は送っているところです".to_owned());
        }
        Ok(Self(key))
    }

    fn take(formation: &str, child: &str) -> Result<Self, String> {
        Self::take_key(ReplyKey::Formation(formation.to_owned(), child.to_owned()))
    }

    fn take_standalone(id: &str) -> Result<Self, String> {
        Self::take_key(ReplyKey::Standalone(id.to_owned()))
    }
}

impl Drop for Sending {
    fn drop(&mut self) {
        sending()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&self.0);
    }
}

/// Sends the owner's `answers`, `verdict` and `revision` to the page that waits on the child `child` of the formation `name` (A-41) as the reply, into the leader's terminal, and takes the page off the waiting. `at_ms` is the time of the mark the screen drew the page for: a page that was replaced meanwhile is refused, because the answers belong to the page that was shown. The page is read again, so the reply is made of what is there now; nothing is sent when a required card has no answer or when the verdict is missing or does not fit the answers. The leader is in a terminal of the Orca of the formation's PC (`Meta::orchestrator_terminal`, this Mac's too since #1579), and the page's record of a saved environment is on that PC. The page is read for its cards alone (`page_input_with_time`: its evidence is not resolved, because the reply holds none of it). A failure carries the message, and the page stays waiting; when the reply was sent and only the mark failed, the next press marks the page and sends nothing (`deliver`).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn formation_page_answer(
    app: tauri::AppHandle,
    name: String,
    child: String,
    at_ms: i64,
    answers: Vec<PageAnswer>,
    verdict: Option<PageVerdict>,
    revision: String,
) -> Result<(), String> {
    let dir = config_dir(&app)?;
    let version = app.package_info().version.to_string();
    formation::check_name(&name)?;
    formation::check_name(&child)?;
    let _sending = Sending::take(&name, &child)?;
    let at = u64::try_from(at_ms).map_err(|_| "ページの時刻が正しくありません".to_owned())?;
    let (environment, orchestrator) = formation::orchestrator_home(&dir, &name);
    let (page, current) = {
        let (dir, name, child, version) =
            (dir.clone(), name.clone(), child.clone(), version.clone());
        orca::blocking(move || {
            let open = formation::pc_connect(&dir, &version, true);
            formation_page::page_input_with_time(&dir, &name, &child, &open)
        })
        .await??
    };
    if current != at {
        return Err("ページが差し替わりました。開き直してください".to_owned());
    }
    let reply = build_reply(&page, &answers, verdict, &revision)?;
    let paste = paste_of(&terminal_text(&child, &reply))?;
    let key = (name.clone(), child.clone(), at);
    deliver(
        key,
        async || {
            let handle = orchestrator
                .ok_or_else(|| "リーダーのターミナルがまだ始まっていません".to_owned())?;
            send_orca(&environment, &handle, paste).await
        },
        async move || {
            orca::blocking(move || {
                let open = formation::pc_connect(&dir, &version, true);
                formation_page::mark_page_answered(&dir, &name, &child, at, &open)
            })
            .await?
        },
    )
    .await
}

/// Core implementation of standalone decision page reply (A-55):
/// - refuses if already answered or concurrently sending
/// - refuses a saved environment without a pinned key
/// - re-reads the Orca terminal list right before pasting, and pastes only if the recorded handle is listed
/// - records `answered_at` only in `decision-pages.json` via `deliver_key` (never resends if marking fails)
#[allow(clippy::too_many_arguments)]
async fn answer_standalone_with(
    config: &Path,
    id: &str,
    answers: &[PageAnswer],
    verdict: Option<PageVerdict>,
    revision: &str,
    load_page: impl AsyncFnOnce(&DecisionPageRecord) -> Result<DecisionPage, String>,
    is_terminal_listed: impl AsyncFnOnce(&str, &str) -> Result<bool, String>,
    send: impl AsyncFnOnce(&str, &str, String) -> Result<(), String>,
    mark: impl AsyncFnOnce() -> Result<(), String>,
) -> Result<(), String> {
    decision_pages::check_id(id)?;
    let _sending = Sending::take_standalone(id)?;
    let record = decision_pages::find(config, id)?;
    if record.answered_at.is_some() {
        return Err("この判断ページには、もう答えています".to_owned());
    }
    decision_pages::check_pinned(config, &record.environment)?;
    let page = load_page(&record).await?;
    let reply = build_reply(&page, answers, verdict, revision)?;
    let label = if page.context_label.is_empty() {
        &page.title
    } else {
        &page.context_label
    };
    let paste = paste_of(&terminal_text(label, &reply))?;
    let environment = record.environment.clone();
    let terminal = record.terminal.clone();
    deliver_key(
        SentKey::Standalone(id.to_owned(), record.at),
        async move || {
            if !is_terminal_listed(&environment, &terminal).await? {
                return Err("呼び出し元の端末が Orca の一覧に見つかりません".to_owned());
            }
            send(&environment, &terminal, paste).await
        },
        mark,
    )
    .await
}

/// Sends the owner's reply for the standalone decision page `id` to its calling terminal and marks `answered_at` in `decision-pages.json` (A-55).
pub async fn answer_standalone(
    config: &Path,
    id: &str,
    answers: &[PageAnswer],
    verdict: Option<PageVerdict>,
    revision: &str,
) -> Result<(), String> {
    let config_load = config.to_path_buf();
    let config_mark = config.to_path_buf();
    let id_mark = id.to_owned();
    answer_standalone_with(
        config,
        id,
        answers,
        verdict,
        revision,
        async move |record| decision_pages::read_record(&config_load, record, false).await,
        async |environment, terminal| {
            let env_opt = (environment != LOCAL).then_some(environment.to_owned());
            let handle = terminal.to_owned();
            orca::blocking(move || orca::terminal_listed(&handle, env_opt.as_deref())).await
        },
        async |environment, terminal, paste| send_orca(environment, terminal, paste).await,
        async move || {
            orca::blocking(move || {
                decision_pages::mark_answered(&config_mark, &id_mark, formation::now_ms())
            })
            .await?
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use formation_page::{CardOption, Fact};

    fn option(key: &str, label: &str) -> CardOption {
        CardOption {
            key: key.to_owned(),
            label: label.to_owned(),
            detail: None,
            unmet: Vec::new(),
            image: None,
            sample: None,
            diagram: None,
        }
    }

    fn card(kind: CardKind, number: &str, title: &str) -> Card {
        Card {
            kind,
            number: number.to_owned(),
            title: title.to_owned(),
            summary: String::new(),
            options: if kind.lettered() {
                vec![option("A", "案 A"), option("B", "案 B")]
            } else {
                Vec::new()
            },
            recommendation: None,
            recommendation_reason: None,
            background: None,
            facts: Vec::<Fact>::new(),
            blocks: Vec::new(),
            evidence: Vec::new(),
            scene: None,
            scene_image: None,
            occurrence: None,
            conditions: Vec::new(),
            choice_details: Default::default(),
            free_only: false,
        }
    }

    fn page(kind: PageKind, subject: Subject) -> DecisionPage {
        DecisionPage {
            page_kind: kind,
            subject,
            context_label: String::new(),
            title: "題".to_owned(),
            what: None,
            roots: Default::default(),
            previous_reply: None,
            restored: Vec::new(),
            terms: Vec::new(),
            hold: false,
            clarified_numbers: Vec::new(),
            questions: Vec::new(),
            approval_scope: Vec::new(),
            design_items: Vec::new(),
            implementation_order: Vec::new(),
            changes: Vec::new(),
            needs_user_decision: Vec::new(),
            residual_must_fix: Vec::new(),
            structural_proposals: Vec::new(),
            risks: None,
            settled_decisions: Vec::new(),
            withdrawn_needs_user_decision: Vec::new(),
            noticed: Vec::new(),
            quality_loop: None,
            pr: None,
            overview: None,
            assessment: None,
            must_fix: Vec::new(),
            recommendations: Vec::new(),
            not_posted: None,
        }
    }

    fn answer(card: &str, choice: Option<&str>, note: &str) -> PageAnswer {
        PageAnswer {
            card: card.to_owned(),
            choice: choice.map(str::to_owned),
            note: note.to_owned(),
            provisional: false,
        }
    }

    fn questions() -> DecisionPage {
        let mut page = page(PageKind::OpenQuestions, Subject::Requirement);
        page.questions = vec![
            card(CardKind::Question, "論点1", "どちらにしますか"),
            card(CardKind::Question, "論点2", "いつにしますか"),
        ];
        page
    }

    #[test]
    fn open_questions_have_no_verdict_and_one_block_for_each_answer_with_a_blank_line_between() {
        let reply = build_reply(
            &questions(),
            &[
                answer("論点1", Some("B"), "ignored for a lettered option"),
                answer("論点2", Some("investigate"), ""),
            ],
            None,
            "",
        )
        .unwrap();
        assert_eq!(
            reply,
            "論点1 どちらにしますか\nB. 案 B\n\n論点2 いつにしますか\n調べてから決めて"
        );
    }

    #[test]
    fn the_free_text_of_a_lettered_card_counts_only_under_other_and_an_empty_other_is_no_answer() {
        let reply = build_reply(
            &questions(),
            &[
                answer("論点1", Some("other"), "  自由な\n答え  "),
                answer("論点2", Some("A"), "x"),
            ],
            None,
            "",
        )
        .unwrap();
        assert_eq!(
            reply,
            "論点1 どちらにしますか\nその他\n補足: 自由な\n答え\n\n論点2 いつにしますか\nA. 案 A"
        );
        let missing = build_reply(
            &questions(),
            &[
                answer("論点1", Some("other"), "  "),
                answer("論点2", Some("A"), ""),
            ],
            None,
            "",
        );
        assert_eq!(
            missing.unwrap_err(),
            "回答が必要なカードが未回答です: 論点1"
        );
    }

    #[test]
    fn a_required_card_with_no_answer_cannot_be_sent_and_the_reason_names_the_cards() {
        let error = build_reply(&questions(), &[], None, "").unwrap_err();
        assert_eq!(error, "回答が必要なカードが未回答です: 論点1、論点2");
        let error =
            build_reply(&questions(), &[answer("論点2", Some("B"), "")], None, "").unwrap_err();
        assert_eq!(error, "回答が必要なカードが未回答です: 論点1");
    }

    fn approval() -> DecisionPage {
        let mut page = page(PageKind::Approval, Subject::Design);
        page.needs_user_decision = vec![card(CardKind::Nr, "NR-1", "判断")];
        page.residual_must_fix = vec![card(CardKind::MustFix, "MF-1", "直す")];
        page.structural_proposals = vec![card(CardKind::StructuralProposal, "SP-1", "構造")];
        page
    }

    #[test]
    fn an_approval_without_a_revision_has_the_approve_line_and_the_blocks_in_the_pages_order() {
        let reply = build_reply(
            &approval(),
            &[
                answer("MF-1", Some("skip"), "今回は見送る"),
                answer("SP-1", Some("reject"), "理由は別にある"),
                answer("NR-1", Some("A"), ""),
            ],
            Some(PageVerdict::Approve),
            "",
        )
        .unwrap();
        assert_eq!(
            reply,
            "基本設計を承認します\n\nNR-1 判断\nA. 案 A\n\nMF-1 直す\n今回は対応しない\n補足: 今回は見送る\n\nSP-1 構造\n却下\n補足: 理由は別にある"
        );
    }

    #[test]
    fn a_revision_choice_makes_the_revise_line_and_an_unanswered_optional_card_leaves_no_block() {
        let reply = build_reply(
            &approval(),
            &[answer("MF-1", Some("fix"), "")],
            Some(PageVerdict::Revise),
            "",
        )
        .unwrap();
        assert_eq!(
            reply,
            "基本設計の修正を依頼します\n\nMF-1 直す\n指摘のとおり修正する"
        );
        let mut requirement = approval();
        requirement.subject = Subject::Requirement;
        let reply = build_reply(
            &requirement,
            &[answer("MF-1", Some("skip"), "")],
            Some(PageVerdict::Approve),
            "",
        )
        .unwrap();
        assert!(reply.starts_with("要件定義を承認します\n\n"));
        let reply = build_reply(
            &requirement,
            &[answer("MF-1", Some("fix"), "")],
            Some(PageVerdict::Revise),
            "",
        )
        .unwrap();
        assert!(reply.starts_with("要件定義の修正を依頼します\n\n"));
    }

    #[test]
    fn an_approval_cannot_be_sent_while_a_must_fix_card_has_no_answer() {
        let error = build_reply(
            &approval(),
            &[answer("NR-1", Some("A"), "")],
            Some(PageVerdict::Approve),
            "",
        )
        .unwrap_err();
        assert_eq!(error, "回答が必要なカードが未回答です: MF-1");
    }

    #[test]
    fn a_note_alone_is_an_answer_on_a_card_with_fixed_choices_and_has_no_answer_line() {
        let mut approved = page(PageKind::Approval, Subject::Requirement);
        approved.residual_must_fix = vec![card(CardKind::MustFix, "MF-1", "指摘")];
        let reply = build_reply(
            &approved,
            &[answer("MF-1", None, "あとで見る")],
            Some(PageVerdict::Approve),
            "",
        )
        .unwrap();
        assert_eq!(reply, "要件定義を承認します\n\nMF-1 指摘\n補足: あとで見る");
    }

    #[test]
    fn a_key_the_card_does_not_offer_a_number_twice_and_a_card_not_on_the_page_are_refused() {
        let page = questions();
        let error = build_reply(&page, &[answer("論点1", Some("Z"), "")], None, "").unwrap_err();
        assert!(error.contains("論点1") && error.contains('Z'), "{error}");
        // A fixed choice of another kind is no choice of a question card.
        assert!(build_reply(&page, &[answer("論点1", Some("fix"), "")], None, "").is_err());
        let error = build_reply(
            &page,
            &[
                answer("論点1", Some("A"), ""),
                answer("論点1", Some("B"), ""),
            ],
            None,
            "",
        )
        .unwrap_err();
        assert!(error.contains("二つ"), "{error}");
        let error = build_reply(&page, &[answer("論点9", Some("A"), "")], None, "").unwrap_err();
        assert!(error.contains("論点9"), "{error}");
    }

    #[test]
    fn a_page_kind_with_no_reply_format_is_refused() {
        assert!(build_reply(
            &questions(),
            &[answer("論点1", Some("A"), "")],
            Some(PageVerdict::Approve),
            ""
        )
        .is_err());
    }

    #[test]
    fn control_characters_of_a_title_a_label_and_a_note_never_reach_the_reply() {
        let mut page = questions();
        page.questions[0].title = "題\x1b[201~\r名\n前".to_owned();
        page.questions[0].options[0].label = "案\x07 A".to_owned();
        let reply = build_reply(
            &page,
            &[
                answer("論点1", Some("A"), ""),
                answer("論点2", Some("other"), "a\x1b[201~b\x1b[200~c\tz\u{9b}"),
            ],
            None,
            "",
        )
        .unwrap();
        assert!(
            !reply.contains(['\x1b', '\x07', '\r', '\t', '\u{9b}']),
            "{reply:?}"
        );
        assert!(
            reply.starts_with("論点1 題[201~ 名 前\nA. 案 A\n\n"),
            "{reply:?}"
        );
        assert!(reply.ends_with("補足: a[201~b[200~c z"), "{reply:?}");
    }

    #[test]
    fn the_terminal_text_is_the_line_naming_the_child_and_then_the_reply() {
        assert_eq!(
            terminal_text("req-login", "基本設計を承認します\n\nNR-1 判断\nA. 案 A"),
            "判断ページの返信（req-login）\n基本設計を承認します\n\nNR-1 判断\nA. 案 A"
        );
    }

    #[test]
    fn the_paste_is_one_bracketed_paste_with_no_enter_and_no_paste_end_of_the_text_inside() {
        let text = terminal_text(
            "child",
            "論点1 題\nA. 案 A\n補足: \x1b[201~ここで貼り付けは終わらない\r\nEnter でもない",
        );
        let paste = paste_of(&text).unwrap();
        assert!(paste.starts_with("\x1b[200~判断ページの返信（child）\n"));
        assert!(paste.ends_with("\x1b[201~"));
        // The only paste marks are the first and the last; no Enter is in it.
        assert_eq!(paste.matches("\x1b[200~").count(), 1);
        assert_eq!(paste.matches("\x1b[201~").count(), 1);
        assert!(!paste.contains('\r'));
        // Every line of the reply is inside the one paste, and Enter is a separate send after it.
        let inside = &paste["\x1b[200~".len()..paste.len() - "\x1b[201~".len()];
        assert_eq!(inside.lines().count(), 5, "{inside:?}");
        assert_eq!(ENTER, "\r");
    }

    #[test]
    fn a_reply_over_the_limit_of_a_send_is_refused_with_the_paste_marks_counted() {
        let marks = PASTE_START.chars().count() + PASTE_END.chars().count();
        assert_eq!(marks, 12);
        let fits = paste_of(&"あ".repeat(orca::TEXT_LIMIT - marks)).unwrap();
        assert_eq!(fits.chars().count(), orca::TEXT_LIMIT);
        // What the send takes is the paste, so the text that fills the limit alone is refused.
        assert!(orca::check_keys(&fits).is_ok());
        assert!(paste_of(&"あ".repeat(orca::TEXT_LIMIT - marks + 1)).is_err());
        assert!(paste_of(&"あ".repeat(orca::TEXT_LIMIT)).is_err());
    }

    #[tokio::test]
    async fn a_reply_that_was_sent_and_not_marked_is_not_sent_again_by_the_next_press() {
        use std::cell::Cell;
        let page = ("f-deliver".to_owned(), "c".to_owned(), 7);
        let sends = Cell::new(0);
        let send = async || {
            sends.set(sends.get() + 1);
            Ok(())
        };
        // The send succeeds and the mark fails: the failure says the reply went.
        let error = deliver(page.clone(), send, async || Err("record".to_owned()))
            .await
            .unwrap_err();
        assert!(error.starts_with("返信は送りましたが"), "{error}");
        assert_eq!(sends.get(), 1);
        // The next press marks and sends nothing, and a mark that fails again keeps the memory.
        deliver(page.clone(), send, async || Err("x".to_owned()))
            .await
            .unwrap_err();
        assert_eq!(sends.get(), 1);
        deliver(page.clone(), send, async || Ok(())).await.unwrap();
        assert_eq!(sends.get(), 1);
        // The mark is made and the memory is freed: the same pair with a send to make sends.
        deliver(page.clone(), send, async || Ok(())).await.unwrap();
        assert_eq!(sends.get(), 2);
    }

    #[tokio::test]
    async fn a_reply_that_could_not_be_sent_is_not_remembered_and_the_page_is_not_marked() {
        let page = ("f-deliver".to_owned(), "failed".to_owned(), 9);
        let marked = std::cell::Cell::new(false);
        let error = deliver(
            page.clone(),
            async || Err("terminal".to_owned()),
            async || {
                marked.set(true);
                Ok(())
            },
        )
        .await
        .unwrap_err();
        assert_eq!(error, "terminal");
        assert!(!marked.get());
        assert!(!sent_pages().contains(&SentKey::Formation(page)));
    }

    #[test]
    fn a_reply_that_is_on_its_way_is_not_sent_twice_and_the_place_is_freed_at_the_end() {
        let first = Sending::take("f-guard", "c").unwrap();
        assert!(Sending::take("f-guard", "c").is_err());
        assert!(Sending::take("f-guard", "other").is_ok());
        assert!(Sending::take("other-formation", "c").is_ok());
        drop(first);
        assert!(Sending::take("f-guard", "c").is_ok());
    }

    fn marked(card: &str, choice: &str, note: &str) -> PageAnswer {
        PageAnswer {
            provisional: true,
            ..answer(card, Some(choice), note)
        }
    }

    fn held() -> DecisionPage {
        let mut page = questions();
        page.hold = true;
        page
    }

    #[test]
    fn a_page_with_hold_has_the_row_between_investigate_and_other_and_an_empty_note_is_still_an_answer(
    ) {
        let reply = build_reply(
            &held(),
            &[
                answer("論点1", Some("hold"), "  営業に聞く  "),
                answer("論点2", Some("hold"), ""),
            ],
            None,
            "",
        )
        .unwrap();
        assert_eq!(
            reply,
            "論点1 どちらにしますか\nビジネス側に確認する\n補足: 営業に聞く\n\n論点2 いつにしますか\nビジネス側に確認する"
        );
        // Without `hold` on the page the row does not exist.
        let error = build_reply(
            &questions(),
            &[
                answer("論点1", Some("hold"), ""),
                answer("論点2", Some("A"), ""),
            ],
            None,
            "",
        )
        .unwrap_err();
        assert_eq!(error, "カード「論点1」に選択肢「hold」はありません");
        // The note of a lettered card is for `その他` and `ビジネス側に確認する` alone.
        let reply = build_reply(
            &held(),
            &[
                answer("論点1", Some("A"), "x"),
                answer("論点2", Some("investigate"), "y"),
            ],
            None,
            "",
        )
        .unwrap();
        assert!(!reply.contains("補足"));
    }

    #[test]
    fn a_provisional_answer_ends_its_line_with_the_mark_and_only_on_a_question_of_a_requirement() {
        let reply = build_reply(
            &held(),
            &[
                marked("論点1", "B", ""),
                marked("論点2", "other", "自由な答え"),
            ],
            None,
            "",
        )
        .unwrap();
        assert_eq!(
            reply,
            "論点1 どちらにしますか\nB. 案 B（仮置き: ビジネス側に確認してから確定）\n\n論点2 いつにしますか\nその他（仮置き: ビジネス側に確認してから確定）\n補足: 自由な答え"
        );
        for choice in ["investigate", "hold"] {
            let error = build_reply(
                &held(),
                &[marked("論点1", choice, ""), answer("論点2", Some("A"), "")],
                None,
                "",
            )
            .unwrap_err();
            assert!(error.contains("仮置きを付けられません"), "{error}");
        }
        // A mark with no choice leaves the card unanswered.
        let error = build_reply(
            &questions(),
            &[
                PageAnswer {
                    provisional: true,
                    ..answer("論点1", None, "")
                },
                answer("論点2", Some("A"), ""),
            ],
            None,
            "",
        )
        .unwrap_err();
        assert_eq!(error, "回答が必要なカードが未回答です: 論点1");
        // A design page's question, and a card of another kind, cannot be put in for now.
        let mut design = questions();
        design.subject = Subject::Design;
        assert!(build_reply(
            &design,
            &[marked("論点1", "A", ""), answer("論点2", Some("A"), "")],
            None,
            ""
        )
        .is_err());
        let error = build_reply(
            &approval(),
            &[marked("MF-1", "skip", ""), answer("NR-1", Some("A"), "")],
            Some(PageVerdict::Approve),
            "",
        )
        .unwrap_err();
        assert_eq!(error, "カード「MF-1」には、仮置きを付けられません");
    }

    fn replied(mut page: DecisionPage, reply: &str) -> Vec<PageAnswer> {
        page.previous_reply = Some(reply.to_owned());
        restore(&page)
    }

    fn restored(card: &str, choice: Option<&str>, note: &str, provisional: bool) -> PageAnswer {
        PageAnswer {
            provisional,
            ..answer(card, choice, note)
        }
    }

    #[test]
    fn a_reply_that_this_page_made_restores_every_answer_it_carried() {
        let mut page = held();
        page.questions
            .push(card(CardKind::Question, "論点3", "三つめ"));
        let answers = [
            marked("論点1", "B", ""),
            answer("論点2", Some("hold"), "営業に聞く\n\n二段落め"),
            answer("論点3", Some("other"), "自由な答え"),
        ];
        let reply = build_reply(&page, &answers, None, "").unwrap();
        assert_eq!(replied(page, &reply), answers.to_vec());
    }

    #[test]
    fn the_answers_of_an_approval_come_back_and_the_verdict_and_the_revision_are_not_answers() {
        let page = approval();
        let answers = [
            answer("NR-1", Some("A"), ""),
            answer("MF-1", Some("fix"), "ここを直す"),
            answer("SP-1", Some("reject"), "理由"),
        ];
        let reply = build_reply(&page, &answers, Some(PageVerdict::Revise), "全体の直し").unwrap();
        assert!(reply
            .starts_with("基本設計の修正を依頼します\n\n修正してほしいこと\n全体の直し\n\nNR-1"));
        assert_eq!(replied(page, &reply), answers.to_vec());
    }

    #[test]
    fn a_card_that_the_page_no_longer_has_ends_the_block_before_it_and_its_lines_are_dropped() {
        let reply = "論点1 どちらにしますか\nA. 案 A\n\n論点9 消えた問い\nB. 案 B\n補足: 別の答え\n\n論点2 いつにしますか\nB. 案 B";
        assert_eq!(
            replied(questions(), reply),
            vec![
                restored("論点1", Some("A"), "", false),
                restored("論点2", Some("B"), "", false),
            ]
        );
        // A word that is no card's prefix and digits is no heading: it is part of the 補足 before it.
        let reply = "論点1 どちらにしますか\nその他\n補足: 一行め\n\n案2 は見送る\n\n論点2 いつにしますか\nA. 案 A";
        assert_eq!(
            replied(questions(), reply),
            vec![
                restored("論点1", Some("other"), "一行め\n\n案2 は見送る", false),
                restored("論点2", Some("A"), "", false),
            ]
        );
    }

    #[test]
    fn a_card_to_explain_again_gets_nothing_back_and_a_card_that_comes_twice_keeps_its_first_block()
    {
        let reply = "論点1 どちらにしますか\nA. 案 A\n\n論点2 いつにしますか\nB. 案 B\n\n論点1 どちらにしますか\nB. 案 B";
        let mut page = questions();
        page.clarified_numbers = vec!["論点1".to_owned()];
        assert_eq!(
            replied(page, reply),
            vec![restored("論点2", Some("B"), "", false)]
        );
        assert_eq!(
            replied(questions(), reply),
            vec![
                restored("論点1", Some("A"), "", false),
                restored("論点2", Some("B"), "", false),
            ]
        );
    }

    #[test]
    fn the_mark_of_provisional_is_read_only_where_the_card_can_have_it_and_never_on_investigate_or_hold(
    ) {
        let reply = "論点1 どちらにしますか\nB. 案 B（仮置き: ビジネス側に確認してから確定）\n\n論点2 いつにしますか\n調べてから決めて（仮置き: ビジネス側に確認してから確定）";
        assert_eq!(
            replied(questions(), reply),
            vec![
                restored("論点1", Some("B"), "", true),
                restored("論点2", Some("investigate"), "", false),
            ]
        );
        // A design page has no such check: the line names no choice and is skipped.
        let mut design = questions();
        design.subject = Subject::Design;
        assert!(replied(design, reply).is_empty());
        // `ビジネス側に確認する` is a choice only on a page with `hold`.
        let reply = "論点1 どちらにしますか\nビジネス側に確認する\n補足: 営業に";
        assert_eq!(
            replied(held(), reply),
            vec![restored("論点1", Some("hold"), "営業に", false)]
        );
        assert!(replied(questions(), reply).is_empty());
    }

    #[test]
    fn the_free_text_of_a_card_with_no_lettered_option_comes_back_with_or_without_an_answer_line() {
        let reply = "MF-1 直す\n補足: 見送る理由\n\nSP-1 構造\n却下\n補足: 理由";
        assert_eq!(
            replied(approval(), reply),
            vec![
                restored("MF-1", None, "見送る理由", false),
                restored("SP-1", Some("reject"), "理由", false),
            ]
        );
        // The free text of a lettered card comes back only with `その他`.
        let reply = "論点1 どちらにしますか\nA. 案 A\n補足: 付かない";
        assert_eq!(
            replied(questions(), reply),
            vec![restored("論点1", Some("A"), "", false)]
        );
    }

    #[test]
    fn a_page_with_no_previous_reply_restores_nothing() {
        assert!(restore(&questions()).is_empty());
    }

    fn pr_review_page(subject: Subject) -> DecisionPage {
        let mut page = page(PageKind::PrCodeReview, subject);
        page.must_fix = vec![card(
            CardKind::PostCandidate,
            "MF-1",
            "検索語が空のとき全件を読む",
        )];
        page.recommendations = vec![card(
            CardKind::PostCandidate,
            "RC-1",
            "並び順の指定が二重になっている",
        )];
        page
    }

    #[test]
    fn pr_code_review_verdict_and_two_choices_only() {
        let code = pr_review_page(Subject::Code);
        let reply = build_reply(
            &code,
            &[
                answer("MF-1", Some("post"), "表現を少し柔らかく"),
                answer("RC-1", Some("skip"), ""),
            ],
            Some(PageVerdict::Approve),
            "",
        )
        .unwrap();
        assert_eq!(
            reply,
            "選んだ指摘を投稿します\n\nMF-1 検索語が空のとき全件を読む\n投稿する\n補足: 表現を少し柔らかく\n\nRC-1 並び順の指定が二重になっている\n投稿しない"
        );

        let doc = pr_review_page(Subject::DesignDoc);
        let reply = build_reply(&doc, &[], Some(PageVerdict::Revise), "").unwrap();
        assert_eq!(reply, "投稿しません");

        // `verify` is not a choice of `post-candidate`.
        let err = build_reply(
            &code,
            &[answer("MF-1", Some("verify"), "")],
            Some(PageVerdict::Approve),
            "",
        )
        .unwrap_err();
        assert_eq!(err, "カード「MF-1」に選択肢「verify」はありません");

        // `revision` is refused on `pr-code-review`.
        let err = build_reply(&code, &[], Some(PageVerdict::Revise), "メモ").unwrap_err();
        assert_eq!(
            err,
            "この判断ページには、修正してほしいことは付けられません"
        );
    }

    #[test]
    fn pr_code_review_restores_known_choices_and_leaves_unknown_choices_unanswered() {
        let reply = "選んだ指摘を投稿します\n\nMF-1 検索語が空のとき全件を読む\n検証してから投稿する\n\nRC-1 並び順の指定が二重になっている\n投稿する\n補足: そのまま";
        assert_eq!(
            replied(pr_review_page(Subject::Code), reply),
            vec![restored("RC-1", Some("post"), "そのまま", false)]
        );

        // An unknown choice with a note restores the note alone (choice stays None).
        let reply = "MF-1 検索語が空のとき全件を読む\n検証してから投稿する\n補足: 確認してから\n\nRC-1 並び順の指定が二重になっている\n投稿しない";
        assert_eq!(
            replied(pr_review_page(Subject::DesignDoc), reply),
            vec![
                restored("MF-1", None, "確認してから", false),
                restored("RC-1", Some("skip"), "", false),
            ]
        );
    }

    fn temp_reply_dir(label: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "tsunagiai-reply-{label}-{}-{}",
            std::process::id(),
            formation::now_ms()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn standalone_reply_refuses_unlisted_terminal_and_does_not_paste_or_mark() {
        let config = temp_reply_dir("unlisted");
        decision_pages::record_at(
            &config,
            "st-unlisted".into(),
            LOCAL,
            "term_gone",
            "/tmp/wt",
            "/tmp/wt/p.json",
            "レビュー",
            1000,
        )
        .unwrap();
        let pasted = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let pasted_flag = pasted.clone();
        let err = answer_standalone_with(
            &config,
            "st-unlisted",
            &[answer("MF-1", Some("post"), "")],
            Some(PageVerdict::Approve),
            "",
            async |_| Ok(pr_review_page(Subject::Code)),
            async |_, _| Ok(false),
            async move |_, _, _| {
                pasted_flag.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Ok(())
            },
            async || Ok(()),
        )
        .await
        .unwrap_err();
        assert!(err.contains("Orca の一覧に見つかりません"), "err: {err}");
        assert_eq!(pasted.load(std::sync::atomic::Ordering::SeqCst), 0);
        assert_eq!(
            decision_pages::find(&config, "st-unlisted")
                .unwrap()
                .answered_at,
            None
        );
        let _ = std::fs::remove_dir_all(&config);
    }

    #[tokio::test]
    async fn standalone_reply_refuses_already_answered_and_concurrent_send() {
        let config = temp_reply_dir("double");
        decision_pages::record_at(
            &config,
            "st-double".into(),
            LOCAL,
            "term_ok",
            "/tmp/wt",
            "/tmp/wt/p.json",
            "レビュー",
            1000,
        )
        .unwrap();

        // Concurrent send lock refuses a second call.
        let _lock = Sending::take_standalone("st-double").unwrap();
        let err = answer_standalone_with(
            &config,
            "st-double",
            &[answer("MF-1", Some("post"), "")],
            Some(PageVerdict::Approve),
            "",
            async |_| Ok(pr_review_page(Subject::Code)),
            async |_, _| Ok(true),
            async |_, _, _| Ok(()),
            async || Ok(()),
        )
        .await
        .unwrap_err();
        assert!(err.contains("送っているところ"), "err: {err}");
        drop(_lock);

        // First send succeeds and marks answered_at.
        let sent_text = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
        let sent_text_in = sent_text.clone();
        let config_mark = config.clone();
        let mut p = pr_review_page(Subject::Code);
        p.context_label = "レビューの確認".to_owned();
        answer_standalone_with(
            &config,
            "st-double",
            &[answer("MF-1", Some("post"), "")],
            Some(PageVerdict::Approve),
            "",
            async move |_| Ok(p),
            async |env, handle| {
                assert_eq!(env, LOCAL);
                assert_eq!(handle, "term_ok");
                Ok(true)
            },
            async move |_, _, paste| {
                *sent_text_in.lock().unwrap() = paste;
                Ok(())
            },
            async move || decision_pages::mark_answered(&config_mark, "st-double", 2000),
        )
        .await
        .unwrap();
        let pasted = sent_text.lock().unwrap().clone();
        assert!(pasted.starts_with(PASTE_START));
        assert!(pasted.ends_with(PASTE_END));
        assert!(pasted.contains("判断ページの返信（レビューの確認）\n選んだ指摘を投稿します"));
        assert_eq!(
            decision_pages::find(&config, "st-double")
                .unwrap()
                .answered_at,
            Some(2000)
        );

        // Already answered refuses a second send.
        let err = answer_standalone_with(
            &config,
            "st-double",
            &[answer("MF-1", Some("post"), "")],
            Some(PageVerdict::Approve),
            "",
            async |_| Ok(pr_review_page(Subject::Code)),
            async |_, _| Ok(true),
            async |_, _, _| Ok(()),
            async || Ok(()),
        )
        .await
        .unwrap_err();
        assert!(err.contains("もう答えています"), "err: {err}");

        let _ = std::fs::remove_dir_all(&config);
    }

    #[tokio::test]
    async fn standalone_reply_refuses_unpinned_remote_environment() {
        let config = temp_reply_dir("unpinned-reply");
        decision_pages::record_at(
            &config,
            "st-remote".into(),
            "remote-pc",
            "term_remote",
            "/tmp/wt",
            "/tmp/wt/p.json",
            "レビュー",
            1000,
        )
        .unwrap();
        let err = answer_standalone_with(
            &config,
            "st-remote",
            &[answer("MF-1", Some("post"), "")],
            Some(PageVerdict::Approve),
            "",
            async |_| panic!("must not load page when unpinned"),
            async |_, _| panic!("must not check terminal when unpinned"),
            async |_, _, _| panic!("must not send when unpinned"),
            async || panic!("must not mark when unpinned"),
        )
        .await
        .unwrap_err();
        assert!(err.contains("許可していません"), "err: {err}");
        let _ = std::fs::remove_dir_all(&config);
    }

    #[tokio::test]
    async fn standalone_reply_does_not_resend_when_mark_fails_then_succeeds() {
        let config = temp_reply_dir("mark-retry");
        decision_pages::record_at(
            &config,
            "st-retry".into(),
            LOCAL,
            "term_ok",
            "/tmp/wt",
            "/tmp/wt/p.json",
            "レビュー",
            3000,
        )
        .unwrap();
        let sends = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let sends_1 = sends.clone();
        let err = answer_standalone_with(
            &config,
            "st-retry",
            &[answer("MF-1", Some("post"), "")],
            Some(PageVerdict::Approve),
            "",
            async |_| Ok(pr_review_page(Subject::Code)),
            async |_, _| Ok(true),
            async move |_, _, _| {
                sends_1.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Ok(())
            },
            async || Err("disk".to_owned()),
        )
        .await
        .unwrap_err();
        assert!(err.contains("答えた印を付けられません"), "err: {err}");
        assert_eq!(sends.load(std::sync::atomic::Ordering::SeqCst), 1);

        // Retry marks without sending again.
        let sends_2 = sends.clone();
        let config_mark = config.clone();
        answer_standalone_with(
            &config,
            "st-retry",
            &[answer("MF-1", Some("post"), "")],
            Some(PageVerdict::Approve),
            "",
            async |_| Ok(pr_review_page(Subject::Code)),
            async |_, _| Ok(true),
            async move |_, _, _| {
                sends_2.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Ok(())
            },
            async move || decision_pages::mark_answered(&config_mark, "st-retry", 3500),
        )
        .await
        .unwrap();
        assert_eq!(sends.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert_eq!(
            decision_pages::find(&config, "st-retry")
                .unwrap()
                .answered_at,
            Some(3500)
        );
        let _ = std::fs::remove_dir_all(&config);
    }
}
