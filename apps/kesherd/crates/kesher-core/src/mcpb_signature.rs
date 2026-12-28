//! `mcpb-signature.ts`: the publisher signature of a `.mcpb` / `.dxt` extension, a detached PKCS#7 signature appended
//! after the ZIP. Signatures are checked with the `aws-lc-rs` already here; anything this reader does not understand
//! is `invalid` or `untrusted`, never trusted. The trusted roots are the caller's (reading the computer's store needs
//! the owner's decision): with none, no bundle is `signed`. It never replaces the approval. Nothing calls it yet
//! (CX2.4).
//!
//! Certificates on the way to the root must be within their dates, and an intermediate that names key usages must
//! allow code signing. Not checked: path length and name constraints, the signer's key usage bits, revocation, and
//! trusted timestamps (so a signature stops counting when its certificate expires).

use aws_lc_rs::digest;
use aws_lc_rs::signature::{self as sig, UnparsedPublicKey, VerificationAlgorithm};

use crate::json::Value;

const HEADER: &[u8] = b"MCPB_SIG_V1";
const FOOTER: &[u8] = b"MCPB_SIG_END";
/// A larger signature block is not a signature.
const MAX_SIGNATURE: usize = 256 * 1024;

/// The ZIP, its signature block when there is a well-formed one, and whether a footer has a damaged block.
#[derive(Debug, PartialEq, Eq)]
pub struct Split<'a> {
    /// The bytes that were signed.
    pub content: &'a [u8],
    /// The PKCS#7 DER.
    pub signature: Option<&'a [u8]>,
    /// A footer is there but the block around it is not well formed.
    pub broken: bool,
}

/// Splits a bundle file into the ZIP and its signature block.
pub fn split_signature(file: &[u8]) -> Split<'_> {
    let whole = |broken| Split { content: file, signature: None, broken };
    if file.len() < HEADER.len() + 4 + FOOTER.len() || !file.ends_with(FOOTER) {
        return whole(false);
    }
    let last = file.len() - FOOTER.len() - 4;
    let Some(header) = (0..=last).rev().find(|&at| file[at..].starts_with(HEADER)) else { return whole(true) };
    let start = header + HEADER.len() + 4;
    let Some(word) = file.get(header + HEADER.len()..start) else { return whole(true) };
    let length = u32::from_le_bytes([word[0], word[1], word[2], word[3]]) as usize;
    if length == 0 || length > MAX_SIGNATURE || start + length != file.len() - FOOTER.len() {
        return whole(true);
    }
    Split { content: &file[..header], signature: Some(&file[start..start + length]), broken: false }
}

/// Why a signature cannot be read.
#[derive(Debug)]
enum Unread {
    Der(String),
    Certificate,
}

fn der<T>(why: &str) -> Result<T, Unread> {
    Err(Unread::Der(why.to_string()))
}

/// One DER element: its tag, all its bytes and its content.
#[derive(Debug, Clone, Copy)]
struct Der<'a> {
    tag: u8,
    all: &'a [u8],
    body: &'a [u8],
}

fn read_der(buf: &[u8]) -> Result<Der<'_>, Unread> {
    if buf.len() < 2 {
        return der("short");
    }
    let tag = buf[0];
    if tag & 0x1f == 0x1f {
        return der("long tag");
    }
    let (mut len, mut body) = (usize::from(buf[1]), 2);
    if len & 0x80 != 0 {
        let n = len & 0x7f;
        if n == 0 || n > 4 || body + n > buf.len() {
            return der("bad length");
        }
        len = buf[body..body + n].iter().fold(0, |len, &b| len * 256 + usize::from(b));
        body += n;
    }
    match body.checked_add(len).filter(|end| *end <= buf.len()) {
        Some(end) => Ok(Der { tag, all: &buf[..end], body: &buf[body..end] }),
        None => der("past the end"),
    }
}

