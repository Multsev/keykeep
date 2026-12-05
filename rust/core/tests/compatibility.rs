use keykeep_core::credentials::*;

#[test]
fn totp_vector() {
    assert_eq!(
        totp("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 59).as_deref(),
        Some("287082")
    );
    assert!(totp("!", 59).is_none());
}

#[test]
fn generator_respects_groups() {
    for symbols in [true, false] {
        let pw = generate_password(18, symbols).unwrap();
        assert_eq!(pw.len(), 18);
        assert!(pw.bytes().any(|v| v.is_ascii_alphabetic()));
        assert!(pw.bytes().any(|v| v.is_ascii_digit()));
        assert_eq!(pw.bytes().any(|v| !v.is_ascii_alphanumeric()), symbols);
    }
}
