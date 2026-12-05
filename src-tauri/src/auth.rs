use tauri::{AppHandle, State};

pub use tsunagiai_core::auth::*;

use crate::{
    accounts,
    calendar::{self, CalendarCache},
    disk_cache,
    gmail::{self, HeldThreads, InlineCache, SyncState},
};

/// Removes an account from tsunagiai: revokes its grant at Google and drops every trace of it kept here.
#[tauri::command]
pub async fn remove_account(
    app: AppHandle,
    auth: State<'_, Auth>,
    sync: State<'_, SyncState>,
    calendar: State<'_, CalendarCache>,
    images: State<'_, InlineCache>,
    threads: State<'_, HeldThreads>,
    account: String,
) -> Result<(), String> {
    sync.forget(&account);
    calendar.forget(&account);
    images.forget(&account);
    threads.forget(&account);
    let removed = match config_dir(&app) {
        Ok(dir) => {
            auth.remove(&dir, &account, |dir, list| {
                // Under the cache lock, so a save that began before cannot write this account's data back after the delete.
                disk_cache::exclusive(|| {
                    accounts::save_accounts(
                        dir,
                        &accounts::without_account(list.to_vec(), &account),
                    )?;
                    // The kept mail list and calendar hold this account's subjects and events.
                    [gmail::CACHE_FILE, calendar::CACHE_FILE]
                        .into_iter()
                        .try_for_each(|file| disk_cache::remove(dir, file))?;
                    // And the calendars the account had chosen to show.
                    calendar::forget_selection(dir, &account)
                })
            })
            .await
        }
        Err(e) => Err(e),
    };
    removed.map_err(|e| {
        eprintln!("tsunagiai: remove_account account={account} status=- error={e}");
        e
    })
}
