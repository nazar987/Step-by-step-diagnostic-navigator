package ru.navigator.dc;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Base64;
import java.io.Closeable;
import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

public final class DutyPeerService {
    private static final String PROTOCOL = "dc-duty-sync-1";
    private static final String INVITE_PREFIX = "DC1-";
    private static final int BASE64_FLAGS = Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP;
    private static final int TCP_PORT = 47652;
    private static final int DISCOVERY_PORT = 47651;
    private static final int MAX_SOCKETS = 6;
    private static final int MAX_BEACON = 256;
    private static final int INTERVAL = 2500;
    private static final int SEARCH_WINDOW = 15000;
    private static final int HANDSHAKE_TIMEOUT = 5000;
    private static final int PEER_TIMEOUT = 20000;
    private static final String PROFILE = "peer";
    private static final Inet4Address ANY_IPV4 = DutyDiscovery.parseAddress("0.0.0.0");

    private record Pairing(String id, String key, boolean creator, String peerId,
                           String peerName, String manualAddress, String lastAddress) {}

    // The control thread owns run, pairing, active links, and all document and status state.
    // Readers and writers own their streams. Closing a run's sockets unblocks both.
    private static final class Run {
        final byte[] key;
        final String group;
        final Set<Socket> sockets = new HashSet<>();
        long searchStarted = SystemClock.elapsedRealtime();
        long lastDial;
        int addressIndex;
        ScheduledFuture<?> timer;
        ServerSocket server;
        DatagramSocket discovery;
        Socket dialing;
        Link active;
        String error;
        String integrityError;

        Run(byte[] key) {
            this.key = key;
            this.group = groupFor(key);
        }
    }

    private static final class Link {
        final Socket socket;
        final DutySyncWire.Session stream;
        final String id;
        final String name;
        final boolean preferred;
        final long connectedAt = System.currentTimeMillis();
        long lastRead = SystemClock.elapsedRealtime();
        long writingSince;
        JSONObject sent;

        Link(Socket socket, DutySyncWire.Session stream, String id, String name, boolean preferred) {
            this.socket = socket;
            this.stream = stream;
            this.id = id;
            this.name = name;
            this.preferred = preferred;
        }
    }

    private final SharedPreferences preferences;
    private final String deviceName;
    private final Consumer<JSONObject> onStatus;
    private final Consumer<JSONObject> onDocument;
    private final AtomicBoolean closed = new AtomicBoolean();
    private final ThreadPoolExecutor readers = pool(MAX_SOCKETS + 2, "duty-peer-reader");
    private final ThreadPoolExecutor writers = pool(2, "duty-peer-writer");
    private final ScheduledThreadPoolExecutor control;
    private volatile Thread controlThread;
    private Pairing pairing;
    private List<DutyDiscovery.Link> networks = Collections.emptyList();
    private Run run;
    private String storageError;
    private String lastStatus;
    private JSONObject documentFrame;
    private JSONObject remoteDocument;
    private String remoteChecksum;
    private Long lastSync;

    public DutyPeerService(Context context, Consumer<JSONObject> onStatus, Consumer<JSONObject> onDocument) {
        this.preferences = context.getApplicationContext().getSharedPreferences("dc-duty-peers", Context.MODE_PRIVATE);
        this.deviceName = deviceName(context);
        this.onStatus = onStatus;
        this.onDocument = onDocument;
        this.control = new ScheduledThreadPoolExecutor(1, task -> {
            Thread thread = new Thread(task, "duty-peer-control");
            thread.setDaemon(true);
            controlThread = thread;
            return thread;
        });
        control.setRemoveOnCancelPolicy(true);
        perform(() -> {
            try {
                pairing = readProfile();
            } catch (RuntimeException | JSONException error) {
                pairing = freshProfile();
                storageError = "Не удалось прочитать параметры сопряжения. График доступен локально.";
            }
            networks = DutyDiscovery.links();
            start();
            return null;
        });
    }

    public JSONObject getStatus() {
        return perform(() -> {
            networks = DutyDiscovery.links();
            return status();
        });
    }

    public JSONObject getDocument() {
        return perform(() -> remoteDocument);
    }

    public String createInvite() {
        return perform(() -> {
            if (pairing.key() != null) {
                if (pairing.creator() && pairing.peerId() == null) return inviteForKey(pairing.key());
                throw new IllegalStateException("График уже связан с другим устройством.");
            }
            String key = Base64.encodeToString(DutyPairingCode.newKey(), BASE64_FLAGS);
            persist(new Pairing(pairing.id(), key, true, null, "", "", ""));
            start();
            return inviteForKey(key);
        });
    }

