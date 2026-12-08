package dev.kesherai.wearinstall;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import dev.kesherai.wearinstall.core.AdbClient;
import dev.kesherai.wearinstall.core.AdbPublicKey;
import dev.kesherai.wearinstall.core.SelfSignedCert;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.math.BigInteger;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.security.interfaces.RSAPublicKey;
import java.security.spec.PKCS8EncodedKeySpec;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * The phone's own adb key for installing on the watch: a 2048-bit RSA key and a self-signed certificate, made once.
 *
 * <p>The private key is kept in the app's private preferences, encrypted with an AES key that never leaves the
 * Android Keystore. (A software RSA key, not a Keystore one, because TLS 1.3 client authentication with Keystore RSA
 * keys depends on the phone maker's Keystore; the encrypted software key behaves the same on every phone, as adb's
 * own key on a computer does.) It is used only to talk to the watch on the home network.
 */
final class WearAdbKey implements AdbClient.Signer {
    private static final String PREFS = "kesher_wear_install";
    private static final String WRAP_ALIAS = "kesher_wear_adb_wrap";
    /** The label the watch shows for this phone in its list of paired devices; nothing personal. */
    static final String LABEL = "KesherAI phone";

    final PrivateKey privateKey;
    final X509Certificate certificate;
    private final byte[] publicKeyText;

    private WearAdbKey(PrivateKey privateKey, X509Certificate certificate) {
        this.privateKey = privateKey;
        this.certificate = certificate;
        RSAPublicKey pub = (RSAPublicKey) certificate.getPublicKey();
        this.publicKeyText = AdbPublicKey.withName(pub.getModulus(), pub.getPublicExponent(), LABEL);
    }

    /** Loads the key, making it the first time. Runs off the main thread (key generation takes a moment). */
    static synchronized WearAdbKey load(Context context) throws GeneralSecurityException, IOException {
        SharedPreferences p = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String sealed = p.getString("key", null), iv = p.getString("iv", null), cert = p.getString("cert", null);
        if (sealed != null && iv != null && cert != null) {
            try {
                Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                c.init(Cipher.DECRYPT_MODE, wrapKey(), new GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)));
                byte[] pkcs8 = c.doFinal(Base64.decode(sealed, Base64.NO_WRAP));
                PrivateKey key = KeyFactory.getInstance("RSA").generatePrivate(new PKCS8EncodedKeySpec(pkcs8));
                X509Certificate x = (X509Certificate) CertificateFactory.getInstance("X.509")
                        .generateCertificate(new ByteArrayInputStream(Base64.decode(cert, Base64.NO_WRAP)));
                return new WearAdbKey(key, x);
            } catch (GeneralSecurityException | IllegalArgumentException e) {
                // The wrapping key is gone (restore to a new phone, cleared Keystore): make a new key, pair again.
            }
        }
        KeyPairGenerator g = KeyPairGenerator.getInstance("RSA");
        g.initialize(2048, new SecureRandom());
        KeyPair keys = g.generateKeyPair();
        long now = System.currentTimeMillis();
        long day = 24L * 60 * 60 * 1000;
        byte[] der = SelfSignedCert.build(keys, LABEL, new BigInteger(62, new SecureRandom()).add(BigInteger.ONE), now - day, now + 20 * 365 * day);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, wrapKey());
        byte[] sealedKey = c.doFinal(keys.getPrivate().getEncoded());
        p.edit()
                .putString("key", Base64.encodeToString(sealedKey, Base64.NO_WRAP))
                .putString("iv", Base64.encodeToString(c.getIV(), Base64.NO_WRAP))
                .putString("cert", Base64.encodeToString(der, Base64.NO_WRAP))
                .apply();
        X509Certificate x = (X509Certificate) CertificateFactory.getInstance("X.509").generateCertificate(new ByteArrayInputStream(der));
        return new WearAdbKey(keys.getPrivate(), x);
    }

    /** The Keystore AES key that seals the private key at rest. */
    private static SecretKey wrapKey() throws GeneralSecurityException, IOException {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(WRAP_ALIAS)) return (SecretKey) ks.getKey(WRAP_ALIAS, null);
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        kg.init(new KeyGenParameterSpec.Builder(WRAP_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return kg.generateKey();
    }

    @Override
    public byte[] sign(byte[] token) throws IOException {
        try {
            Signature s = Signature.getInstance("NONEwithRSA");
            s.initSign(privateKey);
            s.update(AdbPublicKey.signatureInput(token));
            return s.sign();
        } catch (GeneralSecurityException e) {
            throw new IOException(e);
        }
    }

    @Override
    public byte[] publicKey() {
        return publicKeyText.clone();
    }
}
