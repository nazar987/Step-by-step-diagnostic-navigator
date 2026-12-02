const dgram = require('node:dgram');
const tls = require('node:tls');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isIPv4 } = require('node:net');
const { createHash, randomBytes, randomUUID } = require('node:crypto');

const TCP_PORT = 47652;
const DISCOVERY_PORT = 47651;
const PROTOCOL = 'dc-duty-sync-1';
const DOCUMENT_VERSION = 1;
const INVITE_PREFIX = 'DC1-';
const MAX_FRAME = 8 * 1024 * 1024;
const MAX_BEACON = 256;
const SEARCH_WINDOW = 15000;
const HANDSHAKE_TIMEOUT = 5000;
const PEER_TIMEOUT = 20000;
const ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
// Electron's BoringSSL supports external PSKs with TLS 1.2. This suite includes ECDHE and AEAD.
const secureOptions = {
  minVersion: 'TLSv1.2',
  maxVersion: 'TLSv1.2',
  ciphers: 'ECDHE-PSK-CHACHA20-POLY1305',
};

function isDeviceId(value) {
  return typeof value === 'string' && ID.test(value);
}

function keyFromInvite(value) {
  if (typeof value !== 'string') return null;
  const invite = value.trim();
  if (!invite.startsWith(INVITE_PREFIX)) return null;
  const key = invite.slice(INVITE_PREFIX.length);
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) return null;
  const decoded = Buffer.from(key, 'base64url');
  return decoded.length === 32 && decoded.toString('base64url') === key ? key : null;
}

function cleanName(value) {
  return typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 64) : '';
}

function ipNumber(ip) {
  return ip.split('.').reduce((value, part) => (value << 8) | Number(part), 0) >>> 0;
}

function lanInterfaces() {
  return Object.values(os.networkInterfaces()).flat().filter(item =>
    item.family === 'IPv4' && !item.internal && isIPv4(item.address) && isIPv4(item.netmask));
}

function isOnLink(address) {
  if (!isIPv4(address)) return false;
  const remote = ipNumber(address);
  return lanInterfaces().some(item => {
    const mask = ipNumber(item.netmask);
    return mask !== 0 && ((remote ^ ipNumber(item.address)) & mask) === 0;
  });
}

function isPrivate(address) {
  const [first, second] = address.split('.').map(Number);
  return first === 10 || (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) || (first === 169 && second === 254);
}

function formatIP(value) {
  return [24, 16, 8, 0].map(shift => (value >>> shift) & 255).join('.');
}

function broadcastAddresses() {
  return new Set(lanInterfaces().flatMap(item => {
    const mask = ipNumber(item.netmask);
    const hostMask = ~mask >>> 0;
    return mask && hostMask > 1 ? [formatIP(ipNumber(item.address) | hostMask)] : [];
  }));
}

function newSettings() {
  return { id: randomUUID(), key: null, creator: false, peerId: null, peerName: '', manualAddress: '', lastAddress: '' };
}

function loadSettings(file) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!isDeviceId(saved?.id)) throw new Error('Invalid device settings');
    const key = keyFromInvite(INVITE_PREFIX + saved.key);
    if (saved.key !== null && !key) throw new Error('Invalid pairing key');
    return {
      id: saved.id,
      key,
      creator: Boolean(key && saved.creator),
      peerId: key && isDeviceId(saved.peerId) && saved.peerId !== saved.id ? saved.peerId : null,
      peerName: cleanName(saved.peerName),
      manualAddress: isIPv4(saved.manualAddress) ? saved.manualAddress : '',
      lastAddress: isIPv4(saved.lastAddress) ? saved.lastAddress : '',
    };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return newSettings();
  }
}

function encodeFrame(value) {
  const message = Buffer.from(JSON.stringify(value) + '\n', 'utf8');
  if (message.length > MAX_FRAME) throw new Error('График превышает допустимый размер для обмена.');
  return message;
}

