const test = require('node:test');
const assert = require('node:assert/strict');
const { promises: fs } = require('node:fs');
const { createServer } = require('node:net');
const { createSocket } = require('node:dgram');
const { connect } = require('node:tls');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const path = require('node:path');
const os = require('node:os');
const { inviteFromKey, keyFromInvite } = require('../electron/invite-code.cjs');
const { createPeerSync } = require('../electron/peer-sync.cjs');

async function unusedPorts(count) {
  const servers = Array.from({ length: count }, () => createServer());
  try {
    await Promise.all(servers.map(server => once(server.listen(0, '127.0.0.1'), 'listening')));
    return servers.map(server => server.address().port);
  } finally {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  }
}

async function waitFor(predicate, message) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(20);
  }
  assert.ok(predicate(), message);
}

async function unusedDiscoveryPort() {
  const socket = createSocket('udp4');
  socket.bind(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  return port;
}

test('compact codes tolerate formatting and ambiguous characters and reject an incorrect check character', () => {
  const expectedKey = 'REMxMDEyMzQ1Njc4OUFCQ0RFRkdISktNecqsgsqyfag';
  const invite = 'DC101-23456-789AB-CDEFG-HJKMS';
  assert.equal(inviteFromKey(expectedKey), invite);
  assert.equal(keyFromInvite(invite), expectedKey);
  // The shortened form may also start with DC1- when regrouped manually.
  assert.equal(keyFromInvite(' \tDC1-ol23456789abcdefghjkmS\r\n'), expectedKey);
  assert.equal(keyFromInvite(invite.slice(0, -1) + '0'), null);
  assert.equal(keyFromInvite(invite.replace('S', 'ſ')), null);

  const oldKey = Buffer.alloc(32, 255).toString('base64url');
  assert.equal(inviteFromKey(oldKey), 'DC1-' + oldKey);
  assert.equal(keyFromInvite(' DC1-' + oldKey + '\t'), oldKey);
});

test('paired peers reconnect after both processes restart without another join or search', async t => {
  const temp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temp, 'dc-duty-peers-'));
  const [portA, portB, portOther] = await unusedPorts(3);
  const services = [];
  t.after(async () => {
    for (const service of services) service.close();
    assert.equal(path.dirname(await fs.realpath(root)), temp);
    await fs.rm(root, { recursive: true, force: true });
  });
  function peer(name, tcpPort, connectPort) {
    const service = createPeerSync({
      directory: path.join(root, name),
      tcpPort,
      connectPort,
      listenAddress: '127.0.0.1',
      discoveryEnabled: false,
      allowLoopback: true,
      interval: 125,
    });
    services.push(service);
    return service;
  }

  let first = peer('first', portA, portB);
  const second = peer('second', portB, portA);
  const other = peer('other', portOther, portA);
  const initialA = { changes: ['смена 5-го'] };
  const initialB = { changes: ['смена 6-го'] };
  first.publish(initialA);
  second.publish(initialB);
  assert.equal(first.getStatus().state, 'idle');
  const invite = first.createInvite();
  assert.match(invite, /^(?:[0-9A-HJKMNP-TV-Z]{5}-){4}[0-9A-HJKMNP-TV-Z]{5}$/);
  assert.equal(first.createInvite(), invite);
  assert.throws(() => second.join(invite.slice(0, -1)), /Проверьте код сопряжения/);
  assert.equal(second.getStatus().paired, false);
  assert.throws(() => second.join(invite, '203.0.113.1'), /локальный IPv4/);

  other.join('DC1-' + randomBytes(32).toString('base64url'), '127.0.0.1');
  await delay(350);
  assert.equal(first.getDocument(), null);
  assert.equal(other.getDocument(), null);
  assert.notEqual(other.getStatus().state, 'connected');
  other.close();

  first.close();
  first = peer('first', portA, portB);
  first.publish(initialA);
  assert.equal(first.createInvite(), invite);
  second.join(invite.toLowerCase().replaceAll('-', ' '), '127.0.0.1');
  await waitFor(() => first.getDocument() && second.getDocument(), 'both peers receive a document');
  assert.deepEqual(first.getDocument(), initialB);
  assert.deepEqual(second.getDocument(), initialA);
  assert.equal(first.getStatus().state, 'connected');
  assert.equal(second.getStatus().state, 'connected');
  assert.throws(() => first.createInvite(), /уже связан/);

  const firstProfile = path.join(root, 'first', 'duty-peers.json');
  const secondProfile = path.join(root, 'second', 'duty-peers.json');
  const savedPair = await Promise.all([fs.readFile(firstProfile, 'utf8'), fs.readFile(secondProfile, 'utf8')]);
  second.close();
  await waitFor(() => first.getStatus().state !== 'connected', 'online peer detects shutdown');
  assert.equal(first.getStatus().paired, true);
  const updatedA = { changes: [...initialA.changes, 'смена 7-го'] };
  const updatedB = { changes: [...initialB.changes, 'смена 8-го'] };
  first.close();
  const restartedA = peer('first', portA, portB);
  restartedA.publish(updatedA);
  assert.equal(restartedA.getStatus().paired, true);
  assert.equal(restartedA.getDocument(), null);
  const restartedB = peer('second', portB, portA);
  restartedB.publish(updatedB);
  await waitFor(() => restartedA.getDocument() && restartedB.getDocument(), 'persisted pairing reconnects and sends offline changes');
  assert.deepEqual(restartedA.getDocument(), updatedB);
  assert.deepEqual(restartedB.getDocument(), updatedA);
  assert.ok(restartedA.getStatus().lastSync);
  assert.deepEqual(await Promise.all([fs.readFile(firstProfile, 'utf8'), fs.readFile(secondProfile, 'utf8')]), savedPair);
  restartedB.disconnect();
  assert.equal(restartedB.getStatus().state, 'idle');
  assert.equal(restartedB.getDocument(), null);
});