fn children(el: Der<'_>) -> Result<Vec<Der<'_>>, Unread> {
    let mut out = Vec::new();
    let mut at = el.body;
    while !at.is_empty() {
        let child = read_der(at)?;
        at = &at[child.all.len()..];
        out.push(child);
        if out.len() > 10_000 {
            return der("too many");
        }
    }
    Ok(out)
}

/// Whether every element inside is strict DER. A certificate the TypeScript's reader would refuse must be refused.
fn well_formed(el: Der<'_>, depth: usize) -> bool {
    let head = el.all.len() - el.body.len();
    let minimal = head == 2 || (el.all[2] != 0 && (head > 3 || el.all[2] >= 0x80));
    if !minimal || depth > 32 {
        return false;
    }
    if el.tag & 0x20 != 0 {
        // Of the universal types only a sequence and a set are built of others.
        return (el.tag & 0xc0 != 0 || el.tag == 0x30 || el.tag == 0x31) && children(el).is_ok_and(|all| all.into_iter().all(|c| well_formed(c, depth + 1)));
    }
    match (el.tag, el.body) {
        (0x10 | 0x11, _) => false,
        (0x01, b) => b.len() == 1 && (b[0] == 0 || b[0] == 0xff),
        (0x02 | 0x0a, b) => !b.is_empty() && !matches!(b, [0, next, ..] if *next < 0x80) && !matches!(b, [0xff, next, ..] if *next >= 0x80),
        (0x03, b) => b.first().is_some_and(|unused| *unused <= 7),
        (0x05, b) => b.is_empty(),
        (0x06, b) => b.last().is_some_and(|last| last & 0x80 == 0) && b.iter().enumerate().all(|(i, x)| *x != 0x80 || (i > 0 && b[i - 1] & 0x80 != 0)),
        (0x0c, b) => std::str::from_utf8(b).is_ok(),
        (0x1c, b) => b.len() % 4 == 0,
        (0x1e, b) => b.len() % 2 == 0,
        _ => true,
    }
}

fn expect(el: Option<&Der<'_>>, tag: u8) -> Result<(), Unread> {
    match el {
        Some(el) if el.tag == tag => Ok(()),
        _ => der(&format!("expected tag {tag:x}")),
    }
}

/// The element at `at`, which must have `tag`.
fn take<'a>(all: &[Der<'a>], at: usize, tag: u8) -> Result<Der<'a>, Unread> {
    expect(all.get(at), tag)?;
    Ok(all[at])
}

/// An OBJECT IDENTIFIER as dotted text.
fn oid(el: Der<'_>) -> Result<String, Unread> {
    let Some((&first, rest)) = el.body.split_first() else { return der("empty oid") };
    let top = (first / 40).min(2);
    let mut out = format!("{top}.{}", first - top * 40);
    let mut v: u64 = 0;
    for &b in rest {
        v = v.saturating_mul(128).saturating_add(u64::from(b & 0x7f));
        if b & 0x80 == 0 {
            out.push_str(&format!(".{v}"));
            v = 0;
        }
    }
    Ok(out)
}