function checksum(payload) {
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function verifyDocument({ version, digest, payload }, previousDigest) {
  if (version !== DOCUMENT_VERSION) {
    throw new Error('Версии обмена не совпадают. Обновите программу на обоих ПК и повторите поиск.');
  }
  if (typeof payload !== 'string' || typeof digest !== 'string' || digest !== checksum(payload)) {
    throw new Error('Контрольная сумма SHA-256 не совпала. Проверьте версии программы на обоих ПК и повторите поиск.');
  }
  if (digest === previousDigest) return null;

  const errorMessage = 'Полученные данные графика не удалось прочитать. Повторите поиск и обмен.';
  let document;
  try {
    document = JSON.parse(payload);
  } catch {
    throw new Error(errorMessage);
  }
  if (!isRecord(document)) throw new Error(errorMessage);
  return document;
}

function readFrames(socket, onFrame) {
  let parts = [];
  let size = 0;
  socket.on('data', chunk => {
    for (let start = 0; start < chunk.length && !socket.destroyed;) {
      const end = chunk.indexOf(10, start);
      const part = chunk.subarray(start, end === -1 ? chunk.length : end);
      size += part.length;
      if (size >= MAX_FRAME) {
        socket.destroy();
        return;
      }
      parts.push(part);
      if (end === -1) return;
      try {
        const payload = JSON.parse(Buffer.concat(parts, size).toString('utf8'));
        parts = [];
        size = 0;
        onFrame(payload);
      } catch {
        socket.destroy();
        return;
      }
      start = end + 1;
    }
  });
}

function createPeerSync({
  directory, onStatus = () => {}, onDocument = () => {}, tcpPort = TCP_PORT,
  discoveryPort = DISCOVERY_PORT, listenAddress = '0.0.0.0', connectPort = tcpPort,
  discoveryEnabled = true, allowLoopback = false, interval = 2500,
}) {
  const file = path.join(directory, 'duty-peers.json');
  let settings;
  let storageError;
  try {
    settings = loadSettings(file);
  } catch {
    settings = newSettings();
    storageError = 'Не удалось прочитать параметры сопряжения. График доступен локально.';
  }
  let network;
  let documentFrame;
  let remoteDocument = null;
  let remoteChecksum;
  let lastSync;
  let emittedStatus;

  function persist(next) {
    if (storageError) throw new Error(storageError);
    fs.mkdirSync(directory, { recursive: true });
    const temporary = file + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(temporary, file);
    settings = next;
  }

  function permittedAddress(address) {
    if (!isIPv4(address)) return false;
    const first = Number(address.split('.', 1)[0]);
    if (first === 127) return allowLoopback;
    return first > 0 && first < 224 && (isPrivate(address) || isOnLink(address));
  }

  function isCurrentPeerSocket(run, socket) {
    return run === network && permittedAddress(socket.remoteAddress);
  }

  function isAllowedPeerId(id) {
    if (!isDeviceId(id) || id === settings.id) return false;
    return !settings.peerId || settings.peerId === id;
  }

  function readAddress(value) {
    if (value === undefined || value === null || value === '') return '';
    if (typeof value !== 'string') throw new Error('Введите IPv4-адрес второго ПК.');
    const address = value.trim();
    if (!address) return '';
    if (!permittedAddress(address) || (!allowLoopback && lanInterfaces().some(item => item.address === address))) {
      throw new Error('Введите локальный IPv4-адрес второго ПК.');
    }
    return address;
  }

  function connectionState(peer, problem) {
    if (problem) return 'error';
    if (peer) return 'connected';
    if (network && Date.now() - network.searchStarted < SEARCH_WINDOW) return 'searching';
    return settings.key ? 'offline' : 'idle';
  }

  function getStatus() {
    const peer = network?.active?.peer;
    const problem = storageError || network?.integrityError || (!peer && network?.error) || undefined;
    return {
      state: connectionState(peer, problem),
      paired: Boolean(settings.key),
      canShowInvite: Boolean(settings.key && settings.creator && !settings.peerId),
      addresses: [...new Set(lanInterfaces().map(item => item.address))].sort(),
      peerName: peer?.name || settings.peerName || undefined,
      connectedAt: peer?.connectedAt,
      lastSync,
      message: problem,
    };
  }

  function report() {
    const status = getStatus();
    const encoded = JSON.stringify(status);
    if (encoded !== emittedStatus) {
      emittedStatus = encoded;
      onStatus(status);
    }
    return status;
  }

  function sendLatest(run) {
    const connection = run.active;
    if (!connection || connection.blocked) return;
    if (!documentFrame || connection.sent === documentFrame) return;
    connection.sent = documentFrame;
    connection.blocked = !connection.socket.write(documentFrame);
  }

  function receiveDocument(run, socket, message) {
    let updated;
    try {
      updated = verifyDocument(message, remoteChecksum);
    } catch (error) {
      run.integrityError = error.message;
      report();
      socket.destroy();
      return;
    }

    run.integrityError = undefined;
    if (updated) {
      remoteDocument = updated;
      remoteChecksum = message.digest;
      onDocument(updated);
    }
    lastSync = Date.now();
    report();
  }

  function rememberPeer(run, id, name, address) {
    if (settings.peerId === id && settings.peerName === name && settings.lastAddress === address) return true;
    try {
      persist({ ...settings, peerId: id, peerName: name, lastAddress: address });
      return true;
    } catch {
      run.error = 'Не удалось сохранить параметры сопряжения.';
      report();
      return false;
    }
  }

  function acceptHello(run, connection, message) {
    const { id, kind, protocol, name } = message;
    const { direction, expectedPeer, socket } = connection;
    if (kind !== 'hello' || protocol !== PROTOCOL) return false;
    if (!isAllowedPeerId(id) || (expectedPeer && id !== expectedPeer)) return false;

    const previous = run.active;
    const preferred = (settings.id < id) === (direction === 'out');
    // Both ends prefer the connection started by the device with the lower ID.
    if (previous && (!preferred || previous.peer.preferred)) return false;

    const peer = { name: cleanName(name) || 'Второй ПК', preferred, connectedAt: Date.now() };
    if (!rememberPeer(run, id, peer.name, socket.remoteAddress)) return false;

    connection.peer = peer;
    socket.setTimeout(0);
    run.active = connection;
    run.error = '';
    previous?.socket.destroy();
    report();
    sendLatest(run);
    return true;
  }

  function receiveFrame(run, connection, message) {
    const { socket } = connection;
    if (run !== network || !isRecord(message)) return socket.destroy();
    connection.lastRead = Date.now();
    if (!connection.peer) {
      if (!acceptHello(run, connection, message)) socket.destroy();
      return;
    }
    if (run.active !== connection || message.kind === 'ping') return;
    if (message.kind !== 'document') return socket.destroy();
    receiveDocument(run, socket, message);
  }

  function detach(run, connection) {
    run.sockets.delete(connection.socket);
    if (run !== network || run.active !== connection) return;
    run.active = null;
    run.searchStarted = Date.now();
    report();
  }

  function attach(run, socket, direction, expectedPeer) {
    if (!isCurrentPeerSocket(run, socket)) return socket.destroy();
    run.sockets.add(socket);
    const connection = { socket, direction, expectedPeer, peer: null, lastRead: Date.now() };
    socket.setNoDelay(true);
    socket.on('error', () => socket.destroy());
    socket.on('drain', () => {
      connection.blocked = false;
      if (run === network && run.active === connection) sendLatest(run);
    });
    socket.on('close', () => detach(run, connection));
    socket.setTimeout(HANDSHAKE_TIMEOUT, () => socket.destroy());
    readFrames(socket, message => receiveFrame(run, connection, message));
    socket.write(encodeFrame({ kind: 'hello', protocol: PROTOCOL, id: settings.id, name: cleanName(os.hostname()) }));
  }

  function dial(run, address, expectedPeer = settings.peerId) {
    if (run !== network || run.active || run.dialing || !permittedAddress(address)) return;
    if (run.lastDial && Date.now() - run.lastDial < Math.max(interval - 100, 100)) return;
    run.lastDial = Date.now();
    const socket = tls.connect({
      ...secureOptions, host: address, port: connectPort, checkServerIdentity() {},
      pskCallback: () => ({ identity: settings.id, psk: run.secret }),
    }, () => {
      if (!socket.authorized) return socket.destroy();
      attach(run, socket, 'out', expectedPeer);
    });
    run.dialing = socket;
    socket.setTimeout(HANDSHAKE_TIMEOUT, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.on('close', () => { if (run.dialing === socket) run.dialing = null; });
  }

  function receiveBeacon(run, buffer, { address }) {
    if (run !== network || buffer.length > MAX_BEACON) return;
    const local = isOnLink(address) || (allowLoopback && address.startsWith('127.'));
    if (!local) return;
    try {
      const peer = JSON.parse(buffer.toString('utf8'));
      if (peer?.protocol !== PROTOCOL || peer.group !== run.group) return;
      if (!isAllowedPeerId(peer.id) || settings.id >= peer.id) return;
      dial(run, address, peer.id);
    } catch {
      // Discard invalid datagrams and let later advertisements retry discovery.
    }
  }

  function closeDiscovery(run) {
    run.broadcastReady = false;
    try {
      run.discovery?.close();
    } catch {
      // A failed bind or an earlier socket error may have already closed discovery.
    }
  }

  function enableBroadcast(run, socket) {
    if (run !== network) return closeDiscovery(run);
    try {
      socket.setBroadcast(true);
      run.broadcastReady = true;
      beacon(run);
    } catch {
      // Manual dialing remains available if the network does not support broadcast.
    }
  }

  function discover(run) {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    run.discovery = socket;
    socket.on('error', () => closeDiscovery(run));
    socket.on('message', (buffer, source) => receiveBeacon(run, buffer, source));
    socket.bind(discoveryPort, '0.0.0.0', () => enableBroadcast(run, socket));
  }

  function beacon(run) {
    if (!run.broadcastReady || !run.server.listening) return;
    const payload = Buffer.from(JSON.stringify({ protocol: PROTOCOL, group: run.group, id: settings.id }));
    for (const address of broadcastAddresses()) {
      run.discovery.send(payload, discoveryPort, address, () => {});
    }
  }

  const heartbeat = encodeFrame({ kind: 'ping' });
  function tick(run) {
    if (run !== network) return;
    const active = run.active;
    if (active) {
      if (Date.now() - active.lastRead > PEER_TIMEOUT) active.socket.destroy();
      else if (!active.blocked) active.socket.write(heartbeat);
    } else {
      beacon(run);
      const addresses = [...new Set([settings.manualAddress, settings.lastAddress].filter(Boolean))];
      if (addresses.length) {
        dial(run, addresses[run.addressIndex % addresses.length]);
        run.addressIndex++;
      }
    }
    report();
  }

  function listen(run) {
    const identities = new WeakMap();
    run.server = tls.createServer({
      ...secureOptions, handshakeTimeout: HANDSHAKE_TIMEOUT,
      pskCallback: (socket, id) => {
        if (!isCurrentPeerSocket(run, socket) || !isAllowedPeerId(id)) return null;
        identities.set(socket, id);
        return run.secret;
      },
    }, socket => {
      const id = identities.get(socket);
      if (!id) return socket.destroy();
      attach(run, socket, 'in', id);
    });
    run.server.maxConnections = 6;
    run.server.on('connection', socket => {
      run.rawSockets.add(socket);
      socket.on('close', () => run.rawSockets.delete(socket));
      if (!isCurrentPeerSocket(run, socket)) socket.destroy();
    });
    run.server.on('error', () => {
      if (run !== network) return;
      run.error = 'Не удалось открыть TCP-порт ' + tcpPort + ' для синхронизации.';
      report();
    });
    run.server.listen(tcpPort, listenAddress, () => beacon(run));
  }

  function start() {
    if (!settings.key || network) return;
    const secret = Buffer.from(settings.key, 'base64url');
    const run = {
      secret, group: createHash('sha256').update(PROTOCOL).update(secret).digest('base64url').slice(0, 22),
      sockets: new Set(), rawSockets: new Set(), searchStarted: Date.now(), addressIndex: 0,
    };
    network = run;
    listen(run);
    if (discoveryEnabled) discover(run);
    run.timer = setInterval(() => tick(run), interval);
    tick(run);
  }

  function stop() {
    if (!network) return;
    const run = network;
    network = null;
    clearInterval(run.timer);
    run.dialing?.destroy();
    for (const socket of run.sockets) socket.destroy();
    for (const socket of run.rawSockets) socket.destroy();
    run.server.close();
    closeDiscovery(run);
  }

  function createInvite() {
    if (settings.key) {
      if (settings.creator && !settings.peerId) return INVITE_PREFIX + settings.key;
      throw new Error('График уже связан с другим ПК.');
    }
    persist({ ...settings, key: randomBytes(32).toString('base64url'), creator: true });
    start();
    return INVITE_PREFIX + settings.key;
  }

  function search(address) {
    if (!settings.key) throw new Error('Сначала создайте код или введите полученный код.');
    const manualAddress = readAddress(address);
    if (manualAddress && manualAddress !== settings.manualAddress) persist({ ...settings, manualAddress });
    if (network?.error && !network.server.listening && !network.active) stop();
    start();
    network.searchStarted = Date.now();
    tick(network);
    return getStatus();
  }

  function join(code, address) {
    const key = keyFromInvite(code);
    if (!key) throw new Error('Введите полный код сопряжения.');
    const manualAddress = readAddress(address);
    if (settings.key && settings.key !== key) throw new Error('Сначала отключите прежнее сопряжение.');
    if (!settings.key) persist({ ...settings, key, creator: false, manualAddress });
    return search(manualAddress);
  }

  function disconnect() {
    persist({
      id: settings.id, key: null, creator: false, peerId: null, peerName: '', manualAddress: '', lastAddress: '',
    });
    stop();
    remoteDocument = null;
    remoteChecksum = undefined;
    lastSync = undefined;
    return report();
  }

  function publish(document) {
    if (!isRecord(document)) throw new Error('Некорректные данные графика.');
    const payload = JSON.stringify(document);
    const frame = encodeFrame({ kind: 'document', version: DOCUMENT_VERSION, digest: checksum(payload), payload });
    if (!documentFrame?.equals(frame)) {
      documentFrame = frame;
      if (network) sendLatest(network);
    }
  }

  start();
  return { getStatus, createInvite, join, search, disconnect, publish, getDocument: () => remoteDocument, close: stop };
}

module.exports = { createPeerSync };
