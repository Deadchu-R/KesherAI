package dev.kesherai.wearinstall.core;

import java.math.BigInteger;

/**
 * Just enough edwards25519 arithmetic for the SPAKE2 step of Android's wireless-debugging pairing ({@link Spake2}).
 *
 * <p>Plain {@link BigInteger} math on extended coordinates (X:Y:Z:T), with the complete addition law of the
 * twisted Edwards curve -x^2 + y^2 = 1 + d x^2 y^2, so no special cases. It runs a few scalar multiplications once
 * per pairing (milliseconds on a phone); it is not constant-time, which is acceptable for a one-off pairing over the
 * home network but is why this class is not used for anything else.
 */
public final class Ed25519 {
    private Ed25519() {}

    /** The field prime 2^255 - 19. */
    public static final BigInteger P = BigInteger.ONE.shiftLeft(255).subtract(BigInteger.valueOf(19));
    /** The order of the prime-order subgroup: 2^252 + 27742317777372353535851937790883648493. */
    public static final BigInteger L = BigInteger.ONE.shiftLeft(252).add(new BigInteger("27742317777372353535851937790883648493"));
    /** The curve constant d = -121665 / 121666. */
    static final BigInteger D = BigInteger.valueOf(-121665).mod(P).multiply(BigInteger.valueOf(121666).modInverse(P)).mod(P);
    private static final BigInteger D2 = D.add(D).mod(P);
    /** sqrt(-1) mod p, used when decoding a point. */
    private static final BigInteger SQRT_M1 = BigInteger.valueOf(2).modPow(P.subtract(BigInteger.ONE).shiftRight(2), P);

    /** A curve point in extended coordinates; immutable. */
    public static final class Point {
        final BigInteger x, y, z, t;

        Point(BigInteger x, BigInteger y, BigInteger z, BigInteger t) {
            this.x = x; this.y = y; this.z = z; this.t = t;
        }

        /** This point plus {@code o} (complete addition, works for doubling too). */
        public Point add(Point o) {
            BigInteger a = y.subtract(x).multiply(o.y.subtract(o.x)).mod(P);
            BigInteger b = y.add(x).multiply(o.y.add(o.x)).mod(P);
            BigInteger c = t.multiply(D2).multiply(o.t).mod(P);
            BigInteger d = z.add(z).multiply(o.z).mod(P);
            BigInteger e = b.subtract(a), f = d.subtract(c), g = d.add(c), h = b.add(a);
            return new Point(e.multiply(f).mod(P), g.multiply(h).mod(P), f.multiply(g).mod(P), e.multiply(h).mod(P));
        }

        /** The negated point (-x, y). */
        public Point negate() {
            return new Point(x.negate().mod(P), y, z, t.negate().mod(P));
        }

        /** This point times a non-negative integer {@code k} (the exact integer, not reduced mod l). */
        public Point multiply(BigInteger k) {
            if (k.signum() < 0) throw new IllegalArgumentException("negative scalar");
            Point r = IDENTITY;
            for (int i = k.bitLength() - 1; i >= 0; i--) {
                r = r.add(r);
                if (k.testBit(i)) r = r.add(this);
            }
            return r;
        }

        /** The 32-byte encoding: y little-endian, the top bit holds x's lowest bit. */
        public byte[] encode() {
            BigInteger zi = z.modInverse(P);
            BigInteger ax = x.multiply(zi).mod(P), ay = y.multiply(zi).mod(P);
            byte[] out = toLittleEndian(ay, 32);
            if (ax.testBit(0)) out[31] |= (byte) 0x80;
            return out;
        }
    }

    /** The neutral element (0, 1). */
    public static final Point IDENTITY = new Point(BigInteger.ZERO, BigInteger.ONE, BigInteger.ONE, BigInteger.ZERO);

    /** The standard base point B (y = 4/5, x even). */
    public static final Point BASE = decode(toLittleEndian(BigInteger.valueOf(4).multiply(BigInteger.valueOf(5).modInverse(P)).mod(P), 32));

    /**
     * Decodes a 32-byte point the way BoringSSL's {@code x25519_ge_frombytes_vartime} does.
     *
     * @param s the encoding
     * @return the point
     * @throws IllegalArgumentException when the bytes are not a point on the curve
     */
    public static Point decode(byte[] s) {
        if (s == null || s.length != 32) throw new IllegalArgumentException("a point is 32 bytes");
        byte[] c = s.clone();
        boolean sign = (c[31] & 0x80) != 0;
        c[31] &= 0x7f;
        BigInteger y = fromLittleEndian(c).mod(P);
        BigInteger yy = y.multiply(y).mod(P);
        BigInteger u = yy.subtract(BigInteger.ONE).mod(P);
        BigInteger v = D.multiply(yy).add(BigInteger.ONE).mod(P);
        // x = u v^3 (u v^7)^((p-5)/8)
        BigInteger v3 = v.pow(3).mod(P);
        BigInteger x = u.multiply(v3).mod(P)
                .multiply(u.multiply(v3).multiply(v3).multiply(v).mod(P).modPow(P.subtract(BigInteger.valueOf(5)).shiftRight(3), P)).mod(P);
        BigInteger vxx = v.multiply(x).multiply(x).mod(P);
        if (!vxx.equals(u)) {
            if (!vxx.equals(u.negate().mod(P))) throw new IllegalArgumentException("not a point on the curve");
            x = x.multiply(SQRT_M1).mod(P);
        }
        if (x.testBit(0) != sign) x = x.negate().mod(P);
        return new Point(x, y, BigInteger.ONE, x.multiply(y).mod(P));
    }

    /** Reads a little-endian unsigned integer. */
    public static BigInteger fromLittleEndian(byte[] b) {
        byte[] be = new byte[b.length];
        for (int i = 0; i < b.length; i++) be[i] = b[b.length - 1 - i];
        return new BigInteger(1, be);
    }

    /** Writes {@code v} as a little-endian unsigned integer of exactly {@code len} bytes. */
    public static byte[] toLittleEndian(BigInteger v, int len) {
        byte[] be = v.toByteArray();
        byte[] out = new byte[len];
        for (int i = 0; i < len && i < be.length; i++) out[i] = be[be.length - 1 - i];
        for (int i = len; i < be.length; i++) {
            if (be[be.length - 1 - i] != 0) throw new IllegalArgumentException("value does not fit");
        }
        return out;
    }
}
