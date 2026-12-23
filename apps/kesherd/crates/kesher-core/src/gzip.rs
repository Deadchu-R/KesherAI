//! Reading and writing a gzip file (RFC 1952 over DEFLATE, RFC 1951) with std only: the app keeps a big chat gzipped
//! (`encodeJson` in packages/core/src/library.ts). One member, its length checked (not its CRC-32); anything odd is
//! `None`, and the caller leaves the file to the TypeScript. Writing ([`gzip`]) is simpler than zlib: one fixed-code block.

use std::sync::OnceLock;

/// Codes up to this many bits are looked up in one step.
const FAST: usize = 10;
/// The longest code DEFLATE has.
const MAX_BITS: usize = 15;

struct Bits<'a> {
    data: &'a [u8],
    at: usize,
    held: u64,
    count: u32,
}

impl Bits<'_> {
    fn fill(&mut self) {
        while self.count <= 56 {
            let Some(&byte) = self.data.get(self.at) else { return };
            self.held |= u64::from(byte) << self.count;
            self.count += 8;
            self.at += 1;
        }
    }

    fn drop_bits(&mut self, n: u32) -> Option<()> {
        self.count = self.count.checked_sub(n)?;
        self.held >>= n;
        Some(())
    }

    fn take(&mut self, n: u32) -> Option<usize> {
        if self.count < n {
            self.fill();
        }
        let value = (self.held & ((1 << n) - 1)) as usize;
        self.drop_bits(n)?;
        Some(value)
    }
}

/// A canonical Huffman code: a table for the short codes, and the counts per length for the long ones.
struct Huffman {
    fast: [u16; 1 << FAST],
    count: [u16; MAX_BITS + 1],
    symbols: Vec<u16>,
}

impl Huffman {
    fn new(lengths: &[u8]) -> Option<Huffman> {
        let mut count = [0u16; MAX_BITS + 1];
        for &l in lengths {
            count[usize::from(l)] += 1;
        }
        count[0] = 0;
        let mut left = 1i32;
        for &n in &count[1..] {
            left = left * 2 - i32::from(n);
            if left < 0 {
                return None;
            }
        }
        let mut offset = [0u16; MAX_BITS + 2];
        let mut next = [0u32; MAX_BITS + 1];
        for l in 1..=MAX_BITS {
            offset[l + 1] = offset[l] + count[l];
            next[l] = (next[l - 1] + u32::from(count[l - 1])) << 1;
        }
        let mut symbols = vec![0u16; usize::from(offset[MAX_BITS + 1])];
        let mut fast = [0u16; 1 << FAST];
        for (symbol, &l) in lengths.iter().enumerate() {
            let l = usize::from(l);
            if l == 0 {
                continue;
            }
            symbols[usize::from(offset[l])] = symbol as u16;
            offset[l] += 1;
            let code = next[l];
            next[l] += 1;
            if l <= FAST {
                // The bits come lowest first, the code highest first.
                let mut at = (code.reverse_bits() >> (32 - l)) as usize;
                while at < fast.len() {
                    fast[at] = ((symbol as u16) << 4) | l as u16;
                    at += 1 << l;
                }
            }
        }
        Some(Huffman { fast, count, symbols })
    }

    fn decode(&self, bits: &mut Bits) -> Option<usize> {
        if bits.count < MAX_BITS as u32 {
            bits.fill();
        }
        let entry = self.fast[(bits.held as usize) & ((1 << FAST) - 1)];
        if entry != 0 {
            bits.drop_bits(u32::from(entry & 15))?;
            return Some(usize::from(entry >> 4));
        }
        let (mut code, mut first, mut index) = (0usize, 0usize, 0usize);
        for l in 1..=MAX_BITS {
            code |= bits.take(1)?;
            let n = usize::from(self.count[l]);
            if code < first + n {
                return self.symbols.get(index + code - first).map(|&s| usize::from(s));
            }
            index += n;
            first = (first + n) << 1;
            code <<= 1;
        }
        None
    }
}

