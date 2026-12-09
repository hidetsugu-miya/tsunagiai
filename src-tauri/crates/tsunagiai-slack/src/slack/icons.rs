//! The icons of the Slack list and the thread, kept on disk (#2407). The list of emoji is not saved: the files hold the images of the URLs asked for, nothing else.

use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
    time::SystemTime,
};

use tauri::{AppHandle, State};

use super::{blocking, icon_url};
use tsunagiai_core::{
    api_error::log_failure,
    config_dir,
    images::{disk, fetch_uris, ImageCache},
};

const ICONS_DIR: &str = "slack-icons";
/// A call is for the senders of one screen; each fetch in flight holds an image, and `fetch_uris` spends one budget on all of them.
const ICONS_MAX: usize = 200;

/// The URLs that are an icon of Slack (`icon_url`: https, and a host of `icon_host_ok`), once each and in the order given.
fn icon_urls(urls: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    urls.into_iter()
        .filter(|u| icon_url(Some(u)).is_some() && seen.insert(u.clone()))
        .take(ICONS_MAX)
        .collect()
}

/// The icons at `urls` as data: URIs by URL, from `slack-icons/` of the config folder when the file is at most 7 days old, else fetched and written there.
/// No token is sent. Anything but an icon URL, and an icon that cannot be fetched, is left out of the map.
#[tauri::command]
pub async fn slack_fetch_icons(
    app: AppHandle,
    cache: State<'_, ImageCache>,
    urls: Vec<String>,
) -> Result<HashMap<String, Arc<str>>, String> {
    let command = "slack_fetch_icons";
    let urls = icon_urls(urls);
    let dir = config_dir(&app)?.join(ICONS_DIR);
    let (read_dir, wanted) = (dir.clone(), urls.clone());
    let mut out = blocking(move || Ok(disk::read(&read_dir, &wanted, SystemTime::now())))
        .await
        .map_err(|e| log_failure(command, "-", e))?;
    let missing: Vec<String> = urls.into_iter().filter(|u| !out.contains_key(u)).collect();
    if missing.is_empty() {
        return Ok(out);
    }
    let fetched = fetch_uris(&cache, missing).await;
    let to_write = fetched.clone();
    // The images are answered even when the disk cannot be written.
    if let Err(e) = blocking(move || disk::write(&dir, &to_write)).await {
        log_failure(command, "-", e);
    }
    out.extend(fetched);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn urls(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn only_https_urls_of_the_icon_hosts_are_taken_once_each_in_order() {
        let got = icon_urls(urls(&[
            "https://avatars.slack-edge.com/a.png",
            "http://avatars.slack-edge.com/b.png",
            "https://evil.example/c.png",
            "https://slack-edge.com.evil.example/d.png",
            "https://secure.gravatar.com/avatar/e",
            "not a url",
            "https://avatars.slack-edge.com/a.png",
            "https://emoji.slack-edge.com/f.png",
        ]));
        assert_eq!(
            got,
            urls(&[
                "https://avatars.slack-edge.com/a.png",
                "https://secure.gravatar.com/avatar/e",
                "https://emoji.slack-edge.com/f.png",
            ])
        );
    }

    #[test]
    fn no_more_than_the_limit_is_taken() {
        let many: Vec<String> = (0..ICONS_MAX + 5)
            .map(|i| format!("https://avatars.slack-edge.com/{i}.png"))
            .collect();
        let got = icon_urls(many.clone());
        assert_eq!(got.len(), ICONS_MAX);
        assert_eq!(got[..], many[..ICONS_MAX]);
    }
}
