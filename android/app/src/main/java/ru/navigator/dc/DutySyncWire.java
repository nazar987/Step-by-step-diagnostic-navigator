package ru.navigator.dc;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.concurrent.TimeUnit;
import java.util.function.Predicate;
import java.util.regex.Pattern;
import org.bouncycastle.tls.CipherSuite;
import org.bouncycastle.tls.PSKTlsClient;
import org.bouncycastle.tls.PSKTlsServer;
import org.bouncycastle.tls.ProtocolVersion;
import org.bouncycastle.tls.TlsClientProtocol;
import org.bouncycastle.tls.TlsPSKIdentityManager;
import org.bouncycastle.tls.TlsServerProtocol;
import org.bouncycastle.tls.crypto.impl.bc.BcTlsCrypto;
import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;

final class DutySyncWire {
    static final String PROTOCOL = "dc-duty-sync-1";
    private static final int DOCUMENT_VERSION = 1;
    private static final int MAX_FRAME = 8 * 1024 * 1024;
    private static final int MAX_JSON_DEPTH = 64;
    private static final int HANDSHAKE_TIMEOUT = 5000;
    private static final int CIPHER = CipherSuite.TLS_ECDHE_PSK_WITH_CHACHA20_POLY1305_SHA256;
    private static final String TOO_LARGE = "График превышает допустимый размер для обмена.";
    private static final String UNREADABLE = "Полученные данные графика не удалось прочитать. Повторите поиск и обмен.";
    private static final Pattern DEVICE_ID = Pattern.compile("[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}");
    private static final SecureRandom RANDOM = new SecureRandom();

    private DutySyncWire() {}

    static final class Session {
        private final InputStream input;
        private final OutputStream output;
        private final String clientId;

        private Session(InputStream input, OutputStream output, String clientId) {
            this.input = new BufferedInputStream(input);
            this.output = output;
            this.clientId = clientId;
        }

        InputStream input() { return input; }
        OutputStream output() { return output; }
        String clientId() { return clientId; }
    }

    static boolean isDeviceId(String value) {
        return value != null && DEVICE_ID.matcher(value).matches();
    }

    static Session connect(Socket socket, String localId, byte[] key) throws IOException {
        if (!isDeviceId(localId)) throw new IOException("Некорректный идентификатор устройства.");
        requireKey(key);
        HandshakeInput input = new HandshakeInput(socket);
        TlsClientProtocol protocol = new TlsClientProtocol(input, socket.getOutputStream());
        try {
            protocol.connect(new PSKTlsClient(new BcTlsCrypto(RANDOM), localId.getBytes(StandardCharsets.US_ASCII), key) {
                @Override
                protected ProtocolVersion[] getSupportedVersions() { return ProtocolVersion.TLSv12.only(); }

                @Override
                protected int[] getSupportedCipherSuites() { return new int[] { CIPHER }; }
            });
        } finally {
            input.finishHandshake();
        }
        return new Session(protocol.getInputStream(), protocol.getOutputStream(), null);
    }

    static Session accept(Socket socket, byte[] key, Predicate<String> allowId) throws IOException {
        requireKey(key);
        String[] authenticatedId = new String[1];
        TlsPSKIdentityManager identities = new TlsPSKIdentityManager() {
            @Override
            public byte[] getHint() { return null; }

            @Override
            public byte[] getPSK(byte[] identity) {
                if (identity == null || identity.length != 36) return null;
                String id = new String(identity, StandardCharsets.US_ASCII);
                if (!isDeviceId(id) || !allowId.test(id)) return null;
                authenticatedId[0] = id;
                return key.clone();
            }
        };
        HandshakeInput input = new HandshakeInput(socket);
        TlsServerProtocol protocol = new TlsServerProtocol(input, socket.getOutputStream());
        try {
            protocol.accept(new PSKTlsServer(new BcTlsCrypto(RANDOM), identities) {
                @Override
                protected ProtocolVersion[] getSupportedVersions() { return ProtocolVersion.TLSv12.only(); }

                @Override
                protected int[] getSupportedCipherSuites() { return new int[] { CIPHER }; }
            });
        } finally {
            input.finishHandshake();
        }
        if (authenticatedId[0] == null) throw new IOException("Устройство не прошло проверку сопряжения.");
        return new Session(protocol.getInputStream(), protocol.getOutputStream(), authenticatedId[0]);
    }

    private static void requireKey(byte[] key) throws IOException {
        if (key == null || key.length != 32) throw new IOException("Некорректный ключ сопряжения.");
    }

    private static final class HandshakeInput extends FilterInputStream {
        private final Socket socket;
        private final int originalTimeout;
        private final long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(HANDSHAKE_TIMEOUT);
        private boolean handshaking = true;

        HandshakeInput(Socket socket) throws IOException {
            super(socket.getInputStream());
            this.socket = socket;
            originalTimeout = socket.getSoTimeout();
        }

        private void beforeRead() throws IOException {
            if (!handshaking) return;
            long remaining = deadline - System.nanoTime();
            if (remaining <= 0) throw new SocketTimeoutException("Истекло время проверки сопряжения.");
            int timeout = (int) Math.max(1, TimeUnit.NANOSECONDS.toMillis(remaining));
            socket.setSoTimeout(originalTimeout == 0 ? timeout : Math.min(originalTimeout, timeout));
        }

        @Override
        public int read() throws IOException {
            beforeRead();
            return in.read();
        }

