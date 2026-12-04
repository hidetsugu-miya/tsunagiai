//! A-46, T-11, M-15 (#1895): the windows that are in a window of their own when the app ends are made again when it starts.
//!
//! The list is kept in `orca-popouts.json` in the app config directory (`write_atomic`), one row for each window: the tab, the frame (logical coordinates) and whether the window is pinned.
//! It is read once, at the start of the app, so a write before the windows are made again can never replace it with an empty list.
//! A diff, a definition and a database tab are never in it (their conditions live in the memory of the screen), and a row that is unreadable, does not pass `check`, repeats a tab or is over the limit is dropped.
//! A change is written 500 ms after the first one that no write has taken yet (not at each move of a window). The app's end (the main window's Destroyed, `RunEvent::ExitRequested` and `RunEvent::Exit`) freezes the list and writes what is left,
//! so the windows that the end destroys are not taken out of it. A window leaves the list only by `orca_popout_end` (the screen did what the owner asked: the tab was closed or put back).

use std::{
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use super::{check, PopoutContent, PopoutTab, MAX_WINDOWS};
use crate::accounts::write_atomic;

const FILE: &str = "orca-popouts.json";
/// The most rows that the list holds: as many as the windows.
const MAX_SAVED: usize = MAX_WINDOWS;
/// The smallest and the largest size of a window that is restored (logical pixels). The smallest is the window's own `min_inner_size`.
const MIN_WIDTH: f64 = 360.0;
const MIN_HEIGHT: f64 = 240.0;
const MAX_SIZE: f64 = 16384.0;
/// The size of a window that has no frame to be restored to.
const DEFAULT_WIDTH: f64 = 960.0;
const DEFAULT_HEIGHT: f64 = 640.0;
/// The header of a window (`#popout-head`) is 40 px tall, and it is what the owner takes hold of: it must show at least this much on one monitor.
const HEADER: f64 = 40.0;
const GRAB_WIDTH: f64 = 100.0;
const GRAB_HEIGHT: f64 = 20.0;
/// A change is written this long after the first one that no write has taken yet.
const SETTLE: Duration = Duration::from_millis(500);

/// A window's place and size in logical coordinates: the outer position, and the inner size.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Frame {
    /// The frame of a window from what the OS says (physical pixels) and the scale of its monitor; none for a scale that is not a positive number.
    pub fn from_physical(position: (i32, i32), size: (u32, u32), scale: f64) -> Option<Frame> {
        if !scale.is_finite() || scale <= 0.0 {
            return None;
        }
        Some(Frame {
            x: f64::from(position.0) / scale,
            y: f64::from(position.1) / scale,
            width: f64::from(size.0) / scale,
            height: f64::from(size.1) / scale,
        })
    }

    /// The frame with a size inside the limits, or none when a number is not finite.
    pub fn sane(self) -> Option<Frame> {
        [self.x, self.y, self.width, self.height]
            .iter()
            .all(|v| v.is_finite())
            .then(|| Frame {
                width: self.width.clamp(MIN_WIDTH, MAX_SIZE),
                height: self.height.clamp(MIN_HEIGHT, MAX_SIZE),
                ..self
            })
    }
}

/// Whether the header of a window at `frame` is on a monitor enough to be taken hold of. No monitor is known (the display sleeps): the frame is taken as it is.
pub fn on_screen(frame: &Frame, monitors: &[Frame]) -> bool {
    if monitors.is_empty() {
        return true;
    }
    let (width, height) = (GRAB_WIDTH.min(frame.width), GRAB_HEIGHT.min(frame.height));
    let header_bottom = frame.y + HEADER.min(frame.height);
    monitors.iter().any(|m| {
        let across = (frame.x + frame.width).min(m.x + m.width) - frame.x.max(m.x);
        let down = header_bottom.min(m.y + m.height) - frame.y.max(m.y);
        across >= width && down >= height
    })
}

/// Where and how large a window is made.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Place {
    /// None leaves the position to the OS.
    pub position: Option<(f64, f64)>,
    pub size: (f64, f64),
}