const LENGTH_BASE: [u16; 29] = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA: [u8; 29] = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE: [u16; 30] = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA: [u8; 30] = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
/// The order the code-length code's lengths are written in.
const ORDER: [usize; 19] = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/// The codes of a fixed block, built once: a stream can be nothing but millions of empty ones, ten bits each.
fn fixed_codes() -> Option<&'static (Huffman, Huffman)> {
    static CODES: OnceLock<Option<(Huffman, Huffman)>> = OnceLock::new();
    CODES
        .get_or_init(|| {
            let mut lengths = [8u8; 288];
            lengths[144..256].fill(9);
            lengths[256..280].fill(7);
            Some((Huffman::new(&lengths)?, Huffman::new(&[5u8; 30])?))
        })
        .as_ref()
}

fn dynamic_codes(bits: &mut Bits) -> Option<(Huffman, Huffman)> {
    let literals = bits.take(5)? + 257;
    let distances = bits.take(5)? + 1;
    let coded = bits.take(4)? + 4;
    let mut meta = [0u8; 19];
    for &i in ORDER.iter().take(coded) {
        meta[i] = bits.take(3)? as u8;
    }
    let meta = Huffman::new(&meta)?;
    let mut lengths = Vec::with_capacity(literals + distances);
    while lengths.len() < literals + distances {
        let (length, times) = match meta.decode(bits)? {
            s @ 0..=15 => (s as u8, 1),
            16 => (*lengths.last()?, 3 + bits.take(2)?),
            17 => (0, 3 + bits.take(3)?),
            _ => (0, 11 + bits.take(7)?),
        };
        lengths.extend(std::iter::repeat_n(length, times));
    }
    if lengths.len() != literals + distances {
        return None;
    }
    Some((Huffman::new(&lengths[..literals])?, Huffman::new(&lengths[literals..])?))
}

/// The bytes of a DEFLATE stream and where it ended, at most `max` bytes.
pub(crate) fn inflate(data: &[u8], max: usize) -> Option<(Vec<u8>, usize)> {
    let mut bits = Bits { data, at: 0, held: 0, count: 0 };
    let mut out = Vec::with_capacity(data.len().saturating_mul(3).min(max));
    loop {
        let last = bits.take(1)? == 1;
        let kind = bits.take(2)?;
        if kind == 0 {
            bits.drop_bits(bits.count % 8)?;
            let length = bits.take(16)?;
            if length ^ 0xffff != bits.take(16)? || out.len() + length > max {
                return None;
            }
            for _ in 0..length {
                out.push(bits.take(8)? as u8);
            }
        } else {
            let own;
            let (literals, distances) = match kind {
                1 => fixed_codes()?,
                2 => {
                    own = dynamic_codes(&mut bits)?;
                    &own
                }
                _ => return None,
            };
            loop {
                let symbol = literals.decode(&mut bits)?;
                if symbol < 256 {
                    out.push(symbol as u8);
                } else if symbol == 256 {
                    break;
                } else {
                    let i = symbol - 257;
                    let length = usize::from(*LENGTH_BASE.get(i)?) + bits.take(u32::from(LENGTH_EXTRA[i]))?;
                    let d = distances.decode(&mut bits)?;
                    let back = usize::from(*DIST_BASE.get(d)?) + bits.take(u32::from(DIST_EXTRA[d]))?;
                    let from = out.len().checked_sub(back)?;
                    if back >= length {
                        out.extend_from_within(from..from + length);
                    } else {
                        for k in from..from + length {
                            out.push(out[k]);
                        }
                    }
                }
                if out.len() > max {
                    return None;
                }
            }
        }
        if last {
            return Some((out, bits.at - (bits.count / 8) as usize));
        }
    }
}

/// The content of a gzip file, at most `max` bytes; `None` when it is not one whole, well-formed member.
pub fn gunzip(data: &[u8], max: usize) -> Option<Vec<u8>> {
    let head = data.get(..10)?;
    // The top three flag bits are reserved: Node's zlib refuses them.
    if head[..3] != [0x1f, 0x8b, 8] || head[3] & 0xe0 != 0 {
        return None;
    }
    let flags = head[3];
    let mut at = 10;
    if flags & 4 != 0 {
        at += 2 + usize::from(u16::from_le_bytes([*data.get(at)?, *data.get(at + 1)?]));
    }
    for name in [8, 16] {
        if flags & name != 0 {
            at += data.get(at..)?.iter().position(|&b| b == 0)? + 1;
        }
    }
    at += if flags & 2 != 0 { 2 } else { 0 };
    let body = data.get(at..)?;
    let (out, used) = inflate(body, max)?;
    let trailer = body.get(used..)?;
    (trailer.len() == 8 && trailer[4..] == (out.len() as u32).to_le_bytes()).then_some(out)
}