    public JSONObject join(String code, String address) {
        return perform(() -> {
            String key = keyFromInvite(code);
            if (key == null) throw new IllegalArgumentException("Проверьте код сопряжения.");
            String manual = readAddress(address);
            if (pairing.key() != null && !pairing.key().equals(key)) {
                throw new IllegalStateException("Сначала отключите прежнее сопряжение.");
            }
            if (pairing.key() == null) {
                persist(new Pairing(pairing.id(), key, false, null, "", manual, ""));
            }
            return beginSearch(manual);
        });
    }

    public JSONObject search(String address) {
        return perform(() -> {
            if (pairing.key() == null) throw new IllegalStateException("Сначала создайте код или введите полученный код.");
            return beginSearch(readAddress(address));
        });
    }

    public JSONObject disconnect() {
        return perform(() -> {
            persist(new Pairing(pairing.id(), null, false, null, "", "", ""));
            stop();
            remoteDocument = null;
            remoteChecksum = null;
            lastSync = null;
            return report();
        });
    }

    public void publish(JSONObject document) {
        if (document == null) throw new IllegalArgumentException("Некорректные данные графика.");
        JSONObject frame;
        try {
            frame = DutySyncWire.document(document);
        } catch (IOException error) {
            throw new IllegalArgumentException("Не удалось подготовить график для обмена.", error);
        }
        perform(() -> {
            if (documentFrame == null || !documentFrame.optString("digest").equals(frame.optString("digest"))) {
                documentFrame = frame;
                if (run != null) sendLatest(run, false);
            }
            return null;
        });
    }

    public void close() {
        if (!closed.compareAndSet(false, true)) return;
        post(() -> {
            stop();
            readers.shutdownNow();
            writers.shutdownNow();
            control.shutdown();
        });
    }

    private JSONObject beginSearch(String manual) {
        if (!manual.isEmpty() && !manual.equals(pairing.manualAddress())) {
            persist(new Pairing(pairing.id(), pairing.key(), pairing.creator(), pairing.peerId(),
                pairing.peerName(), manual, pairing.lastAddress()));
        }
        if (run != null && run.error != null && run.active == null) stop();
        start();
        run.searchStarted = SystemClock.elapsedRealtime();
        tick(run);
        return status();
    }

    private void start() {
        if (pairing.key() == null || run != null || closed.get()) return;
        Run current = new Run(Base64.decode(pairing.key(), BASE64_FLAGS));
        run = current;
        launchReader(() -> acceptLoop(current));
        launchReader(() -> discoveryLoop(current));
        current.timer = control.scheduleWithFixedDelay(() -> tick(current), 0, INTERVAL, TimeUnit.MILLISECONDS);
        report();
    }

    private void stop() {
        Run current = run;
        if (current == null) return;
        run = null;
        current.timer.cancel(false);
        closeQuietly(current.server);
        closeQuietly(current.discovery);
        for (Socket socket : current.sockets) closeQuietly(socket);
    }

    private void acceptLoop(Run current) {
        try (ServerSocket server = new ServerSocket()) {
            server.setReuseAddress(true);
            if (!perform(() -> {
                if (run != current) return false;
                current.server = server;
                return true;
            })) return;
            server.bind(new InetSocketAddress(ANY_IPV4, TCP_PORT), MAX_SOCKETS);
            while (!server.isClosed()) {
                Socket socket = server.accept();
                try {
                    if (perform(() -> queueIncoming(current, socket))) continue;
                } catch (RuntimeException ignored) {
                    // Close the socket if the transport stopped while accepting it.
                }
                closeQuietly(socket);
            }
        } catch (IOException | RuntimeException error) {
            post(() -> {
                if (run != current) return;
                current.error = "Не удалось открыть TCP-порт " + TCP_PORT + " для синхронизации.";
                report();
            });
        }
    }

    private boolean queueIncoming(Run current, Socket socket) {
        if (!canOpenSocket(current) || !DutyDiscovery.permitted(socket.getInetAddress(), networks)) return false;
        current.sockets.add(socket);
        if (launchReader(() -> exchange(current, socket, false, null, null))) return true;
        current.sockets.remove(socket);
        return false;
    }