fn oid_at(all: &[Der<'_>], at: usize) -> Result<String, Unread> {
    oid(take(all, at, 0x06)?)
}

const SIGNED_DATA: &str = "1.2.840.113549.1.7.2";
const MESSAGE_DIGEST: &str = "1.2.840.113549.1.9.4";
const CODE_SIGNING: &str = "1.3.6.1.5.5.7.3.3";
const ANY_EKU: &str = "2.5.29.37.0";

/// A digest a signature may use (SHA-1 is refused).
#[derive(Debug, Clone, Copy, PartialEq)]
enum Digest {
    Sha256,
    Sha384,
    Sha512,
}

impl Digest {
    fn of(self, data: &[u8]) -> Vec<u8> {
        let alg = match self {
            Digest::Sha256 => &digest::SHA256,
            Digest::Sha384 => &digest::SHA384,
            Digest::Sha512 => &digest::SHA512,
        };
        digest::digest(alg, data).as_ref().to_vec()
    }
}

/// A certificate's key.
#[derive(Debug, Clone, PartialEq)]
enum KeyKind {
    Rsa,
    Ec(String),
    Ed25519,
    Other,
}

/// What the check reads of one certificate.
#[derive(Debug, Clone)]
pub struct Certificate {
    der: Vec<u8>,
    tbs: Vec<u8>,
    signature_algorithm: String,
    signature: Vec<u8>,
    serial: String,
    issuer: Vec<u8>,
    subject: Vec<u8>,
    issuer_text: Vec<String>,
    subject_text: Vec<String>,
    valid_from: Option<String>,
    valid_to: Option<String>,
    key_kind: KeyKind,
    key: Vec<u8>,
    ca: bool,
    /// `keyCertSign`, when there is a key usage.
    cert_sign: Option<bool>,
    extended: Option<Vec<String>>,
    key_id: Option<Vec<u8>>,
    authority_key_id: Option<Vec<u8>>,
    authority_serial: Option<String>,
}

fn serial_text(bytes: &[u8]) -> String {
    let from = bytes.iter().position(|b| *b != 0).unwrap_or(bytes.len().saturating_sub(1));
    bytes[from..].iter().map(|b| format!("{b:02X}")).collect()
}

/// A name's lines as Node writes them (`CN=…`, several of one part joined by `+`).
fn name_lines(name: Der<'_>) -> Result<Vec<String>, Unread> {
    let mut lines = Vec::new();
    for part in children(name)? {
        let mut line = Vec::new();
        for attribute in children(part)? {
            let pair = children(attribute)?;
            let key = match oid_at(&pair, 0)?.as_str() {
                "2.5.4.3" => "CN".to_string(),
                "2.5.4.10" => "O".to_string(),
                "2.5.4.11" => "OU".to_string(),
                other => other.to_string(),
            };
            let Some(value) = pair.get(1) else { return Err(Unread::Certificate) };
            let text = match value.tag {
                0x1e => String::from_utf16_lossy(&value.body.chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect::<Vec<_>>()),
                0x1c => value.body.chunks_exact(4).map(|c| char::from_u32(u32::from_be_bytes([c[0], c[1], c[2], c[3]])).unwrap_or('\u{fffd}')).collect(),
                0x14 => value.body.iter().map(|&b| char::from(b)).collect(),
                _ => String::from_utf8_lossy(value.body).into_owned(),
            };
            line.push(format!("{key}={}", escaped(&text)));
        }
        lines.push(line.join("+"));
    }
    Ok(lines)
}

/// RFC 2253 escapes.
fn escaped(text: &str) -> String {
    let count = text.chars().count();
    let mut out = String::new();
    for (i, c) in text.chars().enumerate() {
        if ",+\"\\<>;".contains(c) || (i == 0 && (c == '#' || c == ' ')) || (i + 1 == count && c == ' ') {
            out.push('\\');
            out.push(c);
        } else if c < ' ' || c == '\u{7f}' {
            out.push_str(&format!("\\{:02X}", u32::from(c)));
        } else {
            out.push(c);
        }
    }
    out
}

/// A UTCTime or GeneralizedTime as ISO text.
fn time(el: &Der<'_>) -> Option<String> {
    let text = std::str::from_utf8(el.body).ok()?.strip_suffix('Z')?;
    if !text.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let full = match (el.tag, text.len()) {
        (0x17, 12) => format!("{}{text}", if &text[..2] < "50" { "20" } else { "19" }),
        (0x18, 14) => text.to_string(),
        _ => return None,
    };
    let at = |from, to| &full[from..to];
    // A date no calendar has is no date (and would compare as text).
    let within = |from: usize, low: u8, high: u8| full[from..from + 2].parse::<u8>().is_ok_and(|n| (low..=high).contains(&n));
    if !(within(4, 1, 12) && within(6, 1, 31) && within(8, 0, 23) && within(10, 0, 59) && within(12, 0, 59)) {
        return None;
    }
    Some(format!("{}-{}-{}T{}:{}:{}.000Z", at(0, 4), at(4, 6), at(6, 8), at(8, 10), at(10, 12), at(12, 14)))
}

/// The bytes of a BIT STRING with no unused bits.
fn bits<'a>(el: Der<'a>) -> Result<&'a [u8], Unread> {
    match el.body.split_first() {
        Some((0, rest)) => Ok(rest),
        _ => Err(Unread::Certificate),
    }
}

impl Certificate {
    /// Reads one DER certificate; `None` when it cannot be read.
    pub fn from_der(der_bytes: &[u8]) -> Option<Certificate> {
        Certificate::read(der_bytes).ok()
    }

