use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;
#[cfg(test)]
use ts_rs::TS;

use crate::fs::write_atomic;

const FILE: &str = "side-menu.json";

/// The names are those of `Screen` in `ts/nav.ts`.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub enum MenuScreen {
    Mail,
    Calendar,
    Todo,
    Slack,
    Orca,
    Database,
    Jira,
}

pub const SCREENS: [MenuScreen; 7] = [
    MenuScreen::Orca,
    MenuScreen::Mail,
    MenuScreen::Calendar,
    MenuScreen::Todo,
    MenuScreen::Slack,
    MenuScreen::Database,
    MenuScreen::Jira,
];

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct MenuEntry {
    pub screen: MenuScreen,
    pub enabled: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct MenuSettings {
    pub items: Vec<MenuEntry>,
}

impl Default for MenuSettings {
    fn default() -> Self {
        Self {
            items: SCREENS
                .iter()
                .map(|&screen| MenuEntry {
                    screen,
                    enabled: true,
                })
                .collect(),
        }
    }
}

pub fn mended(saved: Option<&Value>) -> MenuSettings {
    let mut items: Vec<MenuEntry> = Vec::new();
    let listed = saved.and_then(|v| v.get("items")).and_then(Value::as_array);
    for item in listed.into_iter().flatten() {
        let Some(screen) = item
            .get("screen")
            .and_then(|v| serde_json::from_value::<MenuScreen>(v.clone()).ok())
        else {
            continue;
        };
        if items.iter().any(|entry| entry.screen == screen) {
            continue;
        }
        let enabled = item.get("enabled").and_then(Value::as_bool).unwrap_or(true);
        items.push(MenuEntry {
            screen,
            enabled: enabled || screen == MenuScreen::Mail,
        });
    }
    for screen in SCREENS {
        if !items.iter().any(|entry| entry.screen == screen) {
            items.push(MenuEntry {
                screen,
                enabled: true,
            });
        }
    }
    MenuSettings { items }
}

pub fn load_settings(dir: &Path) -> MenuSettings {
    let saved = std::fs::read_to_string(dir.join(FILE))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok());
    mended(saved.as_ref())
}

/// What a connection reads in the background, and what Rust keeps connected for it, runs only while its screen is on (A-50, #680).
pub fn is_on(settings: &MenuSettings, screen: MenuScreen) -> bool {
    settings
        .items
        .iter()
        .any(|entry| entry.screen == screen && entry.enabled)
}

pub fn screen_on(dir: &Path, screen: MenuScreen) -> bool {
    is_on(&load_settings(dir), screen)
}

pub fn switched(before: &MenuSettings, after: &MenuSettings) -> Vec<(MenuScreen, bool)> {
    SCREENS
        .iter()
        .filter_map(|&screen| {
            let now = is_on(after, screen);
            (is_on(before, screen) != now).then_some((screen, now))
        })
        .collect()
}

pub fn save_settings(dir: &Path, settings: &MenuSettings) -> Result<(), String> {
    let text = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    write_atomic(dir, FILE, &text)
}

pub fn checked(items: Vec<MenuEntry>) -> Result<MenuSettings, String> {
    let whole = items.len() == SCREENS.len()
        && SCREENS
            .iter()
            .all(|screen| items.iter().filter(|e| e.screen == *screen).count() == 1);
    if !whole {
        return Err("メニューの項目が正しくありません".into());
    }
    if items
        .iter()
        .any(|e| e.screen == MenuScreen::Mail && !e.enabled)
    {
        return Err("受信トレイは外せません".into());
    }
    Ok(MenuSettings { items })
}
