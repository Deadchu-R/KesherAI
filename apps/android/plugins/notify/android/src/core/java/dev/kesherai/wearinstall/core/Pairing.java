package dev.kesherai.wearinstall.core;

import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;

import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * Wireless-debugging pairing ("Pair device with pairing code"), the client side, as AOSP's
 * {@code adb/pairing_connection} does it:
 * <ol>
 *   <li>a TLS 1.3 connection to the watch's pairing port (made by the caller, see {@link Channel});</li>
 *   <li>SPAKE2 with password = the six-digit code + 64 bytes exported from that TLS session ("adb-label\0"),
 *       so a man in the middle cannot reuse the code;</li>
 *   <li>each side sends its "peer info" (our adb public key) encrypted with AES-128-GCM under a key derived from the
 *       SPAKE2 result (HKDF-SHA256, info "adb pairing_auth aes-128-gcm key").</li>
 * </ol>
 * If the code is wrong the keys differ, the watch cannot decrypt our peer info and closes the connection.
 */
public final class Pairing {
    private Pairing() {}

    /** The TLS label for the exported keying material, NUL included. */
    public static final String EXPORT_LABEL = "adb-label\u0000";
    public static final int EXPORT_LENGTH = 64;
    static final byte[] CLIENT_NAME = "adb pair client\u0000".getBytes(StandardCharsets.UTF_8);
    static final byte[] SERVER_NAME = "adb pair server\u0000".getBytes(StandardCharsets.UTF_8);
    static final byte[] HKDF_INFO = "adb pairing_auth aes-128-gcm key".getBytes(StandardCharsets.UTF_8);

    static final byte HEADER_VERSION = 1;
    static final byte TYPE_SPAKE2 = 0;
    static final byte TYPE_PEER_INFO = 1;
    static final int HEADER = 6;
    /** A peer-info record: one type byte and 8191 data bytes. */
    public static final int PEER_INFO_SIZE = 8192;
    static final int MAX_PAYLOAD = 2 * PEER_INFO_SIZE;

    /** The TLS connection to the pairing port, opened by the caller (Android: {@code SSLSockets}). */
    public interface Channel {
        InputStream in() throws IOException;
        OutputStream out() throws IOException;
        /** RFC 5705 keying material from the TLS session, label {@link #EXPORT_LABEL}, no context. */
        byte[] exportKeyingMaterial(String label, int length) throws IOException;
    }

    /**
     * Pairs: after this returns, the watch trusts {@code adbPublicKey} for wireless debugging.
     *
     * @param channel the TLS connection to the pairing port
     * @param code the six-digit code shown on the watch
     * @param adbPublicKey our key in adb's text form ({@link AdbPublicKey#withName})
     * @param random randomness for SPAKE2
     * @throws WearInstallException WRONG_CODE when the watch rejected us, PAIRING_CLOSED / OTHER otherwise
     */
    public static void pair(Channel channel, String code, byte[] adbPublicKey, SecureRandom random) throws IOException {
        String digits = code == null ? "" : code.replaceAll("\\s", "");
        if (!digits.matches("[0-9]{6}")) throw new WearInstallException(Problem.WRONG_CODE, "the code is six digits");
        byte[] exported = channel.exportKeyingMaterial(EXPORT_LABEL, EXPORT_LENGTH);
        byte[] password = concat(digits.getBytes(StandardCharsets.UTF_8), exported);

        Spake2 spake = new Spake2(Spake2.Role.ALICE, CLIENT_NAME, SERVER_NAME);
        byte[] seed = new byte[64];
        random.nextBytes(seed);
        OutputStream out = channel.out();
        InputStream in = channel.in();
        writePacket(out, TYPE_SPAKE2, spake.generateMessage(password, seed));
        byte[] theirMsg = readPacket(in, TYPE_SPAKE2);
        byte[] key;
        try {
            key = hkdf16(spake.processMessage(theirMsg));
        } catch (IllegalArgumentException e) {
            throw new WearInstallException(Problem.OTHER, "bad SPAKE2 message");
        }

        Gcm gcm = new Gcm(key);
        writePacket(out, TYPE_PEER_INFO, gcm.seal(peerInfo(adbPublicKey)));
        byte[] theirInfo;
        try {
            theirInfo = readPacket(in, TYPE_PEER_INFO);
        } catch (EOFException e) {
            // adbd hangs up when it cannot decrypt our peer info: the codes did not match.
            throw new WearInstallException(Problem.WRONG_CODE, "the watch closed the pairing");
        }
        byte[] plain = gcm.open(theirInfo);
        if (plain == null) throw new WearInstallException(Problem.WRONG_CODE, "could not read the watch's answer");
        if (plain.length != PEER_INFO_SIZE) throw new WearInstallException(Problem.OTHER, "bad peer info size");
    }