/// The place of a window made from `frame`: the default size and no position when there is no frame; the saved size, and the saved position only when its header is on a monitor.
pub fn place(frame: Option<Frame>, monitors: &[Frame]) -> Place {
    match frame {
        None => Place {
            position: None,
            size: (DEFAULT_WIDTH, DEFAULT_HEIGHT),
        },
        Some(f) => Place {
            position: on_screen(&f, monitors).then_some((f.x, f.y)),
            size: (f.width, f.height),
        },
    }
}

/// One window of the list.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Entry {
    pub tab: PopoutTab,
    #[serde(default)]
    pub frame: Option<Frame>,
    #[serde(default)]
    pub pinned: bool,
}

/// Whether the window of a tab of this kind is kept: a diff, a definition and a database tab are held by the screen's memory only.
fn restorable(content: &PopoutContent) -> bool {
    !matches!(
        content,
        PopoutContent::Diff(_) | PopoutContent::Definition(_) | PopoutContent::Database(_)
    )
}

/// Why the file gave no list.
#[derive(Debug, PartialEq)]
pub enum ReadError {
    /// The file is there and cannot be read: it is left as it is, and nothing is written this run.
    Unreadable(String),
    /// The file is not a list: the next write replaces it.
    Broken(String),
}

/// The rows of the file that are kept (in order): each is checked as the screen's tab is, and a row of a kind that is not kept, a repeated tab and what is over the limit are dropped.
pub fn parse(text: &str) -> Result<Vec<Entry>, String> {
    let rows: Vec<serde_json::Value> =
        serde_json::from_str(text).map_err(|e| format!("{FILE} の形式が正しくありません: {e}"))?;
    let mut entries: Vec<Entry> = Vec::new();
    for row in rows {
        let Ok(mut entry) = serde_json::from_value::<Entry>(row) else {
            continue;
        };
        if !restorable(&entry.tab.content)
            || check(&entry.tab).is_err()
            || entries.iter().any(|e| e.tab.tab == entry.tab.tab)
        {
            continue;
        }
        entry.frame = entry.frame.and_then(Frame::sane);
        entries.push(entry);
        if entries.len() >= MAX_SAVED {
            break;
        }
    }
    Ok(entries)
}

/// The list in `dir`; a file that is not there is an empty list.
pub fn read(dir: &Path) -> Result<Vec<Entry>, ReadError> {
    let path = dir.join(FILE);
    match std::fs::read_to_string(&path) {
        Ok(text) => parse(&text).map_err(ReadError::Broken),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(ReadError::Unreadable(format!(
            "{} を読めません: {e}",
            path.display()
        ))),
    }
}

fn render(entries: &[Entry]) -> Result<String, String> {
    serde_json::to_string_pretty(entries).map_err(|e| e.to_string())
}

/// The list in memory. Every change says whether it changed anything, and none changes a frozen list.
#[derive(Default)]
pub struct Book {
    entries: Vec<Entry>,
    /// Where it is written; none writes nothing (the E2E build, or a file that could not be read).
    dir: Option<PathBuf>,
    frozen: bool,
    dirty: bool,
    /// A timer of `SETTLE` is running.
    timer: bool,
    /// The windows of the list were made again (once in a run).
    restored: bool,
}

impl Book {
    fn index(&self, tab: &str) -> Option<usize> {
        self.entries.iter().position(|e| e.tab.tab == tab)
    }

    fn changed(&mut self) -> bool {
        self.dirty = true;
        true
    }

    /// A window was made for the tab (replaces the row of the same tab). A kind that is not kept, a new row over the limit and a frozen list change nothing.
    pub fn upsert(&mut self, tab: PopoutTab, frame: Option<Frame>, pinned: bool) -> bool {
        if self.frozen || !restorable(&tab.content) {
            return false;
        }
        let entry = Entry { tab, frame, pinned };
        match self.index(&entry.tab.tab) {
            Some(i) if self.entries[i] == entry => return false,
            Some(i) => self.entries[i] = entry,
            None if self.entries.len() >= MAX_SAVED => return false,
            None => self.entries.push(entry),
        }
        self.changed()
    }

