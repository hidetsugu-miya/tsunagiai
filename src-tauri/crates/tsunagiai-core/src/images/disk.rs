//! The Slack icons kept on disk, one file for each URL, holding the data: URI that `fetch_images` would answer (#2407).
//! The name is the SHA-256 of the URL, so no path or host of a URL reaches the file system.

use std::{
    collections::HashMap,
    path::Path,
    sync::Arc,
    time::{Duration, SystemTime},
};

use sha2::{Digest, Sha256};

use super::MAX_IMAGE_BYTES;
use crate::fs::write_atomic;

/// A file older than this is fetched again: a user changes the icon, and the URL of the old one may stay.
pub const MAX_AGE: Duration = Duration::from_secs(7 * 24 * 60 * 60);
pub const MAX_BYTES: u64 = 100 * 1024 * 1024;

pub struct Stored {
    pub name: String,
    pub modified: SystemTime,
    pub bytes: u64,
}

pub fn file_name(url: &str) -> String {
    Sha256::digest(url.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// A modification time in the future (the clock was set back) is not fresh: the file is fetched and written again.
pub fn is_fresh(modified: SystemTime, now: SystemTime) -> bool {
    now.duration_since(modified).is_ok_and(|age| age <= MAX_AGE)
}

/// The files to delete, oldest first, until what is left fits `limit`.
pub fn evict(mut files: Vec<Stored>, limit: u64) -> Vec<String> {
    let mut total: u64 = files.iter().map(|f| f.bytes).sum();
    files.sort_by(|a, b| {
        a.modified
            .cmp(&b.modified)
            .then_with(|| a.name.cmp(&b.name))
    });
    let mut gone = Vec::new();
    for file in files {
        if total <= limit {
            break;
        }
        total -= file.bytes;
        gone.push(file.name);
    }
    gone
}

/// What a file must hold to be answered as an image: the value ends up in an `img` of the screen, so a file that was edited is not trusted.
fn is_image_uri(text: &str) -> bool {
    let Some((kind, body)) = text
        .strip_prefix("data:image/")
        .and_then(|rest| rest.split_once(";base64,"))
    else {
        return false;
    };
    !kind.is_empty()
        && kind
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c))
        && !body.is_empty()
        && body
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b))
}

/// The URLs with a fresh file in `dir`, by URL. A file that is missing, too old, too big or not an image is left out.
pub fn read(dir: &Path, urls: &[String], now: SystemTime) -> HashMap<String, Arc<str>> {
    let largest = MAX_IMAGE_BYTES / 3 * 4 + 64;
    let mut found = HashMap::new();
    for url in urls {
        let path = dir.join(file_name(url));
        let Ok(meta) = std::fs::metadata(&path) else {
            continue;
        };
        let fresh = meta.modified().is_ok_and(|m| is_fresh(m, now));
        if !meta.is_file() || !fresh || meta.len() > largest {
            continue;
        }
        if let Ok(text) = std::fs::read_to_string(&path) {
            if is_image_uri(&text) {
                found.insert(url.clone(), Arc::from(text));
            }
        }
    }
    found
}

/// Writes every URL it can, then deletes the oldest files over `MAX_BYTES`. The first failure is returned.
pub fn write(dir: &Path, uris: &HashMap<String, Arc<str>>) -> Result<(), String> {
    let mut first = Ok(());
    for (url, uri) in uris {
        if let Err(e) = write_atomic(dir, &file_name(url), uri) {
            first = first.and(Err(e));
        }
    }
    prune(dir, MAX_BYTES);
    first
}

