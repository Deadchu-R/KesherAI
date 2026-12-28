//! SHA-256, for the core and the tools alike (no dependency).

/// SHA-256 (FIPS 180-4), fed in parts.
pub(crate) struct Sha256 {
    k: [u32; 64],
    h: [u32; 8],
    /// The bytes that do not fill a block yet.
    rest: Vec<u8>,
    len: u64,
}

impl Sha256 {
    pub(crate) fn new() -> Self {
        let primes: Vec<u64> = (2..312u64).filter(|n| (2..*n).all(|d| n % d != 0)).collect();
        // The first 32 bits of the fractional parts of the square and cube roots of the primes.
        let fraction = |x: f64| ((x - x.floor()) * 4_294_967_296.0) as u32;
        let (mut k, mut h) = ([0; 64], [0; 8]);
        for (k, p) in k.iter_mut().zip(&primes) {
            *k = fraction((*p as f64).cbrt());
        }
        for (h, p) in h.iter_mut().zip(&primes) {
            *h = fraction((*p as f64).sqrt());
        }
        Sha256 { k, h, rest: Vec::with_capacity(64), len: 0 }
    }

    pub(crate) fn update(&mut self, mut data: &[u8]) {
        self.len += data.len() as u64;
        if !self.rest.is_empty() {
            let take = data.len().min(64 - self.rest.len());
            self.rest.extend_from_slice(&data[..take]);
            data = &data[take..];
            if self.rest.len() < 64 {
                return;
            }
            let block = std::mem::take(&mut self.rest);
            self.block(&block);
        }
        let (blocks, rest) = data.as_chunks::<64>();
        for block in blocks {
            self.block(block);
        }
        self.rest.extend_from_slice(rest);
    }

    #[allow(clippy::needless_range_loop)] // the schedule reads its earlier words
    fn block(&mut self, block: &[u8]) {
        let mut w = [0u32; 64];
        for i in 0..64 {
            w[i] = if i < 16 {
                u32::from_be_bytes([block[4 * i], block[4 * i + 1], block[4 * i + 2], block[4 * i + 3]])
            } else {
                let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
                let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
                w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1)
            };
        }
        let mut v = self.h;
        for i in 0..64 {
            let [a, b, c, d, e, f, g, last] = v;
            let t1 = last.wrapping_add(e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25)).wrapping_add((e & f) ^ (!e & g)).wrapping_add(self.k[i]).wrapping_add(w[i]);
            let t2 = (a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22)).wrapping_add((a & b) ^ (a & c) ^ (b & c));
            v = [t1.wrapping_add(t2), a, b, c, d.wrapping_add(t1), e, f, g];
        }
        for (h, v) in self.h.iter_mut().zip(v) {
            *h = h.wrapping_add(v);
        }
    }

    /// The hash as 64 hex characters.
    pub(crate) fn hex(mut self) -> String {
        let bits = (self.len * 8).to_be_bytes();
        let mut end = vec![0x80];
        while (self.rest.len() + end.len()) % 64 != 56 {
            end.push(0);
        }
        end.extend_from_slice(&bits);
        self.update(&end);
        self.h.iter().map(|x| format!("{x:08x}")).collect()
    }
}

/// SHA-256 as 64 hex characters.
pub fn sha256(data: &[u8]) -> String {
    let mut hash = Sha256::new();
    hash.update(data);
    hash.hex()
}

#[cfg(test)]
#[path = "hash_tests.rs"]
mod tests;
