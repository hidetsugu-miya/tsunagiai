pub mod todo_push;
pub mod todoist;

pub(crate) use tsunagiai_core::{accounts, api_error as gmail, auth, images, keychain};
pub(crate) use tsunagiai_slack::slack;

pub(crate) mod claude {
    pub use tsunagiai_core::{known_project, Summary};
}

#[cfg(test)]
const BINDINGS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../ts/bindings/");
