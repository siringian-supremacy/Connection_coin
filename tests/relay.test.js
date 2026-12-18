// v3.3 serverless transport tests. No live network: WebSocket is mocked,
// relays are never contacted. Protocol rules are covered in blockchain.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWallet } from '../src/crypto.js';
import {
  Blockchain, Block, Transaction, ConnectionEvent,
  createSignedConnection, signConnection, GENESIS_TIMESTAMP,
} from '../src/blockchain.js';
import {
  RELAY_KIND, DEFAULT_RELAYS, isRelayUrl, ensureTransportKey,
  createEnvelopeEvent, verifyNostrEvent, parseEnvelope,
  connectionEnvelope, blockEnvelope, verifyConnectionSignatures,
  shouldPromptRequest, mergeRemoteBlock, prunePending, RelayClient,
} from '../src/relay.js';
import { qrMatrix } from '../src/qr.js';

let clock = GENESIS_TIMESTAMP + 60_000;
const tick = (ms = 60_000) => (clock += ms);

class MockWebSocket {
  static instances = [];
  constructor(url) {
    this.url = url; this.sent = []; this.open = false;
    MockWebSocket.instances.push(this);
  }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() { this.open = false; this.onclose?.(); }
  simulateOpen() { this.open = true; this.onopen?.(); }
  simulateEvent(event) {
    this.onmessage?.({ data: JSON.stringify(['EVENT', 'cc', event]) });
  }
}
const mockClient = (opts = {}) => {
  MockWebSocket.instances = [];
  return new RelayClient({ relays: ['wss://relay.example'], WebSocketImpl: MockWebSocket, ...opts });
};

test('default relays are well-known free public wss relays', () => {
  assert.ok(DEFAULT_RELAYS.length >= 4);
  assert.ok(DEFAULT_RELAYS.every(isRelayUrl));
  assert.ok(DEFAULT_RELAYS.includes('wss://relay.damus.io'));
  assert.equal(isRelayUrl('https://relay.example'), false);
  assert.equal(isRelayUrl('wss://'), false);
});

test('transport key is generated once and stable', async () => {
  const w = await createWallet();
  const first = ensureTransportKey(w);
  assert.match(first.publicKey, /^[0-9a-f]{64}$/);
  const second = ensureTransportKey(w);
  assert.equal(second.publicKey, first.publicKey);
});

test('envelope event: Schnorr-signed, verifies, round-trips', async () => {
  const w = await createWallet();
  const { secretKey, publicKey } = ensureTransportKey(w);
  const event = createEnvelopeEvent({ secretKey, type: 'connect-request',
    payload: { hello: 'world' }, toNostrPublicKey: publicKey, dTag: 'conn-x' });
  assert.equal(event.kind, RELAY_KIND);
  assert.equal(event.pubkey, publicKey);
  assert.ok(event.tags.some((t) => t[0] === 'p' && t[1] === publicKey));
  assert.ok(event.tags.some((t) => t[0] === 't' && t[1] === 'connection-coin'));
  assert.equal(verifyNostrEvent(event), true);
  assert.deepEqual(parseEnvelope(event).payload, { hello: 'world' });
});

test('tampered envelope fails verification (content, id, signature, kind)', async () => {
  const w = await createWallet();
  const { secretKey } = ensureTransportKey(w);
  const event = createEnvelopeEvent({ secretKey, type: 'block', payload: { block: {} } });
  assert.equal(verifyNostrEvent({ ...event, content: '{"v":1,"app":"connection-coin","type":"block","payload":{"block":{"x":1}}}' }), false);
  assert.equal(verifyNostrEvent({ ...event, id: '0'.repeat(64) }), false);
  assert.equal(verifyNostrEvent({ ...event, sig: '0'.repeat(128) }), false);
  assert.equal(verifyNostrEvent({ ...event, kind: 1 }), false);
  assert.equal(verifyNostrEvent(null), false);
  assert.equal(parseEnvelope({ content: 'not json' }), null);
  assert.equal(parseEnvelope({ content: '{"v":1,"app":"other","type":"block","payload":{}}' }), null);
});