    private void discoveryLoop(Run current) {
        try (DatagramSocket discovery = new DatagramSocket(null)) {
            discovery.setReuseAddress(true);
            discovery.setBroadcast(true);
            if (!perform(() -> {
                if (run != current) return false;
                current.discovery = discovery;
                return true;
            })) return;
            discovery.bind(new InetSocketAddress(ANY_IPV4, DISCOVERY_PORT));
            byte[] buffer = new byte[MAX_BEACON + 1];
            while (!discovery.isClosed()) {
                DatagramPacket packet = new DatagramPacket(buffer, buffer.length);
                discovery.receive(packet);
                if (packet.getLength() > MAX_BEACON) continue;
                try {
                    JSONObject beacon = new JSONObject(new String(packet.getData(), packet.getOffset(),
                        packet.getLength(), StandardCharsets.UTF_8));
                    perform(() -> {
                        handleBeacon(current, packet.getAddress(), beacon);
                        return null;
                    });
                } catch (JSONException ignored) {
                    // Incoming discovery traffic is an untrusted address hint.
                }
            }
        } catch (IOException | RuntimeException ignored) {
            // Direct IPv4 pairing remains available if UDP discovery is unavailable.
        }
    }

    private void handleBeacon(Run current, InetAddress address, JSONObject beacon) {
        if (run != current || !PROTOCOL.equals(beacon.optString("protocol")) ||
            !current.group.equals(beacon.optString("group"))) return;
        String id = beacon.optString("id");
        if (!allowedPeer(id) || pairing.id().compareTo(id) >= 0) return;
        if (DutyDiscovery.onLink(address, networks)) dial(current, address, id);
    }

    private void announce(Run current) {
        DatagramSocket discovery = current.discovery;
        if (discovery == null || !discovery.isBound() || discovery.isClosed()) return;
        ServerSocket server = current.server;
        if (server == null || !server.isBound() || server.isClosed()) return;
        byte[] bytes = json("protocol", PROTOCOL, "group", current.group, "id", pairing.id())
            .toString().getBytes(StandardCharsets.UTF_8);
        Set<Inet4Address> broadcasts = new HashSet<>();
        for (DutyDiscovery.Link link : networks) {
            if (link.broadcast() == null || !broadcasts.add(link.broadcast())) continue;
            try {
                discovery.send(new DatagramPacket(bytes, bytes.length, link.broadcast(), DISCOVERY_PORT));
            } catch (IOException | SecurityException ignored) {
                // Another interface may still be available.
            }
        }
    }

    private void tick(Run current) {
        if (run != current || closed.get()) return;
        networks = DutyDiscovery.links();
        Link active = current.active;
        long now = SystemClock.elapsedRealtime();
        if (active == null) {
            reconnect(current);
        } else if (now - active.lastRead > PEER_TIMEOUT ||
            (active.writingSince != 0 && now - active.writingSince > PEER_TIMEOUT)) {
            closeQuietly(active.socket);
        } else {
            sendLatest(current, true);
        }
        report();
    }

    private void reconnect(Run current) {
        announce(current);
        List<String> addresses = new ArrayList<>(2);
        if (!pairing.manualAddress().isEmpty()) addresses.add(pairing.manualAddress());
        if (!pairing.lastAddress().isEmpty() && !addresses.contains(pairing.lastAddress())) {
            addresses.add(pairing.lastAddress());
        }
        if (addresses.isEmpty()) return;
        String address = addresses.get(current.addressIndex % addresses.size());
        current.addressIndex = (current.addressIndex + 1) % addresses.size();
        dial(current, DutyDiscovery.parseAddress(address), pairing.peerId());
    }

    private void dial(Run current, InetAddress address, String expectedPeer) {
        if (!canOpenSocket(current) || current.active != null || current.dialing != null) return;
        if (!isRemoteAddress(address)) return;
        long now = SystemClock.elapsedRealtime();
        if (current.lastDial != 0 && now - current.lastDial < INTERVAL - 100) return;
        current.lastDial = now;
        Socket socket = new Socket();
        current.dialing = socket;
        current.sockets.add(socket);
        if (!launchReader(() -> exchange(current, socket, true, address, expectedPeer))) {
            forgetSocket(current, socket);
            closeQuietly(socket);
        }
    }

    private boolean canOpenSocket(Run current) {
        return run == current && current.sockets.size() < MAX_SOCKETS;
    }