    fn read(bytes: &[u8]) -> Result<Certificate, Unread> {
        let whole = read_der(bytes)?;
        let outer = children(whole)?;
        if whole.all.len() != bytes.len() || outer.len() != 3 || !well_formed(whole, 0) {
            return Err(Unread::Certificate);
        }
        let tbs_el = take(&outer, 0, 0x30)?;
        let tbs = children(tbs_el)?;
        let first = usize::from(tbs.first().is_some_and(|t| t.tag == 0xa0));
        if first == 1 && !matches!(children(tbs[0])?.as_slice(), [v] if v.tag == 0x02 && matches!(v.body, [0..=2])) {
            return Err(Unread::Certificate);
        }
        let serial = take(&tbs, first, 0x02)?;
        let inner_algorithm = take(&tbs, first + 1, 0x30)?;
        let outer_algorithm = take(&outer, 1, 0x30)?;
        if inner_algorithm.all != outer_algorithm.all {
            return Err(Unread::Certificate);
        }
        let issuer = take(&tbs, first + 2, 0x30)?;
        let validity = children(take(&tbs, first + 3, 0x30)?)?;
        let subject = take(&tbs, first + 4, 0x30)?;
        let spki = children(take(&tbs, first + 5, 0x30)?)?;
        let key_algorithm = children(take(&spki, 0, 0x30)?)?;
        let key_kind = match oid_at(&key_algorithm, 0)?.as_str() {
            "1.2.840.113549.1.1.1" => KeyKind::Rsa,
            "1.2.840.10045.2.1" => KeyKind::Ec(oid_at(&key_algorithm, 1)?),
            "1.3.101.112" => KeyKind::Ed25519,
            _ => KeyKind::Other,
        };
        let mut cert = Certificate {
            der: bytes.to_vec(),
            tbs: tbs_el.all.to_vec(),
            signature_algorithm: oid_at(&children(outer_algorithm)?, 0)?,
            signature: bits(take(&outer, 2, 0x03)?)?.to_vec(),
            serial: serial_text(serial.body),
            issuer: issuer.all.to_vec(),
            subject: subject.all.to_vec(),
            issuer_text: name_lines(issuer)?,
            subject_text: name_lines(subject)?,
            valid_from: validity.first().and_then(time),
            valid_to: validity.get(1).and_then(time),
            key_kind,
            key: bits(take(&spki, 1, 0x03)?)?.to_vec(),
            ca: false,
            cert_sign: None,
            extended: None,
            key_id: None,
            authority_key_id: None,
            authority_serial: None,
        };
        if let Some(wrapped) = tbs.iter().skip(first + 6).find(|t| t.tag == 0xa3) {
            let mut seen = Vec::new();
            for extension in children(take(&children(*wrapped)?, 0, 0x30)?)? {
                let parts = children(extension)?;
                let id = oid_at(&parts, 0)?;
                if seen.contains(&id) {
                    return Err(Unread::Certificate);
                }
                let value = take(&parts, parts.len().saturating_sub(1), 0x04)?;
                let inside = || read_der(value.body);
                match id.as_str() {
                    "2.5.29.19" => cert.ca = children(inside()?)?.first().is_some_and(|b| b.tag == 0x01 && b.body != [0]),
                    "2.5.29.15" => cert.cert_sign = Some(inside()?.body.get(1).is_some_and(|b| b & 0x04 != 0)),
                    "2.5.29.37" => cert.extended = Some(children(inside()?)?.into_iter().map(oid).collect::<Result<_, _>>()?),
                    "2.5.29.14" => cert.key_id = Some(inside()?.body.to_vec()),
                    "2.5.29.35" => {
                        for field in children(inside()?)? {
                            match field.tag {
                                0x80 => cert.authority_key_id = Some(field.body.to_vec()),
                                0x82 => cert.authority_serial = Some(serial_text(field.body)),
                                _ => {}
                            }
                        }
                    }
                    _ => {}
                }
                seen.push(id);
            }
        }
        Ok(cert)
    }

    /// Whether `at` (ISO) is within the certificate's dates; a date that cannot be read is not.
    fn in_date(&self, at: &str) -> bool {
        matches!((&self.valid_from, &self.valid_to), (Some(from), Some(to)) if from.as_str() <= at && at <= to.as_str())
    }

    /// Whether it may be used for signing code: it names no extended key usage, or one that allows it.
    fn for_code(&self) -> bool {
        self.extended.as_ref().is_none_or(|e| e.iter().any(|u| u == CODE_SIGNING || u == ANY_EKU))
    }

