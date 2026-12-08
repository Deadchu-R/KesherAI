package dev.kesherai.wearinstall.core;

import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;

/**
 * One ADB transport message: a 24-byte little-endian header (command, arg0, arg1, length, checksum, magic) and a
 * payload. The format is the one in AOSP's {@code adb/protocol.txt}; only what an install needs is here.
 */
public final class AdbMessage {
    public static final int CNXN = 0x4e584e43;
    public static final int AUTH = 0x48545541;
    public static final int OPEN = 0x4e45504f;
    public static final int OKAY = 0x59414b4f;
    public static final int CLSE = 0x45534c43;
    public static final int WRTE = 0x45545257;
    public static final int STLS = 0x534c5453;

    /** Protocol version that lets both sides skip the payload checksum (we still send a correct one). */
    public static final int VERSION = 0x01000001;
    public static final int STLS_VERSION = 0x01000000;
    /** The largest payload we offer and accept (1 MiB, what current adbd uses). */
    public static final int MAX_DATA = 1024 * 1024;

    public static final int AUTH_TOKEN = 1;
    public static final int AUTH_SIGNATURE = 2;
    public static final int AUTH_RSAPUBLICKEY = 3;

    public static final int HEADER = 24;

    public final int command;
    public final int arg0;
    public final int arg1;
    public final byte[] payload;

    /** A message; {@code payload} may be empty but not null. */
    public AdbMessage(int command, int arg0, int arg1, byte[] payload) {
        this.command = command;
        this.arg0 = arg0;
        this.arg1 = arg1;
        this.payload = payload == null ? new byte[0] : payload;
    }

    /** A message whose payload is {@code text} followed by a NUL byte (OPEN destinations, the CNXN banner). */
    public static AdbMessage withString(int command, int arg0, int arg1, String text) {
        byte[] s = text.getBytes(StandardCharsets.UTF_8);
        byte[] p = new byte[s.length + 1];
        System.arraycopy(s, 0, p, 0, s.length);
        return new AdbMessage(command, arg0, arg1, p);
    }

    /** The sum of the payload's unsigned bytes (the v1 "data check"). */
    public static int checksum(byte[] data, int off, int len) {
        int sum = 0;
        for (int i = off; i < off + len; i++) sum += data[i] & 0xff;
        return sum;
    }

    /** The bytes to send: header then payload. */
    public byte[] encode() {
        ByteBuffer b = ByteBuffer.allocate(HEADER + payload.length).order(ByteOrder.LITTLE_ENDIAN);
        b.putInt(command).putInt(arg0).putInt(arg1).putInt(payload.length)
                .putInt(checksum(payload, 0, payload.length)).putInt(~command);
        b.put(payload);
        return b.array();
    }

    /**
     * Reads one message, checking the magic, the command and the size.
     *
     * @param in the stream from the watch
     * @param maxData the largest payload allowed
     * @return the message
     * @throws IOException on a closed stream or a malformed header
     */
    public static AdbMessage read(InputStream in, int maxData) throws IOException {
        byte[] h = new byte[HEADER];
        readFully(in, h);
        ByteBuffer b = ByteBuffer.wrap(h).order(ByteOrder.LITTLE_ENDIAN);
        int command = b.getInt(), arg0 = b.getInt(), arg1 = b.getInt(), len = b.getInt();
        b.getInt(); // the checksum: optional since protocol 0x01000001, and TLS already protects the bytes
        int magic = b.getInt();
        if (magic != ~command) throw new IOException("bad ADB header");
        if (!known(command)) throw new IOException("unknown ADB command");
        if (len < 0 || len > maxData) throw new IOException("ADB message too large");
        byte[] payload = new byte[len];
        readFully(in, payload);
        return new AdbMessage(command, arg0, arg1, payload);
    }

    private static boolean known(int c) {
        return c == CNXN || c == AUTH || c == OPEN || c == OKAY || c == CLSE || c == WRTE || c == STLS;
    }

    /** Reads exactly {@code b.length} bytes or throws {@link EOFException}. */
    static void readFully(InputStream in, byte[] b) throws IOException {
        int n = 0;
        while (n < b.length) {
            int r = in.read(b, n, b.length - n);
            if (r < 0) throw new EOFException("connection closed");
            n += r;
        }
    }

    /** The payload as text, without a trailing NUL. */
    public String text() {
        int n = payload.length;
        while (n > 0 && payload[n - 1] == 0) n--;
        return new String(payload, 0, n, StandardCharsets.UTF_8);
    }
}
