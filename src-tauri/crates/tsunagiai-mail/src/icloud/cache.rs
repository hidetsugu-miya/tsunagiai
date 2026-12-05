//! What an iCloud account keeps in memory between calls (#2009): its App-specific password, so the keychain is not asked at every call, and one logged-in IMAP session of the sync, so the 10-second rounds do not connect and log in every time.
//! Both are plain values of one process and decide by their arguments only (the time is given), so their rules are tested without a server or the keychain.
//! An entry is dropped at once when the password is rewritten, the account is removed or iCloud refuses the password, and `ticket` stops an operation that began before such a drop from putting its old result back.

use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

/// A session that has not been used for this long is not trusted to be open: the sync polls about every 10 seconds, and an account that backs off waits 20, 40 and 80 seconds.
pub const IDLE_LIMIT: Duration = Duration::from_secs(60);
/// A session is logged out and opened again after this long, however often it is used.
pub const MAX_AGE: Duration = Duration::from_secs(10 * 60);

/// The kept passwords by address. It has no `Debug`, so a password cannot reach a log through it.
#[derive(Default)]
pub struct PasswordCache {
    kept: HashMap<String, String>,
    generation: u64,
}

impl PasswordCache {
    pub fn get(&self, address: &str) -> Option<String> {
        self.kept.get(address).cloned()
    }

    /// Taken before the keychain is read and given to `store`: a password read before a `forget` is not stored after it.
    pub fn ticket(&self) -> u64 {
        self.generation
    }

    /// Keeps `password` unless an address was forgotten since `ticket` was taken; says whether it was kept.
    pub fn store(&mut self, address: &str, password: String, ticket: u64) -> bool {
        if ticket != self.generation {
            return false;
        }
        self.kept.insert(address.to_owned(), password);
        true
    }

    pub fn forget(&mut self, address: &str) {
        self.kept.remove(address);
        self.generation += 1;
    }
}

struct Held<T> {
    session: T,
    opened: Instant,
    returned: Instant,
}

/// The idle session of each account (one at most), `T` being the logged-in session.
pub struct Pool<T> {
    held: HashMap<String, Held<T>>,
    generation: u64,
}

impl<T> Default for Pool<T> {
    fn default() -> Self {
        Self {
            held: HashMap::new(),
            generation: 0,
        }
    }
}

impl<T> Pool<T> {
    /// Taken before a session is taken or opened and given to `put`: a session of an account that was forgotten since is not put back.
    pub fn ticket(&self) -> u64 {
        self.generation
    }

    /// The idle session of `address` and the time it was opened, when it was returned within `IDLE_LIMIT` and opened within `MAX_AGE`; a session that is too old is dropped. The session leaves the pool either way.
    pub fn take(&mut self, address: &str, now: Instant) -> Option<(T, Instant)> {
        let held = self.held.remove(address)?;
        let idle = now.saturating_duration_since(held.returned);
        let age = now.saturating_duration_since(held.opened);
        (idle <= IDLE_LIMIT && age <= MAX_AGE).then_some((held.session, held.opened))
    }

    /// Keeps `session` as the idle session of `address` (the one kept before is dropped), or gives it back when an address was forgotten since `ticket` was taken.
    pub fn put(
        &mut self,
        address: &str,
        session: T,
        opened: Instant,
        now: Instant,
        ticket: u64,
    ) -> Result<(), T> {
        if ticket != self.generation {
            return Err(session);
        }
        self.held.insert(
            address.to_owned(),
            Held {
                session,
                opened,
                returned: now,
            },
        );
        Ok(())
    }