    /** Our peer info: type 0 (adb RSA public key), the key text, zero padding to 8192 bytes. */
    static byte[] peerInfo(byte[] adbPublicKey) {
        if (adbPublicKey.length > PEER_INFO_SIZE - 1) throw new IllegalArgumentException("key too long");
        byte[] info = new byte[PEER_INFO_SIZE];
        info[0] = 0;
        System.arraycopy(adbPublicKey, 0, info, 1, adbPublicKey.length);
        return info;
    }

    /** Writes a pairing packet: version, type, big-endian payload size, payload. */
    static void writePacket(OutputStream out, byte type, byte[] payload) throws IOException {
        ByteBuffer h = ByteBuffer.allocate(HEADER).order(ByteOrder.BIG_ENDIAN);
        h.put(HEADER_VERSION).put(type).putInt(payload.length);
        out.write(h.array());
        out.write(payload);
        out.flush();
    }

    /** Reads a pairing packet of the expected type. */
    static byte[] readPacket(InputStream in, byte expectedType) throws IOException {
        byte[] h = new byte[HEADER];
        AdbMessage.readFully(in, h);
        ByteBuffer b = ByteBuffer.wrap(h).order(ByteOrder.BIG_ENDIAN);
        byte version = b.get(), type = b.get();
        int size = b.getInt();
        if (version != HEADER_VERSION) throw new WearInstallException(Problem.OTHER, "pairing version " + version);
        if (type != expectedType) throw new WearInstallException(Problem.OTHER, "unexpected pairing packet");
        if (size <= 0 || size > MAX_PAYLOAD) throw new WearInstallException(Problem.OTHER, "bad pairing packet size");
        byte[] p = new byte[size];
        AdbMessage.readFully(in, p);
        return p;
    }

    /** HKDF-SHA256 (RFC 5869) with no salt, adb's info string, 16 bytes out. */
    static byte[] hkdf16(byte[] ikm) throws IOException {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(new byte[32], "HmacSHA256"));
            byte[] prk = mac.doFinal(ikm);
            mac.init(new SecretKeySpec(prk, "HmacSHA256"));
            mac.update(HKDF_INFO);
            mac.update((byte) 1);
            byte[] t = mac.doFinal();
            byte[] out = new byte[16];
            System.arraycopy(t, 0, out, 0, 16);
            return out;
        } catch (GeneralSecurityException e) {
            throw new IOException(e);
        }
    }

    /** AES-128-GCM with adb's nonces: a per-direction counter, little-endian, in a 12-byte nonce. */
    static final class Gcm {
        private final SecretKeySpec key;
        private long sealCount;
        private long openCount;

        Gcm(byte[] key) {
            this.key = new SecretKeySpec(key, "AES");
        }

        byte[] seal(byte[] plain) throws IOException {
            return run(Cipher.ENCRYPT_MODE, nonce(sealCount++), plain);
        }

        /** Decrypts, or returns null when the tag does not match. */
        byte[] open(byte[] sealed) {
            try {
                return run(Cipher.DECRYPT_MODE, nonce(openCount++), sealed);
            } catch (IOException e) {
                return null;
            }
        }

        private byte[] run(int mode, byte[] nonce, byte[] data) throws IOException {
            try {
                Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                c.init(mode, key, new GCMParameterSpec(128, nonce));
                return c.doFinal(data);
            } catch (GeneralSecurityException e) {
                throw new IOException(e);
            }
        }

        private static byte[] nonce(long n) {
            return ByteBuffer.allocate(12).order(ByteOrder.LITTLE_ENDIAN).putLong(n).array();
        }
    }

    static byte[] concat(byte[] a, byte[] b) {
        byte[] out = new byte[a.length + b.length];
        System.arraycopy(a, 0, out, 0, a.length);
        System.arraycopy(b, 0, out, a.length, b.length);
        return out;
    }
}
