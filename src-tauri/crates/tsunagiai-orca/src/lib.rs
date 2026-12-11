pub(crate) use tsunagiai_claude::claude_code;
pub(crate) use tsunagiai_core::{accounts, app_log, auth, identity, images, keychain, side_menu};
pub(crate) use tsunagiai_database::database;
pub(crate) use tsunagiai_mail::{gmail, mail_push};
#[cfg(test)]
pub(crate) use tsunagiai_orca_fs::orca_e2ee;
pub(crate) use tsunagiai_orca_fs::{
    formation_assets, formation_image, orca_diff, orca_handoff, orca_icon, orca_language,
    orca_link, orca_pairing, orca_selection, ssh,
};

/// The label of the main window (Tauri's default for the first window).
pub const MAIN_WINDOW: &str = "main";

pub mod ai_usage;
pub mod bot_log;
pub mod document_place;
pub mod formation;
pub mod formation_remote;
pub mod formation_server;
pub mod log_push;
pub mod lsp;
pub mod lsp_plugin;
pub mod machine_stats;
pub mod mcp_auth;
pub mod orca;
pub mod orca_account;
pub mod orca_attach;
pub mod orca_bot_chat;
pub mod orca_bot_image;
pub mod orca_bots;
pub mod orca_browse;
pub mod orca_files;
pub mod orca_popout;
pub mod orca_preview;
pub mod orca_stream;
pub mod orca_titles;
pub mod project_groups;
pub mod release_open;
pub mod screen_bridge;
pub mod sessions;
pub mod teammate;
pub mod terminal_open;

#[cfg(test)]
const BINDINGS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../ts/bindings/");