    private void exchange(Run current, Socket socket, boolean outgoing, InetAddress address, String expectedPeer) {
        try (socket) {
            socket.setTcpNoDelay(true);
            socket.setSoTimeout(HANDSHAKE_TIMEOUT);
            String localId = perform(() -> pairing.id());
            DutySyncWire.Session stream = authenticate(current, socket, outgoing, address, localId);
            String peerId = outgoing ? expectedPeer : stream.clientId();
            if (!outgoing && peerId == null) return;
            Link link = exchangeHello(socket, stream, localId, peerId, outgoing);
            if (link == null) return;
            socket.setSoTimeout(0);
            if (perform(() -> admit(current, link))) readPeerFrames(current, link);
        } catch (IOException | RuntimeException ignored) {
            // The authenticated link is retried while pairing remains configured.
        } finally {
            post(() -> forgetSocket(current, socket));
        }
    }

    private DutySyncWire.Session authenticate(Run current, Socket socket, boolean outgoing, InetAddress address,
                                             String localId) throws IOException {
        if (!outgoing) return DutySyncWire.accept(socket, current.key, id -> allowedHandshake(current, id));
        socket.connect(new InetSocketAddress(address, TCP_PORT), HANDSHAKE_TIMEOUT);
        return DutySyncWire.connect(socket, localId, current.key);
    }

    private Link exchangeHello(Socket socket, DutySyncWire.Session stream, String localId,
                               String expectedPeer, boolean outgoing) throws IOException {
        DutySyncWire.writeFrame(stream.output(), DutySyncWire.hello(localId, deviceName));
        JSONObject message = DutySyncWire.readFrame(stream.input());
        if (message == null || !"hello".equals(message.optString("kind")) ||
            !PROTOCOL.equals(message.optString("protocol"))) return null;

        String id = message.optString("id");
        if (!isDeviceId(id) || id.equals(localId)) return null;
        if (expectedPeer != null && !expectedPeer.equals(id)) return null;
        String name = cleanName(message.optString("name"));
        return new Link(socket, stream, id, name.isEmpty() ? "Второе устройство" : name,
            (localId.compareTo(id) < 0) == outgoing);
    }

    private void readPeerFrames(Run current, Link link) throws IOException {
        while (!link.socket.isClosed()) {
            JSONObject frame = DutySyncWire.readFrame(link.stream.input());
            if (frame == null || !perform(() -> receive(current, link, frame))) break;
        }
    }

    private boolean allowedHandshake(Run current, String id) {
        try {
            return perform(() -> run == current && allowedPeer(id));
        } catch (IllegalStateException error) {
            return false;
        }
    }

    private boolean allowedPeer(String id) {
        return isDeviceId(id) && !pairing.id().equals(id) &&
            (pairing.peerId() == null || pairing.peerId().equals(id));
    }

    private boolean admit(Run current, Link link) {
        if (run != current || !allowedPeer(link.id)) return false;
        Link old = current.active;
        if (old != null && (!link.preferred || old.preferred)) return false;

        String address = link.socket.getInetAddress().getHostAddress();
        if (!link.id.equals(pairing.peerId()) || !link.name.equals(pairing.peerName()) ||
            !address.equals(pairing.lastAddress())) {
            try {
                persist(new Pairing(pairing.id(), pairing.key(), pairing.creator(), link.id,
                    link.name, pairing.manualAddress(), address));
            } catch (IllegalStateException error) {
                current.error = "Не удалось сохранить параметры сопряжения.";
                report();
                return false;
            }
        }
        current.active = link;
        current.error = null;
        if (old != null) closeQuietly(old.socket);
        report();
        sendLatest(current, false);
        return true;
    }

    private boolean receive(Run current, Link link, JSONObject frame) {
        if (run != current || current.active != link) return false;
        link.lastRead = SystemClock.elapsedRealtime();
        String kind = frame.optString("kind");
        if ("ping".equals(kind)) return true;
        if (!"document".equals(kind)) return false;

        JSONObject verified;
        try {
            verified = DutySyncWire.verifyDocument(frame);
        } catch (IOException error) {
            current.integrityError = error.getMessage();
            report();
            return false;
        }
        String checksum = frame.optString("digest");
        if (!checksum.equals(remoteChecksum)) {
            remoteChecksum = checksum;
            remoteDocument = verified;
            dispatch(onDocument, verified);
        }
        current.integrityError = null;
        lastSync = System.currentTimeMillis();
        report();
        return true;
    }