test('a same-link discovery announcement starts the authenticated exchange', async t => {
  const temp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temp, 'dc-duty-discovery-'));
  const [portA, portB] = await unusedPorts(2);
  const [discoveryA, discoveryB] = await Promise.all([unusedDiscoveryPort(), unusedDiscoveryPort()]);
  const beaconSocket = createSocket('udp4');
  const first = createPeerSync({
    directory: path.join(root, 'first'), tcpPort: portA, connectPort: portB,
    discoveryPort: discoveryA, listenAddress: '127.0.0.1', allowLoopback: true, interval: 125,
  });
  const second = createPeerSync({
    directory: path.join(root, 'second'), tcpPort: portB, connectPort: portA,
    discoveryPort: discoveryB, listenAddress: '127.0.0.1', allowLoopback: true, interval: 125,
  });
  t.after(async () => {
    first.close();
    second.close();
    beaconSocket.close();
    assert.equal(path.dirname(await fs.realpath(root)), temp);
    await fs.rm(root, { recursive: true, force: true });
  });
  first.publish({ shifts: 1 });
  second.publish({ shifts: 2 });
  const invite = first.createInvite();
  second.join(invite);
  const readSettings = async name => JSON.parse(await fs.readFile(path.join(root, name, 'duty-peers.json'), 'utf8'));
  const [{ id: idA, key }, { id: idB }] = await Promise.all([readSettings('first'), readSettings('second')]);
  // The receiving peer has no configured address or previous connection.
  const id = idA < idB ? idB : idA;
  const listenPort = idA < idB ? discoveryA : discoveryB;
  const protocol = 'dc-duty-sync-1';
  const group = createHash('sha256').update(protocol).update(Buffer.from(key, 'base64url')).digest('base64url').slice(0, 22);
  for (let attempt = 0; attempt < 20 && !first.getDocument(); attempt++) {
    beaconSocket.send(JSON.stringify({ protocol, group, id }), listenPort, '127.0.0.1');
    await delay(50);
  }
  await waitFor(() => first.getDocument() && second.getDocument(), 'discovery connects both peers');
  assert.deepEqual(first.getDocument(), { shifts: 2 });
  assert.deepEqual(second.getDocument(), { shifts: 1 });
});