    /// SHA-256 of the certificate, `AB:CD:…`.
    pub fn fingerprint(&self) -> String {
        Digest::Sha256.of(&self.der).iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(":")
    }

    /// Whether `issuer` is named as this certificate's issuer and may sign certificates.
    fn issued_by(&self, issuer: &Certificate) -> bool {
        self.issuer == issuer.subject
            && issuer.cert_sign != Some(false)
            && !matches!((&self.authority_key_id, &issuer.key_id), (Some(a), Some(b)) if a != b)
            && self.authority_serial.as_ref().is_none_or(|s| *s == issuer.serial)
    }

    fn signed_by(&self, issuer: &Certificate) -> bool {
        let (rsa, digest) = match self.signature_algorithm.as_str() {
            "1.2.840.113549.1.1.11" => (true, Some(Digest::Sha256)),
            "1.2.840.113549.1.1.12" => (true, Some(Digest::Sha384)),
            "1.2.840.113549.1.1.13" => (true, Some(Digest::Sha512)),
            "1.2.840.10045.4.3.2" => (false, Some(Digest::Sha256)),
            "1.2.840.10045.4.3.3" => (false, Some(Digest::Sha384)),
            "1.2.840.10045.4.3.4" => (false, Some(Digest::Sha512)),
            "1.3.101.112" => return issuer.key_kind == KeyKind::Ed25519 && verified(&sig::ED25519, &issuer.key, &self.tbs, &self.signature),
            _ => return false,
        };
        let right_key = if rsa { issuer.key_kind == KeyKind::Rsa } else { matches!(issuer.key_kind, KeyKind::Ec(_)) };
        right_key && digest.is_some_and(|d| issuer.verifies(d, &self.tbs, &self.signature))
    }

    /// Checks a signature over `data` with this certificate's RSA (PKCS#1 v1.5, 2048 bits and up) or ECDSA key.
    fn verifies(&self, digest: Digest, data: &[u8], signature: &[u8]) -> bool {
        use Digest::{Sha256, Sha384, Sha512};
        let alg: &'static dyn VerificationAlgorithm = match (&self.key_kind, digest) {
            (KeyKind::Rsa, Sha256) => &sig::RSA_PKCS1_2048_8192_SHA256,
            (KeyKind::Rsa, Sha384) => &sig::RSA_PKCS1_2048_8192_SHA384,
            (KeyKind::Rsa, Sha512) => &sig::RSA_PKCS1_2048_8192_SHA512,
            (KeyKind::Ec(curve), digest) => match (curve.as_str(), digest) {
                ("1.2.840.10045.3.1.7", Sha256) => &sig::ECDSA_P256_SHA256_ASN1,
                ("1.2.840.10045.3.1.7", Sha384) => &sig::ECDSA_P256_SHA384_ASN1,
                ("1.2.840.10045.3.1.7", Sha512) => &sig::ECDSA_P256_SHA512_ASN1,
                ("1.3.132.0.34", Sha256) => &sig::ECDSA_P384_SHA256_ASN1,
                ("1.3.132.0.34", Sha384) => &sig::ECDSA_P384_SHA384_ASN1,
                ("1.3.132.0.34", Sha512) => &sig::ECDSA_P384_SHA512_ASN1,
                ("1.3.132.0.35", Sha512) => &sig::ECDSA_P521_SHA512_ASN1,
                _ => return false,
            },
            _ => return false,
        };
        verified(alg, &self.key, data, signature)
    }
}

fn verified(alg: &'static dyn VerificationAlgorithm, key: &[u8], data: &[u8], signature: &[u8]) -> bool {
    UnparsedPublicKey::new(alg, key).verify(data, signature).is_ok()
}

/// The parts of a PKCS#7 SignedData that the check needs.
struct Parsed {
    certs: Vec<Certificate>,
    digest: Digest,
    signed_attributes: Vec<u8>,
    message_digest: Vec<u8>,
    signature: Vec<u8>,
    serial: String,
}

