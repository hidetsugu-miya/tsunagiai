pub mod calendar;
pub mod disk_cache;
pub mod gmail;
pub mod icloud;
pub mod image_senders;
pub mod mail;
pub mod mail_address;
pub mod mail_attach;
pub mod mail_push;
pub mod mail_send;

pub(crate) use tsunagiai_core::{accounts, auth, images, keychain, markdown_patch};

#[cfg(test)]
const BINDINGS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../ts/bindings/");