test('unreadable pairing settings leave offline editing available and keep the original file', async t => {
  const temp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temp, 'dc-duty-unreadable-'));
  const file = path.join(root, 'duty-peers.json');
  const damaged = '{incomplete settings';
  await fs.writeFile(file, damaged);
  const peer = createPeerSync({ directory: root, discoveryEnabled: false });
  t.after(async () => {
    peer.close();
    assert.equal(path.dirname(await fs.realpath(root)), temp);
    await fs.rm(root, { recursive: true, force: true });
  });
  assert.equal(peer.getStatus().state, 'error');
  assert.equal(peer.getStatus().paired, false);
  assert.match(peer.getStatus().message, /График доступен локально/);
  assert.doesNotThrow(() => peer.publish({ shifts: 1 }));
  assert.throws(() => peer.createInvite(), /прочитать параметры сопряжения/);
  assert.equal(await fs.readFile(file, 'utf8'), damaged);
});

test('a corrupt authenticated snapshot leaves the last verified document and pairing intact', { timeout: 10000 }, async t => {
  const temp = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(temp, 'dc-duty-integrity-'));
  const [port, inactivePort] = await unusedPorts(2);
  const received = [];
  const sockets = [];
  const service = createPeerSync({
    directory: root, tcpPort: port, connectPort: inactivePort, listenAddress: '127.0.0.1',
    discoveryEnabled: false, allowLoopback: true, interval: 125,
    onDocument: document => received.push(document),
  });
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    service.close();
    assert.equal(path.dirname(await fs.realpath(root)), temp);
    await fs.rm(root, { recursive: true, force: true });
  });
  const settings = path.join(root, 'duty-peers.json');
  service.createInvite();
  const { key } = JSON.parse(await fs.readFile(settings, 'utf8'));
  const secret = Buffer.from(key, 'base64url');
  const id = randomUUID();
  function write(socket, data) {
    socket.write(JSON.stringify(data) + '\n');
  }
  async function connectPeer() {
    const socket = connect({
      host: '127.0.0.1', port,
      minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2',
      ciphers: 'ECDHE-PSK-CHACHA20-POLY1305',
      checkServerIdentity() {},
      pskCallback: () => ({ identity: id, psk: secret }),
    });
    sockets.push(socket);
    socket.setTimeout(5000, () => socket.destroy());
    await once(socket, 'secureConnect');
    socket.on('error', () => socket.destroy());
    socket.resume();
    assert.equal(socket.authorized, true);
    write(socket, { kind: 'hello', protocol: 'dc-duty-sync-1', id, name: 'Проверочный ПК' });
    return socket;
  }
  function frame(document) {
    const payload = JSON.stringify(document);
    return { kind: 'document', version: 1, digest: createHash('sha256').update(payload).digest('hex'), payload };
  }

  const socket = await connectPeer();
  const original = { shifts: ['смена 5-го'] };
  write(socket, frame(original));
  await waitFor(() => received.length === 1, 'verified snapshot reaches the application');
  const verifiedAt = service.getStatus().lastSync;
  const savedSettings = await fs.readFile(settings, 'utf8');

  const bad = { ...frame({ shifts: ['смена 6-го'] }), payload: JSON.stringify({ shifts: ['повреждённые данные'] }) };
  const disconnected = once(socket, 'close');
  write(socket, bad);
  await waitFor(() => service.getStatus().state === 'error', 'checksum failure is reported');
  assert.match(service.getStatus().message, /SHA-256/);
  assert.deepEqual(received, [original]);
  assert.deepEqual(service.getDocument(), original);
  assert.equal(service.getStatus().lastSync, verifiedAt);
  assert.equal(service.getStatus().paired, true);
  await disconnected;
  assert.equal(await fs.readFile(settings, 'utf8'), savedSettings);

  const restarted = await connectPeer();
  write(restarted, frame(original));
  await waitFor(() => service.getStatus().state === 'connected', 'verified exchange clears the checksum error');
  assert.deepEqual(received, [original]);
  const updated = { shifts: ['смена 5-го', 'смена 6-го'] };
  write(restarted, frame(updated));
  write(restarted, frame(updated));
  await waitFor(() => received.length >= 2, 'new verified snapshot reaches the application');
  assert.deepEqual(received, [original, updated]);
});