    pub fn forget(&mut self, address: &str) {
        self.held.remove(address);
        self.generation += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ME: &str = "me@icloud.com";

    #[test]
    fn a_stored_password_is_given_back_until_it_is_forgotten() {
        let mut cache = PasswordCache::default();
        assert_eq!(cache.get(ME), None);
        let ticket = cache.ticket();
        assert!(cache.store(ME, "abcd".into(), ticket));
        assert_eq!(cache.get(ME), Some("abcd".to_owned()));
        cache.forget(ME);
        assert_eq!(cache.get(ME), None);
    }

    #[test]
    fn a_password_that_is_entered_again_replaces_the_kept_one_and_leaves_the_others() {
        let mut cache = PasswordCache::default();
        let ticket = cache.ticket();
        cache.store(ME, "old".into(), ticket);
        cache.store("b@icloud.com", "other".into(), ticket);
        cache.forget(ME);
        let ticket = cache.ticket();
        assert!(cache.store(ME, "new".into(), ticket));
        assert_eq!(cache.get(ME), Some("new".to_owned()));
        assert_eq!(cache.get("b@icloud.com"), Some("other".to_owned()));
    }

    #[test]
    fn a_password_read_before_a_forget_is_not_stored_after_it() {
        let mut cache = PasswordCache::default();
        let ticket = cache.ticket();
        cache.forget(ME);
        assert!(!cache.store(ME, "removed".into(), ticket));
        assert_eq!(cache.get(ME), None);
    }

    #[test]
    fn an_idle_session_is_taken_once_and_only_by_its_account() {
        let mut pool = Pool::default();
        let t0 = Instant::now();
        let ticket = pool.ticket();
        assert!(pool.put(ME, 1u32, t0, t0, ticket).is_ok());
        assert!(pool.take("b@icloud.com", t0).is_none());
        let (session, opened) = pool.take(ME, t0 + Duration::from_secs(10)).unwrap();
        assert_eq!((session, opened), (1, t0));
        assert!(pool.take(ME, t0 + Duration::from_secs(10)).is_none());
    }

    #[test]
    fn a_session_idle_for_longer_than_the_limit_is_dropped_not_reused() {
        let mut pool = Pool::default();
        let t0 = Instant::now();
        pool.put(ME, 1u32, t0, t0, pool.ticket()).unwrap();
        assert!(pool
            .take(ME, t0 + IDLE_LIMIT + Duration::from_secs(1))
            .is_none());
        // It is gone, not kept for a later look.
        assert!(pool.take(ME, t0).is_none());
        pool.put(ME, 2u32, t0, t0, pool.ticket()).unwrap();
        assert!(pool.take(ME, t0 + IDLE_LIMIT).is_some());
    }

    #[test]
    fn a_session_used_often_is_still_opened_again_after_the_maximum_age() {
        let mut pool = Pool::default();
        let t0 = Instant::now();
        let late = t0 + MAX_AGE + Duration::from_secs(1);
        // Returned a second ago, so it is not idle, but it was opened too long ago.
        pool.put(ME, 1u32, t0, late - Duration::from_secs(1), pool.ticket())
            .unwrap();
        assert!(pool.take(ME, late).is_none());
    }

    #[test]
    fn a_session_put_again_replaces_the_one_kept() {
        let mut pool = Pool::default();
        let t0 = Instant::now();
        pool.put(ME, 1u32, t0, t0, pool.ticket()).unwrap();
        pool.put(ME, 2u32, t0, t0, pool.ticket()).unwrap();
        assert_eq!(pool.take(ME, t0).unwrap().0, 2);
        assert!(pool.take(ME, t0).is_none());
    }

    #[test]
    fn a_forget_drops_the_idle_session_and_refuses_one_that_was_out_during_it() {
        let mut pool = Pool::default();
        let t0 = Instant::now();
        pool.put(ME, 1u32, t0, t0, pool.ticket()).unwrap();
        let (session, opened) = pool.take(ME, t0).unwrap();
        let ticket = pool.ticket();
        pool.forget(ME);
        // The round that held the session ends after the account was removed: the session is given back to be closed.
        assert_eq!(pool.put(ME, session, opened, t0, ticket), Err(1));
        assert!(pool.take(ME, t0).is_none());
        pool.put(ME, 2u32, t0, t0, pool.ticket()).unwrap();
        pool.forget(ME);
        assert!(pool.take(ME, t0).is_none());
    }
}