fn prune(dir: &Path, limit: u64) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let files = entries
        .flatten()
        .filter_map(|entry| {
            let meta = entry.metadata().ok().filter(|m| m.is_file())?;
            Some(Stored {
                name: entry.file_name().into_string().ok()?,
                modified: meta.modified().ok()?,
                bytes: meta.len(),
            })
        })
        .collect();
    for name in evict(files, limit) {
        let _ = std::fs::remove_file(dir.join(name));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "tsunagiai-test-icons-{}-{name}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn at(secs: u64) -> SystemTime {
        SystemTime::UNIX_EPOCH + Duration::from_secs(secs)
    }

    fn stored(name: &str, secs: u64, bytes: u64) -> Stored {
        Stored {
            name: name.to_owned(),
            modified: at(secs),
            bytes,
        }
    }

    fn age(dir: &Path, url: &str, modified: SystemTime) {
        std::fs::File::options()
            .write(true)
            .open(dir.join(file_name(url)))
            .unwrap()
            .set_modified(modified)
            .unwrap();
    }

    fn one(url: &str, uri: &str) -> HashMap<String, Arc<str>> {
        HashMap::from([(url.to_owned(), Arc::from(uri))])
    }

    const PNG: &str = "data:image/png;base64,iVBORw0KGgo=";

    #[test]
    fn the_file_name_is_the_sha256_of_the_url_in_hex() {
        assert_eq!(
            file_name("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn a_file_is_fresh_for_seven_days_and_not_when_it_is_from_the_future() {
        let now = at(10 * 24 * 60 * 60);
        assert!(is_fresh(now - MAX_AGE, now));
        assert!(!is_fresh(now - MAX_AGE - Duration::from_secs(1), now));
        assert!(!is_fresh(now + Duration::from_secs(1), now));
    }

    #[test]
    fn the_oldest_files_go_first_until_the_rest_fits() {
        let files = vec![
            stored("c", 30, 40),
            stored("a", 10, 40),
            stored("b", 20, 40),
        ];
        assert_eq!(evict(files, 80), ["a"]);
        let files = vec![
            stored("c", 30, 40),
            stored("a", 10, 40),
            stored("b", 20, 40),
        ];
        assert_eq!(evict(files, 30), ["a", "b", "c"]);
    }

    #[test]
    fn nothing_goes_while_the_total_is_within_the_limit() {
        assert!(evict(vec![stored("a", 10, 50), stored("b", 20, 50)], 100).is_empty());
    }

    #[test]
    fn a_written_icon_is_read_back_by_its_url_and_other_urls_are_left_out() {
        let dir = temp_dir("round-trip");
        write(&dir, &one("https://a.slack-edge.com/1.png", PNG)).unwrap();
        let urls = vec![
            "https://a.slack-edge.com/1.png".to_owned(),
            "https://a.slack-edge.com/2.png".to_owned(),
        ];
        let got = read(&dir, &urls, SystemTime::now());
        assert_eq!(got.len(), 1);
        assert_eq!(&*got["https://a.slack-edge.com/1.png"], PNG);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_file_older_than_seven_days_is_not_read() {
        let dir = temp_dir("stale");
        let url = "https://a.slack-edge.com/1.png";
        write(&dir, &one(url, PNG)).unwrap();
        let now = SystemTime::now();
        age(&dir, url, now - MAX_AGE - Duration::from_secs(60));
        assert!(read(&dir, &[url.to_owned()], now).is_empty());
        age(&dir, url, now - MAX_AGE + Duration::from_secs(60));
        assert_eq!(read(&dir, &[url.to_owned()], now).len(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_file_that_is_not_a_base64_image_uri_is_not_read() {
        let dir = temp_dir("not-image");
        let url = "https://a.slack-edge.com/1.png";
        for text in [
            "data:text/html;base64,PGI+",
            "data:image/png;base64,\"onerror=\"x",
            "data:image/png;base64,",
            "https://evil.example/x.png",
            "",
        ] {
            write(&dir, &one(url, text)).unwrap();
            assert!(
                read(&dir, &[url.to_owned()], SystemTime::now()).is_empty(),
                "{text}"
            );
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn prune_deletes_the_oldest_files_over_the_limit_and_keeps_the_newer() {
        let dir = temp_dir("prune");
        let (old, new) = (
            "https://a.slack-edge.com/old",
            "https://a.slack-edge.com/new",
        );
        write(&dir, &one(old, PNG)).unwrap();
        write(&dir, &one(new, PNG)).unwrap();
        let now = SystemTime::now();
        age(&dir, old, now - Duration::from_secs(100));
        age(&dir, new, now);
        prune(&dir, PNG.len() as u64);
        assert!(!dir.join(file_name(old)).exists());
        assert!(dir.join(file_name(new)).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn writing_replaces_an_icon_and_leaves_no_temporary_file() {
        let dir = temp_dir("replace");
        let url = "https://a.slack-edge.com/1.png";
        write(&dir, &one(url, PNG)).unwrap();
        write(&dir, &one(url, "data:image/gif;base64,R0lGOD==")).unwrap();
        let got = read(&dir, &[url.to_owned()], SystemTime::now());
        assert_eq!(&*got[url], "data:image/gif;base64,R0lGOD==");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
