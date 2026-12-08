package dev.kesherai.wearinstall.core;

import java.io.ByteArrayOutputStream;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyPair;
import java.security.Signature;
import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;

/**
 * A minimal self-signed X.509 v3 certificate (DER) for the phone's adb key, written by hand so no certificate
 * library is needed. The watch only reads the public key from it: adbd trusts a TLS client whose key was paired.
 */
public final class SelfSignedCert {
    private SelfSignedCert() {}

    private static final byte[] OID_SHA256_RSA = {0x2a, (byte) 0x86, 0x48, (byte) 0x86, (byte) 0xf7, 0x0d, 0x01, 0x01, 0x0b};
    private static final byte[] OID_COMMON_NAME = {0x55, 0x04, 0x03};

    /**
     * Builds and signs the certificate.
     *
     * @param keys the RSA key pair (software key; the private part signs)
     * @param commonName the subject and issuer name, e.g. "KesherAI phone" (nothing personal)
     * @param serial a positive serial number
     * @param notBefore start of validity (ms since 1970; passed in, so this class never reads a clock)
     * @param notAfter end of validity
     * @return the DER bytes
     */
    public static byte[] build(KeyPair keys, String commonName, BigInteger serial, long notBefore, long notAfter)
            throws GeneralSecurityException {
        byte[] algorithm = seq(cat(tlv(0x06, OID_SHA256_RSA), new byte[] {0x05, 0x00}));
        byte[] name = seq(set(seq(cat(tlv(0x06, OID_COMMON_NAME), tlv(0x0c, commonName.getBytes(StandardCharsets.UTF_8))))));
        byte[] tbs = seq(cat(
                tlv(0xa0, tlv(0x02, new byte[] {2})), // version 3
                tlv(0x02, serial.toByteArray()),
                algorithm,
                name,
                seq(cat(time(notBefore), time(notAfter))),
                name,
                keys.getPublic().getEncoded())); // SubjectPublicKeyInfo, already DER
        Signature s = Signature.getInstance("SHA256withRSA");
        s.initSign(keys.getPrivate());
        s.update(tbs);
        byte[] sig = s.sign();
        byte[] bits = new byte[sig.length + 1];
        System.arraycopy(sig, 0, bits, 1, sig.length);
        return seq(cat(tbs, algorithm, tlv(0x03, bits)));
    }

    /** UTCTime before 2050, GeneralizedTime from 2050, as RFC 5280 requires. */
    private static byte[] time(long ms) {
        Calendar c = Calendar.getInstance(TimeZone.getTimeZone("UTC"), Locale.ROOT);
        c.setTimeInMillis(ms);
        boolean utc = c.get(Calendar.YEAR) < 2050;
        SimpleDateFormat f = new SimpleDateFormat(utc ? "yyMMddHHmmss'Z'" : "yyyyMMddHHmmss'Z'", Locale.ROOT);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        return tlv(utc ? 0x17 : 0x18, f.format(new Date(ms)).getBytes(StandardCharsets.US_ASCII));
    }

    private static byte[] seq(byte[] content) { return tlv(0x30, content); }

    private static byte[] set(byte[] content) { return tlv(0x31, content); }

    /** One DER tag-length-value. */
    static byte[] tlv(int tag, byte[] content) {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        o.write(tag);
        int len = content.length;
        if (len < 0x80) {
            o.write(len);
        } else {
            int bytes = len > 0xffff ? 3 : len > 0xff ? 2 : 1;
            o.write(0x80 | bytes);
            for (int i = bytes - 1; i >= 0; i--) o.write((len >> (8 * i)) & 0xff);
        }
        o.write(content, 0, content.length);
        return o.toByteArray();
    }

    private static byte[] cat(byte[]... parts) {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        for (byte[] p : parts) o.write(p, 0, p.length);
        return o.toByteArray();
    }
}