test('half-signed connection verifies; forged half and unsigned do not', async () => {
  const [a, b, mallory] = await Promise.all([createWallet(), createWallet(), createWallet()]);
  const event = new ConnectionEvent({ a: a.address, b: b.address,
    publicKeyA: a.publicKey, publicKeyB: b.publicKey, timestamp: tick() });
  await signConnection(event, a);
  const half = await verifyConnectionSignatures(event.toJSON());
  assert.equal(half.valid, true);
  assert.deepEqual(half.signedBy, [a.address]);

  // Mallory signs claiming to be A: signature won't match A's key.
  const forged = new ConnectionEvent({ a: a.address, b: b.address,
    publicKeyA: a.publicKey, publicKeyB: b.publicKey, timestamp: tick() });
  forged.signatureA = half.event.signatureA; // replayed onto a different timestamp
  assert.equal((await verifyConnectionSignatures(forged.toJSON())).valid, false);

  const unsigned = new ConnectionEvent({ a: a.address, b: mallory.address,
    publicKeyA: a.publicKey, publicKeyB: mallory.publicKey, timestamp: tick() });
  assert.equal((await verifyConnectionSignatures(unsigned.toJSON())).valid, false);

  const full = await createSignedConnection(a, b, tick());
  const both = await verifyConnectionSignatures(full.toJSON());
  assert.equal(both.valid, true);
  assert.equal(both.signedBy.length, 2);
});

test('connection + block envelopes carry verifiable payloads', async () => {
  const [a, b] = await Promise.all([createWallet(), createWallet()]);
  ensureTransportKey(a); ensureTransportKey(b);
  const conn = await createSignedConnection(a, b, tick());
  const env = connectionEnvelope({ wallet: a, type: 'connect-done', event: conn,
    fromName: 'Amina', toNostrPublicKey: b.nostrPublicKey });
  assert.equal(verifyNostrEvent(env), true);
  const parsed = parseEnvelope(env);
  assert.equal(parsed.payload.from.address, a.address);
  assert.equal((await verifyConnectionSignatures(parsed.payload.event)).valid, true);

  const bc = new Blockchain({ difficulty: 1 });
  bc.sealBlock({ timestamp: tick() });
  const blockEnv = blockEnvelope({ wallet: a, block: bc.latestBlock });
  assert.equal(verifyNostrEvent(blockEnv), true);
  assert.equal(parseEnvelope(blockEnv).payload.block.hash, bc.latestBlock.hash);
});

test('spam guard: duplicate pair, cap and expiry', () => {
  const now = Date.now();
  const mk = (pairKey, age = 0) => ({ pairKey, fromAddress: 'CC' + 'a'.repeat(40), receivedAt: now - age });
  assert.equal(shouldPromptRequest([], mk('p1'), { now }), true);
  assert.equal(shouldPromptRequest([mk('p1')], mk('p1'), { now }), false); // duplicate
  const full = ['p1', 'p2', 'p3', 'p4', 'p5'].map((p) => mk(p));
  assert.equal(shouldPromptRequest(full, mk('p6'), { now }), false);      // cap
  assert.equal(shouldPromptRequest([], mk('p1', 8 * 24 * 3600 * 1000), { now }), false); // stale
});

test('RelayClient: queues offline, flushes on open, subscribes', async () => {
  const w = await createWallet();
  const { secretKey } = ensureTransportKey(w);
  const client = mockClient();
  client.subscribe([{ kinds: [RELAY_KIND], '#t': ['connection-coin'] }]);
  client.connect();
  const event = createEnvelopeEvent({ secretKey, type: 'block', payload: { block: {} } });
  assert.equal(client.publish(event), 0);            // offline: queued
  assert.equal(client.status().queued, 1);
  const socket = MockWebSocket.instances[0];
  socket.simulateOpen();
  assert.equal(client.status().connected, 1);
  assert.equal(client.status().queued, 0);           // flushed
  assert.ok(socket.sent.some((m) => m[0] === 'REQ'));
  assert.ok(socket.sent.some((m) => m[0] === 'EVENT' && m[1].id === event.id));
  client.close();
});