/// The bits of a deflate stream, lowest first.
struct Out {
    bytes: Vec<u8>,
    held: u32,
    count: u32,
}

impl Out {
    fn bits(&mut self, value: u32, count: u32) {
        self.held |= value << self.count;
        self.count += count;
        while self.count >= 8 {
            self.bytes.push(self.held as u8);
            self.held >>= 8;
            self.count -= 8;
        }
    }

    /// A Huffman code goes highest bit first.
    fn code(&mut self, code: u32, count: u32) {
        self.bits(code.reverse_bits() >> (32 - count), count);
    }

    /// A literal or length symbol in the fixed code (RFC 1951, 3.2.6).
    fn symbol(&mut self, symbol: u32) {
        match symbol {
            0..=143 => self.code(0x30 + symbol, 8),
            144..=255 => self.code(0x190 + symbol - 144, 9),
            256..=279 => self.code(symbol - 256, 7),
            _ => self.code(0xc0 + symbol - 280, 8),
        }
    }
}

/// The base values and extra bits of the length and distance codes.
fn step(code: u32, group: u32, first: u32, base: u32) -> (u32, u32) {
    let extra = if code < 2 * group { 0 } else { code / group - 1 };
    let from = if code < 2 * group { code } else { (group + code % group) << extra };
    (first + from * base, extra)
}

fn crc32(data: &[u8]) -> u32 {
    let table: [u32; 256] = std::array::from_fn(|n| (0..8).fold(n as u32, |c, _| if c & 1 == 1 { 0xedb8_8320 ^ (c >> 1) } else { c >> 1 }));
    !data.iter().fold(!0u32, |c, &b| table[usize::from((c as u8) ^ b)] ^ (c >> 8))
}

