//! SIGN-01: the sign-ins in memory: handed over, kept, wiped by Stop, never printed. Made-up tokens only.

use kesher_core::oauth::tokens::{Holder, SignIn};

fn sign_in(access: &str, refresh: &str, expires: f64, at: f64) -> SignIn {
    SignIn {
        access_token: access.into(),
        refresh_token: Some(refresh.into()),
        expires_at: Some(expires),
        token_endpoint: "https://as.example/token".into(),
        client_id: "made-up-client".into(),
        client_secret: Some("made-up-secret".into()),
        resource: "https://a.example/mcp".into(),
        at: Some(at),
        ..SignIn::default()
    }
}

#[test]
fn kept_until_stop_and_never_printed() {
    let holder = Holder::default();
    holder.hand("a", sign_in("access-1", "refresh-1", 10.0, 1.0));
    let shown = format!("{holder:?} {:?} {:?}", holder.get("a"), holder.take("a"));
    for secret in ["access-1", "refresh-1", "made-up-secret"] {
        assert!(!shown.contains(secret), "{shown}");
    }
    assert!(holder.get("a").is_some());
    let taken = holder.take("a").unwrap();
    holder.stop();
    assert!(holder.get("a").is_none() && holder.changes().is_empty());
    // A refresh that was running at Stop is not kept, even when the app handed the same again.
    holder.hand("a", sign_in("access-1", "refresh-1", 10.0, 1.0));
    assert!(!holder.keep("a", &taken, Some(sign_in("access-2", "refresh-2", 20.0, 1.0))));
    assert_eq!(holder.get("a").unwrap().access_token, "access-1");
}

#[test]
fn a_change_waits_for_the_app_and_an_older_copy_does_not_undo_it() {
    let holder = Holder::default();
    holder.hand("a", sign_in("access-1", "refresh-1", 10.0, 1.0));
    let taken = holder.take("a").unwrap();
    assert!(holder.keep("a", &taken, Some(sign_in("access-2", "refresh-2", 20.0, 1.0))));
    assert!(!holder.keep("a", &taken, None), "the entry changed since");
    let change = holder.changes().remove(0);
    // The app comes back with its old file.
    holder.hand("a", sign_in("access-1", "refresh-1", 10.0, 1.0));
    holder.keep_only(&[]);
    assert_eq!(holder.get("a").unwrap().access_token, "access-2");
    holder.sealed("a", change.version + 1);
    assert_eq!(holder.changes().len(), 1, "another version is not this one");
    holder.sealed("a", change.version);
    assert!(holder.changes().is_empty());
    holder.keep_only(&[]);
    assert!(holder.get("a").is_none(), "sealed, and the app no longer has it");
}

#[test]
fn a_new_sign_in_replaces_and_a_refused_one_is_not_taken_back() {
    let holder = Holder::default();
    holder.hand("a", sign_in("access-1", "refresh-1", 10.0, 1.0));
    let taken = holder.take("a").unwrap();
    assert!(holder.keep("a", &taken, None));
    holder.hand("a", sign_in("access-1", "refresh-1", 10.0, 1.0));
    assert!(holder.get("a").is_none(), "the service refused this refresh token");
    assert_eq!(holder.changes()[0].sign_in, None);
    holder.hand("a", sign_in("access-9", "refresh-9", 5.0, 2.0));
    assert_eq!(holder.get("a").unwrap().access_token, "access-9");
    assert!(holder.changes().is_empty());
}

#[test]
fn a_sign_out_is_not_undone_by_another_copy_of_the_same_sign_in() {
    let holder = Holder::default();
    holder.hand("a", sign_in("access-1", "refresh-1", 10.0, 1.0));
    holder.sign_out("a");
    // The app renewed it before it heard of the sign-out.
    holder.hand("a", sign_in("access-2", "refresh-2", 20.0, 1.0));
    assert!(holder.get("a").is_none());
    assert_eq!(holder.changes()[0].sign_in, None);
    holder.hand("a", sign_in("access-9", "refresh-9", 30.0, 2.0));
    assert_eq!(holder.get("a").unwrap().access_token, "access-9");
}

#[test]
fn the_same_hand_over_again_does_not_drop_a_running_refresh() {
    let holder = Holder::default();
    holder.hand("a", sign_in("access-1", "refresh-1", 10.0, 1.0));
    let taken = holder.take("a").unwrap();
    holder.hand("a", sign_in("access-1", "refresh-1", 10.0, 1.0));
    assert!(holder.keep("a", &taken, Some(sign_in("access-2", "refresh-2", 20.0, 1.0))), "the rotated token is not lost");
}