fn parse(bytes: &[u8]) -> Result<Parsed, Unread> {
    let info = read_der(bytes)?;
    if info.all.len() != bytes.len() {
        return der("trailing bytes");
    }
    expect(Some(&info), 0x30)?;
    let top = children(info)?;
    if oid_at(&top, 0)? != SIGNED_DATA {
        return der("not signed data");
    }
    let signed = take(&children(take(&top, 1, 0xa0)?)?, 0, 0x30)?;
    let parts = children(signed)?;
    let mut certs = Vec::new();
    let mut signers = None;
    for p in parts.iter().skip(3) {
        if p.tag == 0xa0 {
            for c in children(*p)?.into_iter().filter(|c| c.tag == 0x30) {
                certs.push(Certificate::read(c.all).map_err(|_| Unread::Certificate)?);
            }
        }
        if p.tag == 0x31 {
            signers = Some(*p);
        }
    }
    expect(signers.as_ref(), 0x31)?;
    let infos = signers.map(children).transpose()?.unwrap_or_default();
    if infos.len() != 1 {
        return der("expected one signer");
    }
    let si = children(take(&infos, 0, 0x30)?)?;
    let issuer_serial = children(take(&si, 1, 0x30)?)?;
    let serial = serial_text(take(&issuer_serial, 1, 0x02)?.body);
    let digest = match oid_at(&children(take(&si, 2, 0x30)?)?, 0)?.as_str() {
        "2.16.840.1.101.3.4.2.1" => Digest::Sha256,
        "2.16.840.1.101.3.4.2.2" => Digest::Sha384,
        "2.16.840.1.101.3.4.2.3" => Digest::Sha512,
        _ => return der("unsupported digest"),
    };
    let attributes = take(&si, 3, 0xa0)?;
    let mut message_digest = None;
    for a in children(attributes)? {
        expect(Some(&a), 0x30)?;
        let pair = children(a)?;
        if oid_at(&pair, 0)? != MESSAGE_DIGEST {
            continue;
        }
        let values = children(take(&pair, 1, 0x31)?)?;
        message_digest = Some(take(&values, 0, 0x04)?.body.to_vec());
    }
    let Some(message_digest) = message_digest else { return der("no message digest") };
    let signature = take(&si, 5, 0x04)?.body.to_vec();
    let mut signed_attributes = attributes.all.to_vec();
    signed_attributes[0] = 0x31;
    Ok(Parsed { certs, digest, signed_attributes, message_digest, signature, serial })
}

/// How the signer's certificate is trusted.
#[derive(PartialEq)]
enum Trust {
    Root,
    SelfSigned,
    None,
}

fn issuer_in<'a>(cert: &Certificate, pool: &'a [Certificate], usable: impl Fn(&Certificate) -> bool) -> Option<&'a Certificate> {
    pool.iter().find(|c| !std::ptr::eq(*c, cert) && c.ca && usable(c) && cert.issued_by(c) && cert.signed_by(c))
}

/// With `at`, only certificates that may carry trust then are used.
fn trust_of(signer: &Certificate, others: &[Certificate], roots: &[Certificate], at: Option<&str>) -> Trust {
    let root_ok = |c: &Certificate| at.is_none_or(|at| c.in_date(at));
    let other_ok = |c: &Certificate| at.is_none_or(|at| c.in_date(at) && c.for_code());
    let mut current = signer;
    for _ in 0..8 {
        if roots.iter().any(|r| r.der == current.der && root_ok(r)) {
            return Trust::Root;
        }
        if current.issued_by(current) && current.signed_by(current) {
            return if std::ptr::eq(current, signer) { Trust::SelfSigned } else { Trust::None };
        }
        if issuer_in(current, roots, root_ok).is_some() {
            return Trust::Root;
        }
        let Some(next) = issuer_in(current, others, other_ok) else { return Trust::None };
        current = next;
    }
    Trust::None
}

/// What the signature says about a bundle.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Signature {
    /// `signed`, `self-signed`, `untrusted`, `invalid` or `unsigned`.
    pub status: &'static str,
    /// The signer's common name, else organisation.
    pub publisher: Option<String>,
    /// Who issued the signer's certificate.
    pub issuer: Option<String>,
    /// The certificate's first day, ISO.
    pub valid_from: Option<String>,
    /// Its last day, ISO.
    pub valid_to: Option<String>,
    /// SHA-256 of the signer's certificate.
    pub fingerprint: Option<String>,
    /// Why it is `invalid` or `untrusted`.
    pub reason: Option<String>,
}