    /// The tab `was` is now `tab` (its id may be new): the frame and the pin stay. A tab that is not kept any more leaves the list.
    pub fn rename(&mut self, was: &str, tab: PopoutTab) -> bool {
        if self.frozen {
            return false;
        }
        let Some(i) = self.index(was) else {
            return false;
        };
        if !restorable(&tab.content) {
            self.entries.remove(i);
            return self.changed();
        }
        if self.entries[i].tab == tab {
            return false;
        }
        // The new id may be the id of another row: one row for each tab.
        if let Some(j) = self.index(&tab.tab).filter(|j| *j != i) {
            self.entries.remove(j);
        }
        let i = self.index(was).unwrap_or(i);
        self.entries[i].tab = tab;
        self.changed()
    }

    pub fn set_frame(&mut self, tab: &str, frame: Frame) -> bool {
        let Some(frame) = frame.sane() else {
            return false;
        };
        match self.index(tab) {
            Some(i) if !self.frozen && self.entries[i].frame != Some(frame) => {
                self.entries[i].frame = Some(frame);
                self.changed()
            }
            _ => false,
        }
    }

    pub fn set_pinned(&mut self, tab: &str, pinned: bool) -> bool {
        match self.index(tab) {
            Some(i) if !self.frozen && self.entries[i].pinned != pinned => {
                self.entries[i].pinned = pinned;
                self.changed()
            }
            _ => false,
        }
    }

    /// The screen ended the window of the tab (or the window could not be made again).
    pub fn remove(&mut self, tab: &str) -> bool {
        match self.index(tab) {
            Some(i) if !self.frozen => {
                self.entries.remove(i);
                self.changed()
            }
            _ => false,
        }
    }

    /// Whether a timer is to be started for the change just made (one at a time, and none when nothing is written).
    fn want_timer(&mut self) -> bool {
        let start = self.dirty && self.dir.is_some() && !self.timer;
        self.timer |= start;
        start
    }

    /// What is to be written now: the folder and the rows, once for each change.
    fn take_snapshot(&mut self) -> Option<(PathBuf, Vec<Entry>)> {
        self.timer = false;
        let dir = self.dir.clone()?;
        std::mem::take(&mut self.dirty).then(|| (dir, self.entries.clone()))
    }
}

/// The list of the windows to be made again, in the app's state.
#[derive(Default)]
pub struct Saved {
    book: Mutex<Book>,
    /// One write at a time, so an older list never lands after a newer one.
    io: Mutex<()>,
}

impl Saved {
    fn book(&self) -> MutexGuard<'_, Book> {
        self.book.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Reads the file once, at the start of the app; and says what to put in the app's log when it could not be read as a list.
    pub fn load(&self, dir: &Path) -> Option<String> {
        let (entries, write, failure) = match read(dir) {
            Ok(entries) => (entries, true, None),
            Err(ReadError::Broken(e)) => (Vec::new(), true, Some(e)),
            Err(ReadError::Unreadable(e)) => (Vec::new(), false, Some(e)),
        };
        let mut book = self.book();
        book.entries = entries;
        book.dir = write.then(|| dir.to_path_buf());
        failure
    }

    /// The rows now, in order.
    pub fn entries(&self) -> Vec<Entry> {
        self.book().entries.clone()
    }

    /// True the first time in a run: the windows of the list are to be made now.
    pub fn begin_restore(&self) -> bool {
        !std::mem::replace(&mut self.book().restored, true)
    }