/// One gzip member holding `data`: a single block in the fixed code, with back references found through a short hash
/// chain. Any gzip reader takes it; it is larger than zlib's level 6, which the app writes, and not the same bytes.
pub fn gzip(data: &[u8]) -> Vec<u8> {
    const WINDOW: usize = 32 * 1024;
    const HASHES: usize = 1 << 15;
    const TRIES: usize = 64;
    let hash = |at: usize| (usize::from(data[at]) << 10 ^ usize::from(data[at + 1]) << 5 ^ usize::from(data[at + 2])) % HASHES;
    let mut out = Out { bytes: vec![0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3], held: 0, count: 0 };
    out.bits(1, 1); // the last block
    out.bits(1, 2); // the fixed code
    let (mut head, mut prev) = (vec![usize::MAX; HASHES], vec![usize::MAX; WINDOW]);
    let mut at = 0;
    while at < data.len() {
        let (mut best, mut back) = (0, 0);
        if at + 3 <= data.len() {
            let longest = 258.min(data.len() - at);
            let mut from = head[hash(at)];
            for _ in 0..TRIES {
                if from == usize::MAX || at - from > WINDOW {
                    break;
                }
                let length = (0..longest).take_while(|&i| data[from + i] == data[at + i]).count();
                if length > best {
                    (best, back) = (length, at - from);
                }
                let next = prev[from % WINDOW];
                if next >= from {
                    break;
                }
                from = next;
            }
        }
        let used = if best >= 3 {
            let code = (0..29).rev().find(|&c| c == 28 && best == 258 || c < 28 && step(c, 4, 3, 1).0 <= best as u32).unwrap_or(0);
            let (base, extra) = if code == 28 { (258, 0) } else { step(code, 4, 3, 1) };
            out.symbol(257 + code);
            out.bits(best as u32 - base, extra);
            let code = (0..30).rev().find(|&c| step(c, 2, 1, 1).0 <= back as u32).unwrap_or(0);
            let (base, extra) = step(code, 2, 1, 1);
            out.code(code, 5);
            out.bits(back as u32 - base, extra);
            best
        } else {
            out.symbol(u32::from(data[at]));
            1
        };
        for i in at..at + used {
            if i + 3 <= data.len() {
                let h = hash(i);
                prev[i % WINDOW] = head[h];
                head[h] = i;
            }
        }
        at += used;
    }
    out.symbol(256);
    out.bits(0, 7); // the rest of the last byte
    out.bytes.extend(crc32(data).to_le_bytes());
    out.bytes.extend((data.len() as u32).to_le_bytes());
    out.bytes
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `gzip.compress(b"hello hello hello\n", mtime=0)`: a fixed-code block with a back reference.
    const HELLO: [u8; 29] = [31, 139, 8, 0, 0, 0, 0, 0, 2, 255, 203, 72, 205, 201, 201, 87, 200, 64, 144, 92, 0, 59, 124, 138, 223, 18, 0, 0, 0];
    /// Node's `gzipSync` (level 6, as the app writes) of `TEXT`: a block with its own codes.
    const DYNAMIC: [u8; 101] = [31, 139, 8, 0, 0, 0, 0, 0, 0, 3, 29, 140, 177, 9, 0, 65, 12, 195, 86, 201, 106, 42, 84, 92, 147, 131, 196, 251, 243, 220, 187, 50, 150, 48, 241, 144, 182, 27, 54, 164, 42, 172, 178, 195, 159, 13, 139, 120, 96, 55, 204, 107, 166, 168, 184, 85, 55, 211, 19, 187, 235, 153, 182, 196, 103, 131, 84, 49, 96, 134, 34, 241, 146, 129, 219, 135, 108, 208, 247, 90, 61, 193, 189, 35, 62, 136, 123, 164, 249, 7, 13, 115, 62, 160, 244, 57, 144, 160, 0, 0, 0];
    const TEXT: &str = "ateiatnennaastat  taseeasraaaaaastasaeaeiaasstaraeiaet a tes  otrnrtenn aasteneateaeaeaaea  araaetra atteoatraaoniatstaeesaea nrtaesoreaeraaoaesieanaoreaeeetari";

    #[test]
    fn reads_a_member_and_refuses_what_is_not_one() {
        assert_eq!(gunzip(&HELLO, 100).as_deref(), Some(&b"hello hello hello\n"[..]));
        assert_eq!(gunzip(&DYNAMIC, 1000).as_deref(), Some(TEXT.as_bytes()));
        assert_eq!(gunzip(&HELLO, 10), None, "past the cap");
        assert_eq!(gunzip(&HELLO[..20], 100), None, "cut off");
        assert_eq!(gunzip(&[&HELLO[..], &[0]].concat(), 100), None, "bytes after the member");
        // A release build aborts on a panic, so damaged input must only ever be refused or read wrong.
        for i in 0..DYNAMIC.len() {
            for bit in 0..8 {
                let mut damaged = DYNAMIC;
                damaged[i] ^= 1 << bit;
                let _ = gunzip(&damaged, 1000);
                let _ = gunzip(&damaged[..i], 1000);
            }
        }
        assert_eq!(gunzip(b"{\"id\":1}  ", 100), None);
        let mut reserved = HELLO;
        reserved[3] = 0x20;
        assert_eq!(gunzip(&reserved, 100), None);
    }

    #[test]
    fn what_it_writes_it_reads() {
        assert_eq!(crc32(b"123456789"), 0xcbf4_3926);
        let mut noise = 1u32;
        let mut data: Vec<u8> = (0..100_000).map(|_| { noise = noise.wrapping_mul(1_103_515_245).wrapping_add(12_345); (noise >> 24) as u8 }).collect();
        data.extend(b"abc".repeat(30_000));
        data.extend(data[..40_000].to_vec());
        for end in [0, 1, 2, 3, 4, 258, 259, 260, 600, data.len()] {
            let packed = gzip(&data[..end]);
            assert_eq!(gunzip(&packed, data.len()).as_deref(), Some(&data[..end]), "{end}");
        }
        assert!(gzip(&b"a".repeat(100_000)).len() < 1000);
    }

    #[test]
    fn many_empty_blocks() {
        let mut data = HELLO[..10].to_vec();
        for _ in 0..250_000 {
            data.extend([0x02, 0x08, 0x20, 0x80, 0x00]); // four empty fixed blocks
        }
        data.extend([0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0]); // the last one and the trailer
        assert_eq!(gunzip(&data, 0).as_deref(), Some(&[][..]));
    }
}
