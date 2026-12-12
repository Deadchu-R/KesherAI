package dev.kesherai.wearinstall.core;

import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * A small ADB client: just enough to connect to a watch over Wi-Fi and install one APK.
 *
 * <p>It handles both ways a Wear OS watch offers debugging over Wi-Fi:
 * <ul>
 *   <li>"Wireless debugging" (Wear OS 3+ with Android 11+): the watch answers CNXN with STLS, both sides switch to
 *       TLS, and the watch accepts us because our key was paired ({@link Pairing});</li>
 *   <li>the older "Debug over Wi-Fi" (port 5555): the watch sends an AUTH token, we sign it; the first time it shows
 *       "Allow debugging?" with our key and we wait for the tap.</li>
 * </ul>
 * The socket, TLS and the key live outside ({@link Transport}, {@link Signer}) so this class is pure Java and
 * tested against a fake watch.
 */
public final class AdbClient {
    /** The connection to the watch; {@link #startTls} swaps the streams for TLS ones. */
    public interface Transport {
        InputStream in() throws IOException;
        OutputStream out() throws IOException;
        /** Starts TLS on the same socket as a client presenting our certificate. */
        void startTls() throws IOException;
    }

    /** Our adb key. */
    public interface Signer {
        /** RSA PKCS#1 v1.5 signature (NONEwithRSA) over {@link AdbPublicKey#signatureInput}. */
        byte[] sign(byte[] token) throws IOException;
        /** Our public key in adb's text form. */
        byte[] publicKey();
    }

    /** What the screen hears while working. */
    public interface Listener {
        /** The watch is showing "Allow debugging?": the user must tap Allow on the watch. */
        default void askOnWatch() {}
        /** Bytes of the APK sent so far. */
        default void progress(long sent, long total) {}
    }

    private final Transport transport;
    private final Signer signer;
    private final Listener listener;
    private int maxData = 4096;
    private boolean connected;
    private int nextLocalId = 1;

    public AdbClient(Transport transport, Signer signer, Listener listener) {
        this.transport = transport;
        this.signer = signer;
        this.listener = listener == null ? new Listener() {} : listener;
    }

    /**
     * Connects (CNXN, then STLS or AUTH as the watch asks). Time limits are the socket's read timeout.
     *
     * @throws WearInstallException NOT_PAIRED / AUTH_DENIED / DROPPED
     */
    public void connect() throws IOException {
        send(AdbMessage.withString(AdbMessage.CNXN, AdbMessage.VERSION, AdbMessage.MAX_DATA, "host::"));
        boolean signed = false;
        boolean sentKey = false;
        while (!connected) {
            AdbMessage m;
            try {
                m = read();
            } catch (WearInstallException e) {
                throw e;
            } catch (IOException e) {
                // A hang-up or a timeout while the watch waits for "Allow" means no; before that, it does not know us.
                if (sentKey) throw new WearInstallException(Problem.AUTH_DENIED, "no answer on the watch");
                throw new WearInstallException(e instanceof EOFException ? Problem.NOT_PAIRED : Problem.DROPPED, e.getMessage());
            }
            switch (m.command) {
                case AdbMessage.STLS:
                    send(new AdbMessage(AdbMessage.STLS, AdbMessage.STLS_VERSION, 0, null));
                    try {
                        transport.startTls();
                    } catch (IOException e) {
                        // adbd refuses the TLS handshake when our certificate's key was never paired.
                        throw new WearInstallException(Problem.NOT_PAIRED, "TLS refused");
                    }
                    break;
                case AdbMessage.AUTH:
                    if (m.arg0 != AdbMessage.AUTH_TOKEN) break;
                    if (!signed) {
                        signed = true;
                        send(new AdbMessage(AdbMessage.AUTH, AdbMessage.AUTH_SIGNATURE, 0, signer.sign(m.payload)));
                    } else if (!sentKey) {
                        sentKey = true;
                        send(new AdbMessage(AdbMessage.AUTH, AdbMessage.AUTH_RSAPUBLICKEY, 0, signer.publicKey()));
                        listener.askOnWatch();
                    } else {
                        throw new WearInstallException(Problem.AUTH_DENIED, "key not accepted");
                    }
                    break;
                case AdbMessage.CNXN:
                    maxData = Math.max(1024, Math.min(m.arg1, AdbMessage.MAX_DATA));
                    connected = true;
                    break;
                default:
                    break; // nothing else is valid before CNXN; ignore it as adb does
            }
        }
    }

    /**
     * Installs (or updates in place) an APK with {@code cmd package install -r -S <size>}, streaming the bytes.
     *
     * @param apk the APK bytes
     * @param size their exact count
     * @return what the installer printed (contains "Success" when it worked)
     * @throws WearInstallException a {@link Problem} from the output, or DROPPED
     */
    public String install(InputStream apk, long size) throws IOException {
        Stream s = open("exec:cmd package install -r -S " + size);
        byte[] buf = new byte[maxData];
        long sent = 0;
        StringBuilder early = new StringBuilder();
        while (sent < size) {
            int want = (int) Math.min(buf.length, size - sent);
            int n = apk.read(buf, 0, want);
            if (n < 0) throw new WearInstallException(Problem.OTHER, "the APK ended early");
            byte[] chunk = new byte[n];
            System.arraycopy(buf, 0, chunk, 0, n);
            send(new AdbMessage(AdbMessage.WRTE, s.local, s.remote, chunk));
            // ADB flow control: wait for OKAY before the next chunk (the installer may print an error first).
            if (!s.awaitOkay(early)) break;
            sent += n;
            listener.progress(sent, size);
        }
        String out = early + s.readToEnd();
        Problem p = Problem.fromInstallOutput(out);
        if (p != null) throw new WearInstallException(p, out.trim());
        return out.trim();
    }

