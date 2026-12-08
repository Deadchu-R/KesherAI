package dev.kesherai.wearinstall.core;

import java.math.BigInteger;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.Base64;

/**
 * The phone's RSA public key in adb's own format (AOSP {@code android_pubkey.cpp}): a 524-byte little-endian
 * structure, base64-encoded, then " name" and a NUL. The watch stores it in its list of trusted computers.
 */
public final class AdbPublicKey {
    private AdbPublicKey() {}

    /** 2048-bit keys only, like adb. */
    public static final int MODULUS_BYTES = 256;
    public static final int ENCODED_BYTES = 3 * 4 + 2 * MODULUS_BYTES;

    /**
     * Encodes the key.
     *
     * @param modulus the RSA modulus (2048 bits)
     * @param exponent the public exponent (65537)
     * @return the 524-byte structure
     */
    public static byte[] encode(BigInteger modulus, BigInteger exponent) {
        if (modulus.bitLength() != 2048) throw new IllegalArgumentException("adb keys are 2048-bit RSA");
        BigInteger r32 = BigInteger.ONE.shiftLeft(32);
        BigInteger n0inv = r32.subtract(modulus.mod(r32).modInverse(r32));
        BigInteger rr = BigInteger.ONE.shiftLeft(2048).modPow(BigInteger.valueOf(2), modulus);
        ByteBuffer b = ByteBuffer.allocate(ENCODED_BYTES).order(ByteOrder.LITTLE_ENDIAN);
        b.putInt(MODULUS_BYTES / 4);
        b.putInt(n0inv.intValue());
        b.put(Ed25519.toLittleEndian(modulus, MODULUS_BYTES));
        b.put(Ed25519.toLittleEndian(rr, MODULUS_BYTES));
        b.putInt(exponent.intValue());
        return b.array();
    }

    /**
     * The text form adb sends and stores: base64 of {@link #encode}, a space, a label, and a NUL.
     *
     * @param label a short device label (no personal data: "KesherAI phone")
     */
    public static byte[] withName(BigInteger modulus, BigInteger exponent, String label) {
        String text = Base64.getEncoder().encodeToString(encode(modulus, exponent)) + " " + label.replaceAll("[^A-Za-z0-9 _.-]", "") + "\0";
        return text.getBytes(StandardCharsets.UTF_8);
    }

    /** adb's signature input: the SHA-1 DigestInfo prefix followed by the 20-byte token (signed with NONEwithRSA). */
    public static byte[] signatureInput(byte[] token) {
        byte[] prefix = {0x30, 0x21, 0x30, 0x09, 0x06, 0x05, 0x2b, 0x0e, 0x03, 0x02, 0x1a, 0x05, 0x00, 0x04, 0x14};
        byte[] out = new byte[prefix.length + token.length];
        System.arraycopy(prefix, 0, out, 0, prefix.length);
        System.arraycopy(token, 0, out, prefix.length, token.length);
        return out;
    }
}
