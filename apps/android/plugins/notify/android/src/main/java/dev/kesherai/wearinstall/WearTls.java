package dev.kesherai.wearinstall;

import android.annotation.SuppressLint;

import java.io.IOException;
import java.lang.reflect.Method;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.security.GeneralSecurityException;
import java.security.Principal;
import java.security.PrivateKey;
import java.security.SecureRandom;
import java.security.cert.X509Certificate;

import javax.net.ssl.KeyManager;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509ExtendedKeyManager;
import javax.net.ssl.X509TrustManager;

/**
 * TLS 1.3 to the watch's adbd, as adb itself does it: we present our certificate (the watch checks that its key was
 * paired), and we do not check the watch's self-signed certificate. During pairing, the TLS session is bound to the
 * code by SPAKE2 over exported keying material, so a stranger in between cannot pass; after pairing, the watch is the
 * one that must trust us. Only addresses on the local network are used (the screen checks this before connecting).
 */
final class WearTls {
    private WearTls() {}

    static final int CONNECT_TIMEOUT_MS = 8000;

    /** A TLS 1.3 context that offers our key. */
    static SSLContext context(WearAdbKey key) throws GeneralSecurityException {
        SSLContext c = SSLContext.getInstance("TLSv1.3");
        c.init(new KeyManager[] {keyManager(key.privateKey, key.certificate)}, new TrustManager[] {ACCEPT_WATCH}, new SecureRandom());
        return c;
    }

    /** Opens a plain TCP socket to the watch. */
    static Socket tcp(String host, int port, int readTimeoutMs) throws IOException {
        Socket s = new Socket();
        s.connect(new InetSocketAddress(host, port), CONNECT_TIMEOUT_MS);
        s.setTcpNoDelay(true);
        s.setSoTimeout(readTimeoutMs);
        return s;
    }

    /** Starts TLS (client side) over an open socket. */
    static SSLSocket upgrade(SSLContext c, Socket plain, String host, int port) throws IOException {
        SSLSocket s = (SSLSocket) c.getSocketFactory().createSocket(plain, host, port, true);
        s.setUseClientMode(true);
        s.setEnabledProtocols(new String[] {"TLSv1.3"});
        s.startHandshake();
        return s;
    }

    /**
     * RFC 5705 keying material from the TLS session (Android 10+): the public {@code android.net.ssl.SSLSockets}
     * first, the platform Conscrypt class as a fallback. Called by reflection so the build does not depend on either.
     */
    @SuppressLint("PrivateApi")
    static byte[] export(SSLSocket s, String label, int length) throws IOException {
        for (String cls : new String[] {"android.net.ssl.SSLSockets", "com.android.org.conscrypt.Conscrypt"}) {
            try {
                Method m = Class.forName(cls).getMethod("exportKeyingMaterial", SSLSocket.class, String.class, byte[].class, int.class);
                byte[] out = (byte[]) m.invoke(null, s, label, null, length);
                if (out != null && out.length == length) return out;
            } catch (ReflectiveOperationException | RuntimeException e) {
                // try the next one
            }
        }
        throw new IOException("TLS keying material export is not available on this phone");
    }

    private static KeyManager keyManager(PrivateKey key, X509Certificate cert) {
        return new X509ExtendedKeyManager() {
            @Override public String[] getClientAliases(String keyType, Principal[] issuers) { return new String[] {"adb"}; }
            @Override public String chooseClientAlias(String[] keyTypes, Principal[] issuers, Socket socket) { return "adb"; }
            @Override public String[] getServerAliases(String keyType, Principal[] issuers) { return null; }
            @Override public String chooseServerAlias(String keyType, Principal[] issuers, Socket socket) { return null; }
            @Override public X509Certificate[] getCertificateChain(String alias) { return new X509Certificate[] {cert}; }
            @Override public PrivateKey getPrivateKey(String alias) { return key; }
        };
    }

    /** adbd's certificate is self-signed and changes; trust comes from pairing (see the class comment). */
    @SuppressLint({"TrustAllX509TrustManager", "CustomX509TrustManager"})
    private static final X509TrustManager ACCEPT_WATCH = new X509TrustManager() {
        @Override public void checkClientTrusted(X509Certificate[] chain, String authType) {}
        @Override public void checkServerTrusted(X509Certificate[] chain, String authType) {}
        @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
    };
}