        @Override
        public int read(byte[] bytes, int offset, int length) throws IOException {
            beforeRead();
            return in.read(bytes, offset, length);
        }

        void finishHandshake() throws IOException {
            handshaking = false;
            if (!socket.isClosed()) socket.setSoTimeout(originalTimeout);
        }
    }

    static JSONObject readFrame(InputStream input) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream(1024);
        while (true) {
            int next = input.read();
            if (next == -1) {
                if (bytes.size() == 0) return null;
                throw new IOException(UNREADABLE);
            }
            if (next == '\n') break;
            if (bytes.size() == MAX_FRAME - 1) throw new IOException(TOO_LARGE);
            bytes.write(next);
        }
        try {
            String json = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes.toByteArray())).toString();
            return parseObject(json);
        } catch (CharacterCodingException e) {
            throw new IOException(UNREADABLE);
        }
    }

    static void writeFrame(OutputStream output, JSONObject frame) throws IOException {
        byte[] bytes = frame.toString().getBytes(StandardCharsets.UTF_8);
        if (bytes.length >= MAX_FRAME) throw new IOException(TOO_LARGE);
        synchronized (output) {
            output.write(bytes);
            output.write('\n');
            output.flush();
        }
    }

    static JSONObject hello(String id, String name) throws IOException {
        if (!isDeviceId(id)) throw new IOException("Некорректный идентификатор устройства.");
        String cleanName = name == null ? "" : name.replaceAll("[\\x00-\\x1f\\x7f]", "").trim();
        try {
            return new JSONObject().put("kind", "hello").put("protocol", PROTOCOL).put("id", id)
                .put("name", cleanName.substring(0, Math.min(64, cleanName.length())));
        } catch (JSONException e) {
            throw new IOException(UNREADABLE);
        }
    }

    static JSONObject document(JSONObject document) throws IOException {
        String payload = document.toString();
        byte[] bytes = payload.getBytes(StandardCharsets.UTF_8);
        if (bytes.length >= MAX_FRAME) throw new IOException(TOO_LARGE);
        try {
            return new JSONObject().put("kind", "document").put("version", DOCUMENT_VERSION)
                .put("digest", checksum(bytes)).put("payload", payload);
        } catch (JSONException e) {
            throw new IOException(UNREADABLE);
        }
    }

    static JSONObject verifyDocument(JSONObject frame) throws IOException {
        if (!"document".equals(frame.opt("kind"))) throw new IOException(UNREADABLE);
        Object version = frame.opt("version");
        if (!(version instanceof Number) || ((Number) version).doubleValue() != DOCUMENT_VERSION) {
            throw new IOException("Версии обмена не совпадают. Обновите программу на обоих устройствах и повторите поиск.");
        }
        Object value = frame.opt("payload");
        Object digest = frame.opt("digest");
        if (!(value instanceof String) || !(digest instanceof String)) {
            throw new IOException("Контрольная сумма SHA-256 не совпала. Повторите поиск и обмен.");
        }
        String payload = (String) value;
        byte[] bytes = payload.getBytes(StandardCharsets.UTF_8);
        if (bytes.length >= MAX_FRAME) throw new IOException(TOO_LARGE);
        if (!checksum(bytes).equals(digest)) {
            throw new IOException("Контрольная сумма SHA-256 не совпала. Повторите поиск и обмен.");
        }
        return parseObject(payload);
    }

    private static String checksum(byte[] bytes) throws IOException {
        final byte[] digest;
        try {
            digest = MessageDigest.getInstance("SHA-256").digest(bytes);
        } catch (NoSuchAlgorithmException e) {
            throw new IOException("Не удалось вычислить контрольную сумму SHA-256.", e);
        }
        StringBuilder hex = new StringBuilder(digest.length * 2);
        for (byte value : digest) {
            hex.append(Character.forDigit((value & 0xFF) >>> 4, 16));
            hex.append(Character.forDigit(value & 0x0F, 16));
        }
        return hex.toString();
    }

    private static JSONObject parseObject(String json) throws IOException {
        checkJsonStructure(json);
        try {
            JSONTokener reader = new JSONTokener(json);
            Object result = reader.nextValue();
            if (result instanceof JSONObject && reader.nextClean() == 0) return (JSONObject) result;
        } catch (JSONException e) {
            throw new IOException(UNREADABLE);
        }
        throw new IOException(UNREADABLE);
    }

    private static void checkJsonStructure(String json) throws IOException {
        // JSONTokener parses nested containers recursively. Limit their depth before parsing.
        int depth = 0;
        for (int i = 0; i < json.length(); i++) {
            switch (json.charAt(i)) {
                case '"' -> i = closingQuote(json, i + 1);
                case '{', '[' -> {
                    if (++depth > MAX_JSON_DEPTH) throw new IOException(UNREADABLE);
                }
                case '}', ']' -> {
                    if (--depth < 0) throw new IOException(UNREADABLE);
                }
                case '/', '\'', 0 -> throw new IOException(UNREADABLE);
                default -> {
                    // JSONTokener checks the remaining JSON syntax.
                }
            }
        }
        if (depth != 0) throw new IOException(UNREADABLE);
    }

    private static int closingQuote(String json, int start) throws IOException {
        for (int i = start; i < json.length(); i++) {
            char character = json.charAt(i);
            if (character == '"') return i;
            if (character == '\\') i++;
        }
        throw new IOException(UNREADABLE);
    }
}