    /// Changes the list, and starts the timer that writes it when something changed.
    pub fn apply(&self, app: &AppHandle, change: impl FnOnce(&mut Book) -> bool) {
        let start = {
            let mut book = self.book();
            change(&mut book) && book.want_timer()
        };
        if start {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(SETTLE).await;
                let _ = tauri::async_runtime::spawn_blocking(move || {
                    app.state::<Saved>().flush_logged();
                })
                .await;
            });
        }
    }

    /// The end of the app has begun: the windows it destroys stay in the list. What was changed and not written yet is written now.
    pub fn freeze(&self) {
        self.book().frozen = true;
        self.flush_logged();
    }

    /// Writes the list if it changed since it was written.
    pub fn flush(&self) -> Result<(), String> {
        let _one_at_a_time = self.io.lock().unwrap_or_else(|e| e.into_inner());
        let snapshot = self.book().take_snapshot();
        match snapshot {
            Some((dir, entries)) => write_atomic(&dir, FILE, &render(&entries)?),
            None => Ok(()),
        }
    }

    fn flush_logged(&self) {
        if let Err(e) = self.flush() {
            crate::gmail::log_failure("orca_popout_save", "-", e);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;
    use crate::{
        orca::OrcaStatus,
        orca_popout::{
            PopoutDatabase, PopoutDiff, PopoutGroup, PopoutMail, PopoutTerminal, PopoutTodo,
        },
        orca_selection::OrcaProjectRef,
    };

    fn status() -> OrcaStatus {
        serde_json::from_value(serde_json::json!("done")).unwrap()
    }

    fn tab(id: &str, content: PopoutContent) -> PopoutTab {
        PopoutTab {
            tab: id.into(),
            project: "p".into(),
            title: "zsh".into(),
            status: status(),
            label: "起動中".into(),
            environment: None,
            files: None,
            content,
        }
    }

    fn shell(id: &str) -> PopoutTab {
        tab(
            id,
            PopoutContent::Terminal(PopoutTerminal {
                handle: "term_a".into(),
                path: "/work/a".into(),
                stream: true,
                ended: false,
            }),
        )
    }

    fn task(id: &str) -> PopoutTab {
        PopoutTab {
            tab: format!("todo:{id}"),
            project: "todo".into(),
            content: PopoutContent::Todo(PopoutTodo { id: id.into() }),
            ..shell("x")
        }
    }

    fn mail() -> PopoutTab {
        PopoutTab {
            tab: "mail:a@example.com/t1".into(),
            project: "mail".into(),
            content: PopoutContent::Mail(PopoutMail {
                account: "a@example.com".into(),
                id: "t1".into(),
            }),
            ..shell("x")
        }
    }

    fn diff() -> PopoutTab {
        tab(
            "diff:1",
            PopoutContent::Diff(PopoutDiff {
                path: "/work/a".into(),
                relative: "a.rs".into(),
                commit: None,
            }),
        )
    }

    fn database() -> PopoutTab {
        tab(
            "db:1",
            PopoutContent::Database(PopoutDatabase {
                connection: "c".into(),
                name: "n".into(),
                database: "d".into(),
                table: None,
                tab: "sql".into(),
                page: 0,
                sql: String::new(),
            }),
        )
    }

    fn frame(x: f64, y: f64) -> Frame {
        Frame {
            x,
            y,
            width: 800.0,
            height: 600.0,
        }
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("tsunagiai-popouts-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn entry(tab: PopoutTab, frame: Option<Frame>, pinned: bool) -> Entry {
        Entry { tab, frame, pinned }
    }

    fn book_with(dir: Option<PathBuf>) -> Book {
        Book {
            dir,
            ..Book::default()
        }
    }

    // The primary monitor, one to its left (negative coordinates) and one above it.
    fn monitors() -> Vec<Frame> {
        vec![
            Frame {
                x: 0.0,
                y: 0.0,
                width: 1920.0,
                height: 1080.0,
            },
            Frame {
                x: -1280.0,
                y: 0.0,
                width: 1280.0,
                height: 800.0,
            },
            Frame {
                x: 0.0,
                y: -1080.0,
                width: 1920.0,
                height: 1080.0,
            },
        ]
    }

    #[test]
    fn the_list_comes_back_as_it_was_written() {
        let rows = vec![
            entry(shell("orca:a"), Some(frame(10.5, 20.25)), true),
            entry(task("T1"), None, false),
            entry(mail(), Some(frame(-300.0, 40.0)), false),
        ];
        assert_eq!(parse(&render(&rows).unwrap()).unwrap(), rows);
    }

    #[test]
    fn a_file_that_is_not_a_list_is_broken_and_a_missing_one_is_empty() {
        for text in ["not json", "{\"a\":1}", "", "null"] {
            assert!(parse(text).is_err(), "{text}");
        }
        let dir = temp_dir("broken");
        assert_eq!(read(&dir), Ok(Vec::new()));
        std::fs::write(dir.join(FILE), "not json").unwrap();
        assert!(matches!(read(&dir), Err(ReadError::Broken(e)) if e.contains(FILE)));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_file_that_cannot_be_read_is_unreadable() {
        let dir = temp_dir("unreadable");
        // A folder where the file should be: reading it fails, and it is not a missing file.
        std::fs::create_dir(dir.join(FILE)).unwrap();
        assert!(matches!(read(&dir), Err(ReadError::Unreadable(_))));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn rows_that_cannot_be_kept_are_dropped() {
        let good = entry(shell("orca:a"), Some(frame(0.0, 0.0)), false);
        let mut empty_id = shell("x");
        empty_id.tab = String::new();
        let rows = serde_json::json!([
            good,
            entry(diff(), None, false),
            entry(database(), None, true),
            entry(empty_id, None, false),
            entry(shell("orca:a"), Some(frame(5.0, 5.0)), true),
            "text",
            {"tab": "no other keys"},
            {"tab": 1, "frame": null},
            entry(shell("orca:b"), None, true),
        ]);
        let kept = parse(&rows.to_string()).unwrap();
        assert_eq!(kept, vec![good, entry(shell("orca:b"), None, true)]);
    }

    #[test]
    fn the_list_holds_at_most_one_row_for_each_window() {
        let rows: Vec<Entry> = (0..40)
            .map(|i| entry(shell(&format!("orca:{i}")), None, false))
            .collect();
        let kept = parse(&render(&rows).unwrap()).unwrap();
        assert_eq!(kept.len(), MAX_SAVED);
        assert_eq!(kept[0].tab.tab, "orca:0");
        assert_eq!(
            kept[MAX_SAVED - 1].tab.tab,
            format!("orca:{}", MAX_SAVED - 1)
        );
    }

    #[test]
    fn a_frame_keeps_its_size_inside_the_limits_and_a_row_without_one_stays() {
        let text = serde_json::json!([
            {"tab": shell("orca:a"), "frame": {"x": 1.0, "y": 2.0, "width": 10.0, "height": 99999.0}, "pinned": true},
            {"tab": shell("orca:b")},
            {"tab": shell("orca:c"), "frame": null, "pinned": false},
        ])
        .to_string();
        let kept = parse(&text).unwrap();
        assert_eq!(
            kept[0].frame,
            Some(Frame {
                x: 1.0,
                y: 2.0,
                width: MIN_WIDTH,
                height: MAX_SIZE
            })
        );
        assert!(kept[0].pinned);
        assert_eq!((kept[1].frame, kept[1].pinned), (None, false));
        assert_eq!(kept[2].frame, None);
        // A number that is not finite is no frame.
        let nan = Frame {
            x: f64::NAN,
            ..frame(0.0, 0.0)
        };
        assert_eq!(nan.sane(), None);
        assert_eq!(
            Frame {
                width: f64::INFINITY,
                ..frame(0.0, 0.0)
            }
            .sane(),
            None
        );
    }

    #[test]
    fn the_os_numbers_are_divided_by_the_scale() {
        assert_eq!(
            Frame::from_physical((246, 290), (1400, 1000), 2.0),
            Some(Frame {
                x: 123.0,
                y: 145.0,
                width: 700.0,
                height: 500.0
            })
        );
        assert_eq!(
            Frame::from_physical((-3000, -400), (800, 600), 2.0)
                .unwrap()
                .x,
            -1500.0
        );
        for scale in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            assert_eq!(
                Frame::from_physical((0, 0), (800, 600), scale),
                None,
                "{scale}"
            );
        }
    }

    #[test]
    fn a_header_that_is_on_a_monitor_is_on_screen_on_any_of_them() {
        let m = monitors();
        assert!(on_screen(&frame(100.0, 100.0), &m));
        // On the monitor at the left, which has negative coordinates.
        assert!(on_screen(&frame(-1000.0, 50.0), &m));
        // On the monitor above.
        assert!(on_screen(&frame(100.0, -900.0), &m));
        // Half of the window is off the right edge of the screen, and its header still shows 400 px.
        assert!(on_screen(&frame(1520.0, 100.0), &m));
    }

    #[test]
    fn a_header_that_is_on_no_monitor_is_off_screen() {
        let m = monitors();
        // Far away, as when a monitor was unplugged.
        assert!(!on_screen(&frame(5000.0, 100.0), &m));
        assert!(!on_screen(&frame(-1500.0, -200.0), &m));
        assert!(!on_screen(&frame(2600.0, 300.0), &m));
        // Only 50 px of the width show.
        assert!(!on_screen(&frame(1870.0, 100.0), &m));
        // Only 10 px of the header show at the bottom edge of the screen.
        assert!(!on_screen(&frame(100.0, 1070.0), &m));
        // Above the highest monitor: only the body of the window could show, and no part of the header does.
        assert!(!on_screen(&frame(100.0, -1090.0 - 1080.0), &m));
        // A hole between the monitors: the lower left of the primary monitor's neighbour.
        assert!(!on_screen(&frame(-1200.0, 900.0), &m));
    }

    #[test]
    fn with_no_monitor_known_the_frame_is_taken_as_it_is() {
        assert!(on_screen(&frame(99999.0, -99999.0), &[]));
        assert_eq!(
            place(Some(frame(99999.0, 5.0)), &[]),
            Place {
                position: Some((99999.0, 5.0)),
                size: (800.0, 600.0)
            }
        );
    }

    #[test]
    fn a_window_with_no_frame_gets_the_default_size_and_an_off_screen_one_loses_its_position() {
        let m = monitors();
        assert_eq!(
            place(None, &m),
            Place {
                position: None,
                size: (DEFAULT_WIDTH, DEFAULT_HEIGHT)
            }
        );
        assert_eq!(
            place(Some(frame(5000.0, 5.0)), &m),
            Place {
                position: None,
                size: (800.0, 600.0)
            }
        );
        assert_eq!(
            place(Some(frame(-500.0, 5.0)), &m),
            Place {
                position: Some((-500.0, 5.0)),
                size: (800.0, 600.0)
            }
        );
    }

    #[test]
    fn a_window_that_is_made_is_in_the_list_and_a_kind_that_is_not_kept_is_not() {
        let mut book = book_with(None);
        assert!(book.upsert(shell("orca:a"), Some(frame(1.0, 2.0)), true));
        assert!(
            !book.upsert(shell("orca:a"), Some(frame(1.0, 2.0)), true),
            "the same row is no change"
        );
        assert!(book.upsert(shell("orca:a"), Some(frame(3.0, 2.0)), true));
        assert!(!book.upsert(diff(), None, false));
        assert!(!book.upsert(database(), None, false));
        assert_eq!(book.entries.len(), 1);
        assert_eq!(book.entries[0].frame, Some(frame(3.0, 2.0)));
    }

    #[test]
    fn a_new_row_over_the_limit_is_not_kept() {
        let mut book = book_with(None);
        for i in 0..MAX_SAVED {
            assert!(book.upsert(shell(&format!("orca:{i}")), None, false));
        }
        assert!(!book.upsert(shell("orca:over"), None, false));
        assert!(
            book.upsert(shell("orca:0"), Some(frame(1.0, 1.0)), false),
            "a row that is there can change"
        );
        assert_eq!(book.entries.len(), MAX_SAVED);
    }

    #[test]
    fn the_frame_and_the_pin_are_set_by_the_id_of_the_tab() {
        let mut book = book_with(None);
        book.upsert(shell("orca:a"), None, false);
        assert!(book.set_frame("orca:a", frame(1.0, 2.0)));
        assert!(!book.set_frame("orca:a", frame(1.0, 2.0)));
        assert!(!book.set_frame("orca:none", frame(1.0, 2.0)));
        assert!(!book.set_frame(
            "orca:a",
            Frame {
                x: f64::NAN,
                ..frame(0.0, 0.0)
            }
        ));
        assert!(book.set_pinned("orca:a", true));
        assert!(!book.set_pinned("orca:a", true));
        assert!(!book.set_pinned("orca:none", true));
        assert_eq!(
            book.entries[0],
            entry(shell("orca:a"), Some(frame(1.0, 2.0)), true)
        );
    }

    #[test]
    fn a_tab_that_gets_a_new_id_keeps_its_row_with_the_frame_and_the_pin() {
        let mut book = book_with(None);
        book.upsert(shell("orca:term_a"), Some(frame(1.0, 2.0)), true);
        book.upsert(shell("orca:other"), None, false);
        assert!(book.rename("orca:term_a", shell("claude:1")));
        assert_eq!(
            book.entries[0],
            entry(shell("claude:1"), Some(frame(1.0, 2.0)), true)
        );
        assert!(book.index("orca:term_a").is_none());
        // The same tab again, and a tab the list does not know, change nothing.
        assert!(!book.rename("claude:1", shell("claude:1")));
        assert!(!book.rename("orca:term_a", shell("claude:2")));
        // The new id is the id of another row: the list keeps one row for it.
        assert!(book.rename("claude:1", shell("orca:other")));
        assert_eq!(book.entries.len(), 1);
        assert_eq!(
            book.entries[0],
            entry(shell("orca:other"), Some(frame(1.0, 2.0)), true)
        );
        // A tab that is not kept any more leaves the list.
        assert!(book.rename("orca:other", diff()));
        assert!(book.entries.is_empty());
    }

    #[test]
    fn a_window_that_the_screen_ended_leaves_the_list_by_its_id() {
        let mut book = book_with(None);
        book.upsert(shell("orca:a"), None, false);
        book.upsert(task("T1"), None, false);
        assert!(book.remove("orca:a"));
        assert!(!book.remove("orca:a"));
        assert_eq!(book.entries.len(), 1);
        assert_eq!(book.entries[0].tab.tab, "todo:T1");
    }

    #[test]
    fn a_frozen_list_changes_in_no_way() {
        let mut book = book_with(None);
        book.upsert(shell("orca:a"), Some(frame(1.0, 2.0)), false);
        book.upsert(shell("orca:b"), None, false);
        let before = book.entries.clone();
        book.frozen = true;
        assert!(!book.upsert(shell("orca:c"), None, false));
        assert!(!book.upsert(shell("orca:a"), None, true));
        assert!(!book.rename("orca:a", shell("orca:z")));
        assert!(!book.set_frame("orca:a", frame(9.0, 9.0)));
        assert!(!book.set_pinned("orca:a", true));
        assert!(!book.remove("orca:a"));
        assert_eq!(book.entries, before);
    }

    #[test]
    fn a_change_starts_one_timer_and_a_write_takes_what_changed_once() {
        let dir = temp_dir("timer");
        let mut book = book_with(Some(dir.clone()));
        assert!(!book.want_timer(), "nothing changed");
        book.upsert(shell("orca:a"), None, false);
        assert!(book.want_timer());
        book.set_frame("orca:a", frame(1.0, 1.0));
        assert!(!book.want_timer(), "the timer runs already");
        let (to, rows) = book.take_snapshot().unwrap();
        assert_eq!((to, rows.len()), (dir.clone(), 1));
        assert!(book.take_snapshot().is_none(), "no change since the write");
        book.set_pinned("orca:a", true);
        assert!(book.want_timer(), "a new timer after the write");
        // A list with no folder writes nothing and starts no timer.
        let mut none = book_with(None);
        none.upsert(shell("orca:a"), None, false);
        assert!(!none.want_timer());
        assert!(none.take_snapshot().is_none());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_list_is_written_and_read_back_and_the_frozen_list_keeps_what_it_has() {
        let dir = temp_dir("write");
        let saved = Saved::default();
        assert_eq!(saved.load(&dir), None);
        {
            let mut book = saved.book();
            book.upsert(shell("orca:a"), Some(frame(1.0, 2.0)), true);
            book.upsert(task("T1"), None, false);
        }
        saved.flush().unwrap();
        assert_eq!(
            read(&dir).unwrap(),
            vec![
                entry(shell("orca:a"), Some(frame(1.0, 2.0)), true),
                entry(task("T1"), None, false)
            ]
        );
        // The end: a change not written yet is written by the freeze, and nothing changes after it (the windows that the end destroys stay).
        saved.book().set_pinned("orca:a", false);
        saved.freeze();
        {
            let mut book = saved.book();
            assert!(!book.remove("orca:a"));
            assert!(!book.remove("todo:T1"));
        }
        saved.flush().unwrap();
        let rows = read(&dir).unwrap();
        assert_eq!(rows.len(), 2);
        assert!(!rows[0].pinned);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn what_was_read_is_not_written_back_empty_before_the_windows_are_made_again() {
        let dir = temp_dir("keep");
        std::fs::write(
            dir.join(FILE),
            render(&[entry(shell("orca:a"), Some(frame(1.0, 2.0)), true)]).unwrap(),
        )
        .unwrap();
        let before = std::fs::read_to_string(dir.join(FILE)).unwrap();
        let saved = Saved::default();
        assert_eq!(saved.load(&dir), None);
        // Writes that come before the restore (a flush at the end, a timer) find nothing changed.
        saved.flush().unwrap();
        saved.freeze();
        assert_eq!(std::fs::read_to_string(dir.join(FILE)).unwrap(), before);
        assert_eq!(saved.entries().len(), 1);
        assert!(saved.begin_restore());
        assert!(
            !saved.begin_restore(),
            "the windows are made again once in a run"
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_broken_file_starts_an_empty_list_that_is_written_and_an_unreadable_one_is_left_alone() {
        let dir = temp_dir("load");
        std::fs::write(dir.join(FILE), "[[").unwrap();
        let saved = Saved::default();
        let failure = saved.load(&dir).unwrap();
        assert!(failure.contains(FILE));
        assert!(saved.entries().is_empty());
        saved.book().upsert(shell("orca:a"), None, false);
        saved.flush().unwrap();
        assert_eq!(read(&dir).unwrap().len(), 1);
        std::fs::remove_dir_all(&dir).unwrap();

        let dir = temp_dir("load-unreadable");
        std::fs::create_dir(dir.join(FILE)).unwrap();
        let saved = Saved::default();
        assert!(saved.load(&dir).is_some());
        saved.book().upsert(shell("orca:a"), None, false);
        saved.flush().unwrap();
        assert!(dir.join(FILE).is_dir(), "nothing was written over it");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_group_popout_round_trips_through_saved_json_with_frame_and_pin() {
        let group = PopoutTab {
            tab: "group:feature-dev".into(),
            project: "group:feature-dev".into(),
            title: "feature-dev".into(),
            content: PopoutContent::Group(PopoutGroup {
                group_id: "group:feature-dev".into(),
                group_name: Some("feature-dev".into()),
                projects: vec![
                    OrcaProjectRef {
                        environment: None,
                        project_key: "proj_a".into(),
                    },
                    OrcaProjectRef {
                        environment: Some("Studio".into()),
                        project_key: "proj_b".into(),
                    },
                ],
                streamed: vec![None, Some("Studio".into())],
            }),
            ..shell("x")
        };
        assert!(restorable(&group.content));

        let dir = temp_dir("group-roundtrip");
        let saved = Saved::default();
        assert_eq!(saved.load(&dir), None);
        {
            let mut book = saved.book();
            assert!(book.upsert(group.clone(), Some(frame(120.0, 80.0)), true));
            assert!(book.set_frame("group:feature-dev", frame(200.0, 150.0)));
        }
        saved.flush().unwrap();
        assert_eq!(
            read(&dir).unwrap(),
            vec![entry(group.clone(), Some(frame(200.0, 150.0)), true)]
        );
        // Invalid group entry (empty projects) is dropped on parse while valid group stays.
        let mut bad = group.clone();
        bad.tab = "group:empty".into();
        bad.content = PopoutContent::Group(PopoutGroup {
            group_id: "group:empty".into(),
            group_name: Some("empty".into()),
            projects: vec![],
            streamed: vec![],
        });
        let rows = serde_json::json!([
            entry(group.clone(), Some(frame(200.0, 150.0)), true),
            entry(bad, None, false),
        ]);
        assert_eq!(
            parse(&rows.to_string()).unwrap(),
            vec![entry(group, Some(frame(200.0, 150.0)), true)]
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