    /**
     * Runs a command on the watch and returns its output (used to read the installed version).
     *
     * @param command e.g. {@code dumpsys package dev.kesherai.app}
     */
    public String exec(String command) throws IOException {
        return open("exec:" + command).readToEnd();
    }

    /**
     * Asks the watch which version of a package it has: {@code dumpsys package <pkg>} (only the version lines, via
     * grep, so a large dump is not sent), then {@code pm list packages --show-versioncode <pkg>} when that names none.
     *
     * @param pkg the package name, e.g. {@code dev.kesherai.app}
     * @param expectedCode the versionCode that was just sent; -1 when unknown
     * @param expectedName the versionName that was just sent; may be empty
     * @return the version on the watch (versionCode -1 when none) and the verdict against what was sent
     */
    public Verified verifyInstalled(String pkg, long expectedCode, String expectedName) throws IOException {
        if (!pkg.matches("[A-Za-z0-9_.]+")) throw new IllegalArgumentException("bad package name");
        String dump = exec("dumpsys package " + pkg + " | grep -E 'versionCode=|versionName=|Unable to find'");
        InstalledVersion v = InstalledVersion.fromDumpsys(dump);
        boolean notFound = InstalledVersion.saysNotFound(dump);
        if (v.versionCode < 0) {
            String list = exec("pm list packages --show-versioncode " + pkg);
            InstalledVersion fromPm = InstalledVersion.fromPmList(list, pkg);
            if (fromPm.versionCode >= 0) v = fromPm;
            else notFound = notFound || list.trim().isEmpty() || list.contains("package:");
        }
        return new Verified(v, v.check(expectedCode, expectedName, notFound));
    }

    /** The result of {@link #verifyInstalled}: the version on the watch and how it compares. */
    public static final class Verified {
        public final InstalledVersion version;
        public final InstalledVersion.Verdict verdict;

        /** Pairs a version read from the watch with its verdict. */
        public Verified(InstalledVersion version, InstalledVersion.Verdict verdict) {
            this.version = version;
            this.verdict = verdict;
        }
    }

    /**
     * The versionCode of an installed package in {@code dumpsys package} output.
     *
     * @return -1 when the package is not installed
     */
    public static long versionCodeIn(String dumpsys) {
        Matcher m = Pattern.compile("versionCode=(\\d+)").matcher(dumpsys == null ? "" : dumpsys);
        return m.find() ? Long.parseLong(m.group(1)) : -1;
    }

    /** One open service stream. */
    private final class Stream {
        final int local;
        int remote;
        boolean closed;

        Stream(int local) {
            this.local = local;
        }

        /** Waits for the OKAY to our last write; collects any output on the way. False when the stream closed. */
        boolean awaitOkay(StringBuilder output) throws IOException {
            while (true) {
                AdbMessage m = read();
                if (m.arg1 != local) continue;
                if (m.command == AdbMessage.OKAY) return true;
                if (m.command == AdbMessage.WRTE) {
                    output.append(new String(m.payload, StandardCharsets.UTF_8));
                    send(new AdbMessage(AdbMessage.OKAY, local, remote, null));
                } else if (m.command == AdbMessage.CLSE) {
                    closed = true;
                    return false;
                }
            }
        }

        /** Reads output until the watch closes the stream, then closes our side. */
        String readToEnd() throws IOException {
            StringBuilder out = new StringBuilder();
            while (!closed) {
                AdbMessage m = read();
                if (m.arg1 != local) continue;
                if (m.command == AdbMessage.WRTE) {
                    out.append(new String(m.payload, StandardCharsets.UTF_8));
                    send(new AdbMessage(AdbMessage.OKAY, local, remote, null));
                } else if (m.command == AdbMessage.CLSE) {
                    closed = true;
                }
            }
            send(new AdbMessage(AdbMessage.CLSE, local, remote, null));
            return out.toString();
        }
    }

    private Stream open(String destination) throws IOException {
        if (!connected) throw new IllegalStateException("connect first");
        Stream s = new Stream(nextLocalId++);
        send(AdbMessage.withString(AdbMessage.OPEN, s.local, 0, destination));
        while (true) {
            AdbMessage m = read();
            if (m.arg1 != s.local) continue;
            if (m.command == AdbMessage.OKAY) {
                s.remote = m.arg0;
                return s;
            }
            if (m.command == AdbMessage.CLSE) throw new WearInstallException(Problem.OTHER, "the watch refused " + destination);
        }
    }

    private void send(AdbMessage m) throws IOException {
        try {
            OutputStream out = transport.out();
            out.write(m.encode());
            out.flush();
        } catch (IOException e) {
            if (e instanceof WearInstallException) throw e;
            throw new WearInstallException(Problem.DROPPED, e.getMessage());
        }
    }

    private AdbMessage read() throws IOException {
        try {
            return AdbMessage.read(transport.in(), AdbMessage.MAX_DATA);
        } catch (EOFException e) {
            if (!connected) throw e;
            throw new WearInstallException(Problem.DROPPED, "connection closed");
        } catch (WearInstallException e) {
            throw e;
        } catch (IOException e) {
            if (!connected) throw e;
            throw new WearInstallException(Problem.DROPPED, e.getMessage());
        }
    }
}
