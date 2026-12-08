package dev.kesherai.wearinstall.core;

import java.math.BigInteger;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;

/**
 * SPAKE2 over edwards25519, byte-for-byte the variant in BoringSSL's {@code spake25519.cc}, which Android's adbd uses
 * for "Pair device with pairing code" (wireless debugging, Android 11 / Wear OS 3 and newer).
 *
 * <p>Both sides mix the six-digit code (plus TLS keying material, see {@link PairingCrypto}) into a password; only a
 * peer that knows the same password ends with the same 64-byte key. The phone is always Alice (the "client").
 * One object runs one exchange: {@link #generateMessage} once, then {@link #processMessage} once.
 */
public final class Spake2 {
    /** Which side of the exchange this is. */
    public enum Role { ALICE, BOB }

    /** BoringSSL's M point (Alice's mask), from hashing "edwards25519 point generation seed (M)". */
    static final Ed25519.Point M = Ed25519.decode(Hex.decode("5ada7e4bf6ddd9adb6626d32131c6b5c51a1e347a3478f53cfcf441b88eed12e"));
    /** BoringSSL's N point (Bob's mask). */
    static final Ed25519.Point N = Ed25519.decode(Hex.decode("10e3df0ae37d8e7a99b5fe74b44672103dbddcbd06af680d71329a11693bc778"));

    private final Role role;
    private final byte[] myName;
    private final byte[] theirName;
    private BigInteger privateKey;
    private BigInteger passwordScalar;
    private byte[] passwordHash;
    private byte[] myMsg;
    private boolean done;

    /**
     * @param role this side
     * @param myName this side's name (adb: "adb pair client\0" for the phone)
     * @param theirName the other side's name
     */
    public Spake2(Role role, byte[] myName, byte[] theirName) {
        this.role = role;
        this.myName = myName.clone();
        this.theirName = theirName.clone();
    }

    /**
     * Makes this side's 32-byte message.
     *
     * @param password the shared password bytes
     * @param random64 64 fresh random bytes (from SecureRandom; tests pass fixed bytes)
     * @return the message to send
     */
    public byte[] generateMessage(byte[] password, byte[] random64) {
        if (myMsg != null) throw new IllegalStateException("message already generated");
        if (random64 == null || random64.length != 64) throw new IllegalArgumentException("need 64 random bytes");
        // private = (random mod l) * 8: a multiple of the cofactor, so small-order parts of the peer's point vanish.
        privateKey = Ed25519.fromLittleEndian(random64).mod(Ed25519.L).shiftLeft(3);
        Ed25519.Point p = Ed25519.BASE.multiply(privateKey);

        passwordHash = sha512(password);
        BigInteger w = Ed25519.fromLittleEndian(passwordHash).mod(Ed25519.L);
        // BoringSSL's "password scalar hack": add l, 2l, 4l as needed so that the scalar is a multiple of eight.
        // M and N are not in the prime-order subgroup, so this changes the mask and must be copied exactly.
        BigInteger order = Ed25519.L;
        for (int bit = 0; bit < 3; bit++) {
            if (w.testBit(bit)) w = w.add(order);
            order = order.shiftLeft(1);
        }
        passwordScalar = w;

        Ed25519.Point mask = (role == Role.ALICE ? M : N).multiply(passwordScalar);
        myMsg = p.add(mask).encode();
        return myMsg.clone();
    }

    /**
     * Reads the peer's message and returns the shared 64-byte key.
     *
     * @param theirMsg the peer's 32-byte message
     * @return the key (equal on both sides only when the passwords matched)
     * @throws IllegalArgumentException when the message is not a valid point
     */
    public byte[] processMessage(byte[] theirMsg) {
        if (myMsg == null || done) throw new IllegalStateException("generate the message first, and only once");
        if (theirMsg == null || theirMsg.length != 32) throw new IllegalArgumentException("a SPAKE2 message is 32 bytes");
        done = true;
        Ed25519.Point qStar = Ed25519.decode(theirMsg);
        Ed25519.Point peersMask = (role == Role.ALICE ? N : M).multiply(passwordScalar);
        Ed25519.Point q = qStar.add(peersMask.negate());
        byte[] dh = q.multiply(privateKey).encode();

        MessageDigest sha = sha512();
        if (role == Role.ALICE) {
            withLength(sha, myName); withLength(sha, theirName); withLength(sha, myMsg); withLength(sha, theirMsg);
        } else {
            withLength(sha, theirName); withLength(sha, myName); withLength(sha, theirMsg); withLength(sha, myMsg);
        }
        withLength(sha, dh);
        withLength(sha, passwordHash);
        byte[] key = sha.digest();
        privateKey = null;
        Arrays.fill(passwordHash, (byte) 0);
        return key;
    }

    /** Hashes {@code data} preceded by its length as 8 little-endian bytes (BoringSSL's transcript format). */
    private static void withLength(MessageDigest sha, byte[] data) {
        long len = data.length;
        byte[] le = new byte[8];
        for (int i = 0; i < 8; i++) { le[i] = (byte) (len & 0xff); len >>>= 8; }
        sha.update(le);
        sha.update(data);
    }

    private static MessageDigest sha512() {
        try {
            return MessageDigest.getInstance("SHA-512");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static byte[] sha512(byte[] data) {
        return sha512().digest(data);
    }
}