test('RelayClient: dedupes across relays, drops forged, rate-limits', async () => {
  const w = await createWallet();
  const { secretKey } = ensureTransportKey(w);
  const received = [];
  const client = mockClient({ onEvent: (env) => received.push(env),
    maxEventsPerMinute: 3 });
  client.connect();
  const socket = MockWebSocket.instances[0];
  socket.simulateOpen();
  const mk = (n) => createEnvelopeEvent({ secretKey, type: 'block',
    payload: { block: { n } }, dTag: `block-${n}` });
  const e1 = mk(1);
  socket.simulateEvent(e1);
  socket.simulateEvent(e1);                          // duplicate: ignored
  socket.simulateEvent({ ...mk(2), sig: '0'.repeat(128) }); // forged: dropped
  socket.simulateEvent(mk(3));
  socket.simulateEvent(mk(4));                       // over rate limit: dropped
  assert.equal(received.length, 2);
  assert.ok(client.status().dropped >= 2);
  client.close();
});

test('mergeRemoteBlock: merged, duplicate, fork, orphan, invalid', async () => {
  const [a, b] = await Promise.all([createWallet(), createWallet()]);
  const mine = new Blockchain({ difficulty: 1 });
  const theirs = new Blockchain({ difficulty: 1 });
  const conn = await createSignedConnection(a, b, tick());
  await theirs.addConnection(conn, { now: clock + 1000 });
  const block = theirs.sealBlock({ timestamp: clock + 1000 });

  assert.equal((await mergeRemoteBlock(mine, block.toJSON())).status, 'merged');
  assert.equal(mine.height, 1);
  assert.deepEqual(mine.connectionsOf(a.address), [b.address]);
  assert.equal((await mergeRemoteBlock(mine, block.toJSON())).status, 'duplicate');

  // Fork: a different block at height 1.
  const forkChain = new Blockchain({ difficulty: 1 });
  const forkBlock = forkChain.sealBlock({ timestamp: tick() });
  assert.equal((await mergeRemoteBlock(mine, forkBlock.toJSON())).status, 'fork');
  assert.equal(mine.height, 1); // local branch kept

  // Orphan: height 5 with unknown parent.
  const orphan = new Block({ index: 5, timestamp: tick(), previousHash: 'f'.repeat(64) }).seal(1);
  assert.equal((await mergeRemoteBlock(mine, orphan.toJSON())).status, 'orphan');

  // Invalid: forged connection-mint with no connection, properly sealed.
  const forgedChain = new Blockchain({ difficulty: 1 });
  const forged = new Block({ index: 1, timestamp: tick(),
    previousHash: forgedChain.latestBlock.hash,
    transactions: [new Transaction({ type: 'connection-mint', from: null,
      to: a.address, amount: 1000, timestamp: tick(), connectionId: 'fake' })] }).seal(1);
  const fresh = new Blockchain({ difficulty: 1 });
  const result = await mergeRemoteBlock(fresh, forged.toJSON());
  assert.equal(result.status, 'invalid');
  assert.equal(fresh.height, 0);                     // unchanged
  assert.equal(fresh.balanceOf(a.address), 0);       // forged coins rejected
});

test('prunePending drops items a merge confirmed', async () => {
  const [a, b] = await Promise.all([createWallet(), createWallet()]);
  const mine = new Blockchain({ difficulty: 1 });
  const theirs = new Blockchain({ difficulty: 1 });
  const conn = await createSignedConnection(a, b, tick());
  await mine.addConnection(conn, { now: clock + 1000 });   // pending locally
  await theirs.addConnection(conn, { now: clock + 1000 });
  const block = theirs.sealBlock({ timestamp: clock + 1000 });
  assert.equal((await mergeRemoteBlock(mine, block.toJSON())).status, 'merged');
  prunePending(mine);
  assert.equal(mine.pendingConnections.length, 0);
  assert.equal(mine.connectionsOf(a.address).length, 1);   // state replays cleanly
});

test('QR matrix: finder pattern, determinism, grows with payload', () => {
  const link = 'https://example.com/?connect=' + 'A'.repeat(220);
  const qr = qrMatrix(link);
  assert.ok(qr.size >= 41);
  // Finder pattern corners are dark.
  assert.equal(qr.isDark(0, 0), true);
  assert.equal(qr.isDark(qr.size - 1, 0), true);
  assert.equal(qr.isDark(0, qr.size - 1), true);
  const again = qrMatrix(link);
  assert.equal(again.size, qr.size);
  for (let y = 0; y < qr.size; y += 7)
    for (let x = 0; x < qr.size; x += 7)
      assert.equal(again.isDark(x, y), qr.isDark(x, y));
  assert.ok(qrMatrix('hi').size < qr.size);
});