impl Signature {
    /// The result as saved with the extension.
    pub fn to_value(&self) -> Value {
        let mut out = vec![("status".to_string(), Value::text(self.status))];
        let rest = [("publisher", &self.publisher), ("issuer", &self.issuer), ("validFrom", &self.valid_from), ("validTo", &self.valid_to), ("fingerprint", &self.fingerprint), ("reason", &self.reason)];
        out.extend(rest.into_iter().filter_map(|(k, v)| Some((k.to_string(), Value::text(v.as_ref()?)))));
        Value::Obj(out)
    }
}

fn field(lines: &[String], key: &str) -> Option<String> {
    let value = lines.iter().find_map(|line| line.strip_prefix(key)?.strip_prefix('='))?;
    Some(kesher_base::js::trim(value)).filter(|v| !v.is_empty()).map(str::to_string)
}

fn invalid(why: impl Into<String>) -> Signature {
    Signature { status: "invalid", reason: Some(why.into()), ..Signature::default() }
}

/// Checks a `.mcpb` file against the trusted `roots`, with the certificates' dates checked at `now` (ms): the ZIP to
/// unpack and what the signature says.
pub fn check_mcpb_signature<'a>(file: &'a [u8], roots: &[Certificate], now: f64) -> (&'a [u8], Signature) {
    let split = split_signature(file);
    let content = split.content;
    if split.broken {
        return (content, invalid("The signature block at the end of the file is damaged."));
    }
    let Some(block) = split.signature else { return (content, Signature { status: "unsigned", ..Signature::default() }) };
    let parsed = match parse(block) {
        Ok(parsed) => parsed,
        Err(why) => {
            let why = match why {
                Unread::Der(why) => why,
                Unread::Certificate => "bad certificate".to_string(),
            };
            return (content, invalid(format!("The signature cannot be read ({why}).")));
        }
    };
    // Every other certificate in the bundle must carry a signature that checks out: a damaged or foreign one refuses
    // the bundle (more than the TypeScript refuses).
    let signer = signer_of(&parsed);
    let accounted = |c: &Certificate| {
        signer.is_some_and(|s| std::ptr::eq(s, c)) || parsed.certs.iter().chain(roots).any(|by| c.issued_by(by) && c.signed_by(by)) || roots.iter().any(|r| r.der == c.der)
    };
    if !parsed.certs.iter().all(accounted) {
        return (content, invalid("The signature cannot be read (bad certificate)."));
    }
    (content, judge(content, &parsed, roots, &kesher_base::date::iso(now)))
}

fn signer_of(p: &Parsed) -> Option<&Certificate> {
    p.certs.iter().find(|c| c.serial == p.serial).or_else(|| p.certs.first())
}

fn judge(content: &[u8], p: &Parsed, roots: &[Certificate], now: &str) -> Signature {
    let Some(signer) = signer_of(p) else { return invalid("The signature carries no certificate.") };
    let about = Signature {
        status: "invalid",
        publisher: field(&signer.subject_text, "CN").or_else(|| field(&signer.subject_text, "O")),
        issuer: field(&signer.issuer_text, "CN").or_else(|| field(&signer.issuer_text, "O")),
        valid_from: signer.valid_from.clone(),
        valid_to: signer.valid_to.clone(),
        fingerprint: Some(signer.fingerprint()),
        reason: None,
    };
    let say = |status, reason: Option<&str>| Signature { status, reason: reason.map(str::to_string), ..about.clone() };
    if p.digest.of(content) != p.message_digest {
        return say("invalid", Some("The bundle was changed after it was signed."));
    }
    if !signer.verifies(p.digest, &p.signed_attributes, &p.signature) {
        return say("invalid", Some("The signature does not match its certificate."));
    }
    match trust_of(signer, &p.certs, roots, None) {
        Trust::SelfSigned => say("self-signed", None),
        Trust::None => say("untrusted", Some("The certificate does not lead to a root this computer trusts.")),
        Trust::Root if !signer.for_code() => say("untrusted", Some("The certificate is not meant for signing code.")),
        Trust::Root if !signer.in_date(now) => say("untrusted", Some("The certificate has expired or is not valid yet.")),
        Trust::Root if trust_of(signer, &p.certs, roots, Some(now)) != Trust::Root => {
            say("untrusted", Some("A certificate in its chain has expired, is not valid yet, or is not meant for signing code."))
        }
        Trust::Root => say("signed", None),
    }
}