    private void sendLatest(Run current, boolean heartbeat) {
        Link link = current.active;
        if (link == null || link.writingSince != 0) return;
        boolean hasDocument = documentFrame != null && documentFrame != link.sent;
        if (!hasDocument && !heartbeat) return;
        JSONObject frame = hasDocument ? documentFrame : json("kind", "ping");
        link.writingSince = SystemClock.elapsedRealtime();
        try {
            writers.execute(() -> {
                try {
                    DutySyncWire.writeFrame(link.stream.output(), frame);
                    post(() -> {
                        if (run != current || current.active != link) return;
                        if (hasDocument) link.sent = frame;
                        link.writingSince = 0;
                        sendLatest(current, false);
                    });
                } catch (IOException | RuntimeException error) {
                    closeQuietly(link.socket);
                }
            });
        } catch (RejectedExecutionException error) {
            link.writingSince = 0;
        }
    }

    private void forgetSocket(Run current, Socket socket) {
        current.sockets.remove(socket);
        if (current.dialing == socket) current.dialing = null;
        if (run == current && current.active != null && current.active.socket == socket) {
            current.active = null;
            current.searchStarted = SystemClock.elapsedRealtime();
            report();
        }
    }

    private String readAddress(String address) {
        if (address == null || address.trim().isEmpty()) return "";
        String value = address.trim();
        Inet4Address parsed = DutyDiscovery.parseAddress(value);
        networks = DutyDiscovery.links();
        if (!isRemoteAddress(parsed)) {
            throw new IllegalArgumentException("Введите локальный IPv4-адрес второго устройства.");
        }
        return value;
    }

    private boolean isRemoteAddress(InetAddress address) {
        return DutyDiscovery.permitted(address, networks) &&
            networks.stream().noneMatch(link -> link.address().equals(address));
    }

    private JSONObject status() {
        Link active = run == null ? null : run.active;
        String problem = connectionProblem(active);
        boolean paired = pairing.key() != null;
        JSONArray addresses = new JSONArray();
        networks.stream().map(link -> link.address().getHostAddress()).distinct().sorted().forEach(addresses::put);
        String peerName = active == null ? pairing.peerName() : active.name;
        return json("state", phase(active, problem, paired), "paired", paired,
            "canShowInvite", paired && pairing.creator() && pairing.peerId() == null,
            "addresses", addresses, "peerName", peerName.isEmpty() ? null : peerName,
            "connectedAt", active == null ? null : active.connectedAt, "lastSync", lastSync, "message", problem);
    }

    private String connectionProblem(Link active) {
        if (storageError != null || run == null) return storageError;
        if (run.integrityError != null) return run.integrityError;
        return active == null ? run.error : null;
    }

    private String phase(Link active, String problem, boolean paired) {
        if (problem != null) return "error";
        if (active != null) return "connected";
        if (run != null && SystemClock.elapsedRealtime() - run.searchStarted < SEARCH_WINDOW) return "searching";
        return paired ? "offline" : "idle";
    }

    private JSONObject report() {
        JSONObject value = status();
        String serialized = value.toString();
        if (!serialized.equals(lastStatus)) {
            lastStatus = serialized;
            dispatch(onStatus, value);
        }
        return value;
    }

    private void dispatch(Consumer<JSONObject> callback, JSONObject value) {
        if (!closed.get()) {
            try {
                callback.accept(value);
            } catch (RuntimeException ignored) {
                // A renderer going away cannot stop LAN reconnection.
            }
        }
    }

    private Pairing readProfile() throws JSONException {
        String stored = preferences.getString(PROFILE, null);
        if (stored == null) return freshProfile();
        JSONObject saved = new JSONObject(stored);
        String id = saved.optString("id");
        if (!isDeviceId(id)) throw new IllegalStateException("Invalid device settings");
        String key = saved.isNull("key") ? null : validateKey(saved.optString("key"));
        if (!saved.isNull("key") && key == null) throw new IllegalStateException("Invalid pairing key");
        String peerId = saved.optString("peerId");
        if (key == null || !isDeviceId(peerId) || id.equals(peerId)) peerId = null;
        return new Pairing(id, key, key != null && saved.optBoolean("creator"), peerId,
            cleanName(saved.optString("peerName")), saved.optString("manualAddress"), saved.optString("lastAddress"));
    }

    private void persist(Pairing next) {
        if (storageError != null) throw new IllegalStateException(storageError);
        JSONObject value = json("id", next.id(), "key", next.key(), "creator", next.creator(),
            "peerId", next.peerId(), "peerName", next.peerName(), "manualAddress", next.manualAddress(),
            "lastAddress", next.lastAddress());
        if (!preferences.edit().putString(PROFILE, value.toString()).commit()) {
            throw new IllegalStateException("Не удалось сохранить параметры сопряжения.");
        }
        pairing = next;
    }

    private static Pairing freshProfile() {
        return new Pairing(UUID.randomUUID().toString(), null, false, null, "", "", "");
    }

    private static String keyFromInvite(String value) {
        if (value == null) return null;
        String invite = value.trim();
        if (invite.startsWith(INVITE_PREFIX)) {
            String key = validateKey(invite.substring(INVITE_PREFIX.length()));
            if (key != null) return key;
        }
        byte[] key = DutyPairingCode.decode(value);
        return key == null ? null : Base64.encodeToString(key, BASE64_FLAGS);
    }

    private static String inviteForKey(String key) {
        String compact = DutyPairingCode.format(Base64.decode(key, BASE64_FLAGS));
        return compact == null ? INVITE_PREFIX + key : compact;
    }

    private static String validateKey(String key) {
        if (!key.matches("[A-Za-z0-9_-]{43}")) return null;
        byte[] raw = Base64.decode(key, BASE64_FLAGS);
        return raw.length == 32 && key.equals(Base64.encodeToString(raw, BASE64_FLAGS)) ? key : null;
    }

    private static String groupFor(byte[] key) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            digest.update(PROTOCOL.getBytes(StandardCharsets.UTF_8));
            return Base64.encodeToString(digest.digest(key), BASE64_FLAGS).substring(0, 22);
        } catch (NoSuchAlgorithmException error) {
            throw new IllegalStateException(error);
        }
    }

    private static boolean isDeviceId(String value) {
        return value != null && value.matches("[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}");
    }

    private static String deviceName(Context context) {
        String name = "";
        try {
            name = cleanName(Settings.Global.getString(context.getContentResolver(), "device_name"));
        } catch (SecurityException ignored) {}
        return name.isEmpty() ? cleanName(Build.MODEL) : name;
    }

    private static String cleanName(String name) {
        if (name == null) return "";
        String cleaned = name.replaceAll("[\\x00-\\x1f\\x7f]", "").trim();
        return cleaned.substring(0, Math.min(64, cleaned.length()));
    }

    private static JSONObject json(Object... entries) {
        JSONObject value = new JSONObject();
        for (int i = 0; i < entries.length; i += 2) {
            if (entries[i + 1] == null) continue;
            try {
                value.put((String) entries[i], entries[i + 1]);
            } catch (JSONException error) {
                throw new IllegalArgumentException(error);
            }
        }
        return value;
    }

    private static ThreadPoolExecutor pool(int limit, String name) {
        ThreadPoolExecutor executor = new ThreadPoolExecutor(limit, limit, 10, TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(limit), task -> {
                Thread thread = new Thread(task, name);
                thread.setDaemon(true);
                return thread;
            });
        executor.allowCoreThreadTimeOut(true);
        return executor;
    }

    private boolean launchReader(Runnable work) {
        try {
            readers.execute(work);
            return true;
        } catch (RejectedExecutionException error) {
            return false;
        }
    }

    private void post(Runnable work) {
        try {
            control.execute(work);
        } catch (RejectedExecutionException ignored) {}
    }

    private <T> T perform(Callable<T> work) {
        if (closed.get()) throw new IllegalStateException("Служба синхронизации закрыта.");
        try {
            if (Thread.currentThread() == controlThread) return work.call();
            return control.submit(work).get();
        } catch (ExecutionException error) {
            if (error.getCause() instanceof RuntimeException runtime) throw runtime;
            throw new IllegalStateException("Не удалось выполнить операцию синхронизации.", error.getCause());
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Операция синхронизации прервана.", error);
        } catch (RuntimeException error) {
            throw error;
        } catch (Exception error) {
            throw new IllegalStateException("Не удалось выполнить операцию синхронизации.", error);
        }
    }

    private static void closeQuietly(Closeable closeable) {
        if (closeable == null) return;
        try {
            closeable.close();
        } catch (IOException ignored) {}
    }
}
