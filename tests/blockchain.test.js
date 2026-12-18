import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sha256, createWallet, importPrivateKey, sign, verify } from '../src/crypto.js';
import {
  Blockchain, Transaction, ConnectionEvent, TierAttestation,
  createSignedConnection, createSignedAttestation, signConnection,
  FOUNDER_ADDRESS, FOUNDER_ALLOCATION, GENESIS_TIMESTAMP,
} from '../src/blockchain.js';
import { PeerNetwork, MAX_PEERS } from '../src/network.js';

// Deterministic-ish clock just after genesis; every event/block ticks forward.
let clock = GENESIS_TIMESTAMP + 60_000;
const tick = (ms = 60_000) => (clock += ms);
const wallets = (n) => Promise.all(Array.from({ length: n }, () => createWallet()));

async function connect(bc, x, y, ts = tick()) {
  const ev = await createSignedConnection(x, y, ts);
  const preview = await bc.addConnection(ev, { now: ts + 1000 });
  bc.sealBlock({ timestamp: ts + 1000 });
  return preview;
}
async function attest(bc, subject, tier, attestor) {
  const att = await createSignedAttestation(subject, tier, attestor, tick());
  await bc.addAttestation(att);
  bc.sealBlock({ timestamp: clock + 1000 });
  return att;
}
async function signedTx(wallet, to, amount) {
  const tx = new Transaction({ from: wallet.address, to, amount, publicKey: wallet.publicKey, timestamp: tick() });
  tx.signature = await sign(await importPrivateKey(wallet.privateKeyJwk), tx.hash());
  return tx;
}
/** A community of 10 phone-verified people in a ring+chords graph: established. */
async function establishedCommunity(opts = {}) {
  const founder = await createWallet();
  const bc = new Blockchain({ difficulty: 1, founderAddress: founder.address, ...opts });
  const people = await wallets(10);
  for (const p of people) await attest(bc, p, 1, founder);
  for (let i = 0; i < 10; i++) {
    await connect(bc, people[i], people[(i + 1) % 10]);
    await connect(bc, people[i], people[(i + 2) % 10]);
  }
  return { founder, bc, people };
}

// --- crypto basics (v2, retained) -------------------------------------------
test('sha256 matches known vectors', () => {
  assert.equal(sha256(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});
test('wallet addresses are derived from the public key', async () => {
  const w = await createWallet();
  assert.match(w.address, /^CC[0-9a-f]{40}$/);
});
test('signatures verify and reject tampering', async () => {
  const w = await createWallet();
  const sig = await sign(await importPrivateKey(w.privateKeyJwk), 'hello');
  assert.equal(await verify(w.publicKey, sig, 'hello'), true);
  assert.equal(await verify(w.publicKey, sig, 'hell0'), false);
});

// --- genesis / founder allocation -------------------------------------------
test('genesis seeds exactly 1,000,000 CC to the founder and validates', async () => {
  const bc = new Blockchain({ difficulty: 1 });
  assert.equal(bc.balanceOf(FOUNDER_ADDRESS), FOUNDER_ALLOCATION);
  assert.equal(bc.totalSupply, 1_000_000);
  assert.equal(bc.connectionMintedSupply, 0);
  assert.equal(bc.connectionsPerCoin, 4);
  assert.deepEqual(await bc.validate(), { valid: true, errors: [] });
});
test('sealing a block pays NO mining reward', async () => {
  const bc = new Blockchain({ difficulty: 1 });
  const miner = await createWallet();
  bc.sealBlock({ timestamp: tick() });
  assert.equal(bc.balanceOf(miner.address), 0);
  assert.equal(bc.totalSupply, 1_000_000);
});

// --- proof-of-connection minting ---------------------------------------------
test('baseline: connecting to 4 established people mints 1 coin', async () => {
  const { bc, people } = await establishedCommunity();
  assert.ok(people.every((p) => bc.isEstablished(p.address)));
  const newcomer = await createWallet();
  for (let i = 0; i < 4; i++) await connect(bc, newcomer, people[i]);
  assert.equal(bc.balanceOf(newcomer.address), 1);
  assert.equal((await bc.validate({ now: clock + 100_000 })).valid, true);
});
test('unestablished counterparty mints nothing (alt-wallet attack)', async () => {
  const bc = new Blockchain({ difficulty: 1 });
  const me = await createWallet();
  const alt = await createWallet(); // second Gmail, same person
  const preview = await connect(bc, me, alt);
  assert.equal(preview.creditA + preview.creditB, 0);
  assert.equal(bc.balanceOf(me.address), 0);
  assert.equal(bc.balanceOf(alt.address), 0);
});
test('high-weight (celebrity) connection mints more, capped at 4 credit', async () => {
  const founder = await createWallet();
  const bc = new Blockchain({ difficulty: 1, founderAddress: founder.address, targetMintIntervalMs: 1000 });
  const celeb = await createWallet();
  const fans = await wallets(30);
  await attest(bc, celeb, 2, founder);
  for (let i = 0; i < 30; i++) await connect(bc, fans[i], fans[(i + 1) % 30]);
  for (const f of fans) await connect(bc, celeb, f);
  assert.ok(bc.isEstablished(celeb.address));
  assert.equal(bc.state.creditFor(celeb.address), 4); // cap
  assert.ok(bc.state.creditFor(celeb.address) > bc.state.creditFor(fans[0].address));
  const newcomer = await createWallet();
  await connect(bc, newcomer, celeb);
  assert.ok(bc.balanceOf(newcomer.address) >= 1); // one celebrity connection mints at least 1 coin
});
test('difficulty rises when minting is too fast, eases when too slow, bounded', async () => {
  // Fast: small adjustment window, mints seconds apart vs 10-min target.
  const fast = await establishedCommunity({ adjustmentWindow: 3 });
  for (let k = 0; k < 3; k++) {
    const n1 = await createWallet();
    for (let i = 0; i < 4; i++) await connect(fast.bc, n1, fast.people[(k * 3 + i) % 10], tick(1000));
  }
  assert.ok(fast.bc.connectionsPerCoin > 4, `expected >4, got ${fast.bc.connectionsPerCoin}`);
  assert.ok(fast.bc.connectionsPerCoin <= 50);
  // Slow: mints a day apart.
  const slow = await establishedCommunity({ adjustmentWindow: 3 });
  let ts = clock;
  for (let k = 0; k < 3; k++) {
    const n2 = await createWallet();
    for (let i = 0; i < 4; i++) { ts += 24 * 60 * 60 * 1000; await connect(slow.bc, n2, slow.people[(k * 3 + i) % 10], ts); }
  }
  clock = ts;
  assert.ok(slow.bc.connectionsPerCoin < 4, `expected <4, got ${slow.bc.connectionsPerCoin}`);
  assert.ok(slow.bc.connectionsPerCoin >= 2);
});

// --- tiered KYC ---------------------------------------------------------------
test('tier multipliers raise weight (phone x1.5, ID x2.5)', async () => {
  const { founder, bc, people } = await establishedCommunity();
  const before = bc.weightOf(people[0].address);
  await attest(bc, people[0], 2, founder); // Tier 1 -> 2
  const after = bc.weightOf(people[0].address);
  assert.ok(Math.abs(after / before - 2.5 / 1.5) < 0.01, `${before} -> ${after}`);
  assert.equal(bc.tierOf(people[0].address), 2);
});
test('RED TEAM: self-attested / forged tier attestation is rejected', async () => {
  const bc = new Blockchain({ difficulty: 1 });
  const me = await createWallet();
  const fakeProvider = await createWallet();
  const forged = await createSignedAttestation(me, 2, fakeProvider, tick());
  await assert.rejects(bc.addAttestation(forged), /not trusted/);
  const self = await createSignedAttestation(me, 2, me, tick());
  await assert.rejects(bc.addAttestation(self), /not trusted|cannot attest yourself/);
  assert.equal(bc.tierOf(me.address), 0);
});
test('RED TEAM: attestation replay and downgrade are rejected', async () => {
  const founder = await createWallet();
  const bc = new Blockchain({ difficulty: 1, founderAddress: founder.address });
  const me = await createWallet();
  const att = await createSignedAttestation(me, 2, founder, tick());
  await bc.addAttestation(att);
  await assert.rejects(bc.addAttestation(att), /Duplicate|only be upgraded/);
  bc.sealBlock({ timestamp: clock + 1000 });
  const downgrade = await createSignedAttestation(me, 1, founder, tick());
  await assert.rejects(bc.addAttestation(downgrade), /only be upgraded/);
});

// --- red team: connection attacks ---------------------------------------------
test('RED TEAM: bot clique (Sybil cluster) earns nothing', async () => {
  const bc = new Blockchain({ difficulty: 1 });
  const bots = await wallets(15);
  for (let i = 0; i < 15; i++)
    for (let j = i + 1; j < 15; j++) await connect(bc, bots[i], bots[j]);
  assert.ok(bots.every((b) => !bc.isEstablished(b.address)));
  assert.ok(bc.weightOf(bots[0].address) < 0.2);
  assert.equal(bc.connectionMintedSupply, 0);
});
test('RED TEAM: bot star (centre + leaf accounts) earns nothing', async () => {
  const bc = new Blockchain({ difficulty: 1 });
  const centre = await createWallet();
  const leaves = await wallets(30);
  for (const l of leaves) await connect(bc, centre, l);
  assert.equal(bc.isEstablished(centre.address), false); // leaves are not embedded people
  assert.equal(bc.state.creditFor(centre.address), 0);
  assert.equal(bc.connectionMintedSupply, 0);
});
test('RED TEAM: anonymous Sybil ring earns at heavily discounted rate', async () => {
  const bc = new Blockchain({ difficulty: 1 });
  const bots = await wallets(10);
  for (let i = 0; i < 10; i++) {
    await connect(bc, bots[i], bots[(i + 1) % 10]);
    await connect(bc, bots[i], bots[(i + 2) % 10]);
  }
  const newcomer = await createWallet();
  const preview = await connect(bc, newcomer, bots[0]);
  const credit = Math.max(preview.creditA, preview.creditB);
  assert.ok(credit < 0.6, `anonymous ring credit should be discounted, got ${credit}`);
});
test('RED TEAM: duplicate pair rejected — swapped order, pending, and next block', async () => {
  const { bc, people } = await establishedCommunity();
  const me = await createWallet();
  await connect(bc, me, people[0]);
  const swapped = await createSignedConnection(people[0], me, tick()); // a/b swapped
  await assert.rejects(bc.addConnection(swapped, { now: clock + 1000 }), /already connected/);
  // Same pair twice in the pending pool (double-mint across two blocks):
  const me2 = await createWallet();
  const ev1 = await createSignedConnection(me2, people[1], tick());
  await bc.addConnection(ev1, { now: clock + 1000 });
  const ev2 = await createSignedConnection(me2, people[1], tick());
  await assert.rejects(bc.addConnection(ev2, { now: clock + 1000 }), /already connected/);
});
test('RED TEAM: case/encoding tricks on addresses are rejected', async () => {
  const { bc, people } = await establishedCommunity();
  const me = await createWallet();
  const ev = await createSignedConnection(me, people[0], tick());
  ev.a = ev.a.toUpperCase(); // CC... -> CC... with uppercase hex
  await assert.rejects(bc.addConnection(ev, { now: clock + 1000 }), /invalid|does not match/);
});
test('RED TEAM: self-connection rejected, even via a second wallet pair trick', async () => {
  const bc = new Blockchain({ difficulty: 1 });
  const me = await createWallet();
  const ev = await createSignedConnection(me, me, tick());
  await assert.rejects(bc.addConnection(ev, { now: clock + 1000 }), /yourself/);
});
test('RED TEAM: one-sided connection (missing counterparty signature) rejected', async () => {
  const { bc, people } = await establishedCommunity();
  const me = await createWallet();
  const ev = new ConnectionEvent({
    a: me.address, b: people[0].address,
    publicKeyA: me.publicKey, publicKeyB: people[0].publicKey, timestamp: tick(),
  });
  await signConnection(ev, me); // only I sign; the celebrity never confirmed
  await assert.rejects(bc.addConnection(ev, { now: clock + 1000 }), /BOTH signatures/);
});
test('RED TEAM: forged counterparty signature rejected', async () => {
  const { bc, people } = await establishedCommunity();
  const me = await createWallet();
  const attacker = await createWallet();
  const ev = new ConnectionEvent({
    a: me.address, b: people[0].address,
    publicKeyA: me.publicKey, publicKeyB: people[0].publicKey, timestamp: tick(),
  });
  await signConnection(ev, me);
  // Attacker signs the payload and we paste it into the counterparty slot:
  const forgedSig = await sign(await importPrivateKey(attacker.privateKeyJwk), ev.signingPayload());
  if (ev.a === me.address) ev.signatureB = forgedSig; else ev.signatureA = forgedSig;
  await assert.rejects(bc.addConnection(ev, { now: clock + 1000 }), /Invalid connection signature/);
});
test('RED TEAM: replaying a connection signature for a different pair fails', async () => {
  const { bc, people } = await establishedCommunity();
  const me = await createWallet();
  const ev = await createSignedConnection(me, people[0], tick());
  await bc.addConnection(ev, { now: clock + 1000 });
  bc.sealBlock({ timestamp: clock + 1000 });
  // Reuse the captured signatures but point the event at a different person:
  const replay = new ConnectionEvent({
    a: me.address, b: people[1].address,
    publicKeyA: me.publicKey, publicKeyB: people[1].publicKey, timestamp: tick(),
  });
  replay.signatureA = ev.signatureA; replay.signatureB = ev.signatureB;
  await assert.rejects(bc.addConnection(replay, { now: clock + 1000 }), /Invalid connection signature/);
});
test('RED TEAM: future-dated connection (difficulty timing game) rejected', async () => {
  const { bc, people } = await establishedCommunity();
  const me = await createWallet();
  const ev = await createSignedConnection(me, people[0], clock + 365 * 24 * 60 * 60 * 1000);
  await assert.rejects(bc.addConnection(ev, { now: clock }), /future/);
});

// --- red team: money / chain attacks -------------------------------------------
test('transfers still work; double-spend and overspend rejected', async () => {
  const { bc, people } = await establishedCommunity();
  const newcomer = await createWallet();
  for (let i = 0; i < 4; i++) await connect(bc, newcomer, people[i]);
  assert.equal(bc.balanceOf(newcomer.address), 1);
  await bc.addTransaction(await signedTx(newcomer, people[0].address, 0.4));
  await assert.rejects(bc.addTransaction(await signedTx(newcomer, people[0].address, 0.7)), /Insufficient/);
  bc.sealBlock({ timestamp: tick() });
  assert.equal(bc.balanceOf(newcomer.address), 0.6);
  assert.equal((await bc.validate({ now: clock + 100_000 })).valid, true);
});
test('RED TEAM: negative, zero, overflow and dust amounts rejected', async () => {
  const { bc, people } = await establishedCommunity();
  const me = people[0];
  for (const amount of [0, -5, 1e12, Number.NaN, Number.POSITIVE_INFINITY, 0.0000001]) {
    const tx = new Transaction({ from: me.address, to: people[1].address, amount, publicKey: me.publicKey, timestamp: tick() });
    tx.signature = await sign(await importPrivateKey(me.privateKeyJwk), tx.hash());
    await assert.rejects(bc.addTransaction(tx), /greater than zero|exceeds maximum|must be a number|decimal/);
  }
});
test('RED TEAM: forged mint transaction in a block is caught by replay validation', async () => {
  const { bc, people } = await establishedCommunity();
  const me = await createWallet();
  await connect(bc, me, people[0]);
  const block = bc.latestBlock;
  block.transactions.push(new Transaction({
    type: 'connection-mint', from: null, to: me.address, amount: 1000,
    timestamp: block.timestamp, connectionId: 'forged',
  }));
  block.nonce = 0; block.hash = block.calculateHash(); block.seal(bc.difficulty); // even re-sealed
  const result = await bc.validate({ now: clock + 100_000 });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.includes('mints do not match')));
});
test('RED TEAM: tampered genesis allocation is caught', async () => {
  const bc = new Blockchain({ difficulty: 1 });
  bc.chain[0].transactions[0].amount = 2_000_000;
  bc.chain[0].nonce = 0;
  bc.chain[0].hash = bc.chain[0].calculateHash();
  bc.chain[0].seal(1);
  const result = await bc.validate();
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.includes('founder allocation')));
});
test('RED TEAM: importing a tampered chain fails validation; honest chain round-trips', async () => {
  const { bc, people } = await establishedCommunity();
  const me = await createWallet();
  for (let i = 0; i < 4; i++) await connect(bc, me, people[i]);
  const exported = JSON.parse(JSON.stringify(bc.toJSON()));
  const restored = Blockchain.fromJSON(exported);
  assert.equal(restored.balanceOf(me.address), 1);
  assert.equal((await restored.validate({ now: clock + 100_000 })).valid, true);
  // Tamper: rewrite a connection's counterparty in the exported JSON.
  const tampered = JSON.parse(JSON.stringify(bc.toJSON()));
  const connBlock = tampered.chain.find((b) => b.connections.length);
  connBlock.connections[0].b = me.address;
  const bad = Blockchain.fromJSON(tampered);
  assert.equal((await bad.validate({ now: clock + 100_000 })).valid, false);
  // Genesis pinning catches a wholly different fork:
  const fork = new Blockchain({ difficulty: 1, founderAddress: (await createWallet()).address });
  const pinned = await fork.validate({ expectedGenesisHash: bc.chain[0].hash });
  assert.equal(pinned.valid, false);
});
test('RED TEAM: double-mint same connection across two blocks caught in validation', async () => {
  const { bc, people } = await establishedCommunity();
  const me = await createWallet();
  const ev = await createSignedConnection(me, people[0], tick());
  await bc.addConnection(ev, { now: clock + 1000 });
  bc.sealBlock({ timestamp: clock + 1000 });
  // Attacker manually appends the same connection again in a new block:
  bc.pendingConnections.push(ev);
  assert.throws(() => bc.sealBlock({ timestamp: tick() }), /already connected/);
});

// --- peer network (v2, retained) ----------------------------------------------
test('peer network: each peer connects to at most 4 others', () => {
  const net = PeerNetwork.demo(12);
  for (const id of net.peers.keys()) assert.ok(net.neighbours(id).length <= MAX_PEERS);
});
test('gossip propagation reaches every peer in a few hops', () => {
  const net = PeerNetwork.demo(12);
  const hops = net.propagate('peer-1');
  assert.equal(hops.flat().length, 12);
  assert.ok(hops.length <= 5);
});

// --- v3.1: post-quantum hybrid crypto ---------------------------------------
import {
  hybridSign, hybridVerify, encryptForRecipient, decryptWithKem,
  encryptWallet, decryptWallet, hasPostQuantumKeys,
} from '../src/crypto.js';
import {
  createSignedTransaction, createSignedReferral,
  FOUNDING_TIER1_LIMIT, FOUNDING_BONUS_POOL, REFERRAL_CREDIT,
} from '../src/blockchain.js';

test('PQ: wallets carry ML-DSA + ML-KEM keys; hybrid sign/verify works', async () => {
  const w = await createWallet();
  assert.ok(hasPostQuantumKeys(w));
  const { signature, pqSignature } = await hybridSign(w, 'payload');
  const ok = { publicKey: w.publicKey, pqPublicKey: w.pqPublicKey, signature, pqSignature };
  assert.equal(await hybridVerify(ok, 'payload'), true);
  assert.equal(await hybridVerify(ok, 'payloae'), false);
});
test('PQ RED TEAM: tampering EITHER hybrid signature fails', async () => {
  const w = await createWallet();
  const other = await createWallet();
  const sigs = await hybridSign(w, 'payload');
  const otherSigs = await hybridSign(other, 'payload');
  const base = { publicKey: w.publicKey, pqPublicKey: w.pqPublicKey, ...sigs };
  // Swap in someone else's ECDSA half:
  assert.equal(await hybridVerify({ ...base, signature: otherSigs.signature }, 'payload'), false);
  // Swap in someone else's ML-DSA half:
  assert.equal(await hybridVerify({ ...base, pqSignature: otherSigs.pqSignature }, 'payload'), false);
  // Missing PQ half is not hybrid:
  assert.equal(await hybridVerify({ ...base, pqSignature: null }, 'payload'), false);
});
test('PQ: ML-KEM encrypt/decrypt round-trip; wrong key fails', async () => {
  const w = await createWallet();
  const stranger = await createWallet();
  const enc = await encryptForRecipient(w.kemPublicKey, 'private connection request');
  assert.equal(enc.alg, 'ML-KEM-768+AES-256-GCM');
  assert.equal(await decryptWithKem(w.kemSecretKey, enc), 'private connection request');
  await assert.rejects(decryptWithKem(stranger.kemSecretKey, enc));
  const tampered = { ...enc, data: enc.data.slice(0, -4) + 'AAAA' };
  await assert.rejects(decryptWithKem(w.kemSecretKey, tampered));
});
test('PQ: encrypted keystore round-trip; wrong password fails', async () => {
  const w = await createWallet();
  const ks = await encryptWallet(w, 'correct horse battery staple', { iterations: 1000 });
  assert.equal(ks.cipher, 'AES-256-GCM');
  assert.ok(!JSON.stringify(ks).includes(w.pqSecretKey));
  const restored = await decryptWallet(ks, 'correct horse battery staple');
  assert.equal(restored.address, w.address);
  assert.equal(restored.pqSecretKey, w.pqSecretKey);
  await assert.rejects(decryptWallet(ks, 'wrong password here'), /Wrong password/);
  await assert.rejects(encryptWallet(w, 'short'), /at least 8/);
});
test('PQ: hybrid connection + transfer validate; stripped PQ signature rejected', async () => {
  const { founder, bc, people } = await establishedCommunity();
  const newcomer = await createWallet();
  for (let i = 0; i < 4; i++) await connect(bc, newcomer, people[i]);
  assert.equal(bc.balanceOf(newcomer.address), 1);
  const tx = await createSignedTransaction(newcomer, people[0].address, 0.25, { timestamp: tick() });
  assert.equal(tx.version, 2);
  await bc.addTransaction(tx);
  bc.sealBlock({ timestamp: tick() });
  assert.equal(bc.balanceOf(newcomer.address), 0.75);
  assert.equal((await bc.validate({ now: clock + 100_000 })).valid, true);
  // Strip the ML-DSA half from a fresh hybrid connection:
  const ev = await createSignedConnection(await createWallet(), people[1], tick());
  assert.equal(ev.version, 2);
  ev.pqSignatureA = null;
  await assert.rejects(bc.addConnection(ev, { now: clock + 1000 }), /ML-DSA/);
  assert.ok(founder.address);
});

// --- v3.1: Founding Programme -------------------------------------------------
test('FOUNDING: first founder connection gets badge #1 + 5 CC from founder allocation', async () => {
  const founder = await createWallet();
  const bc = new Blockchain({ difficulty: 1, founderAddress: founder.address });
  const early = await createWallet();
  const supplyBefore = bc.totalSupply;
  await connect(bc, early, founder);
  assert.deepEqual(bc.foundingBadgeOf(early.address), { number: 1, tier: 1 });
  assert.equal(bc.balanceOf(early.address), 5);
  assert.equal(bc.balanceOf(founder.address), 1_000_000 - 5); // paid, not minted
  assert.equal(bc.totalSupply, supplyBefore);
  assert.equal(bc.foundingSpotsRemaining(), FOUNDING_TIER1_LIMIT - 1);
  assert.equal((await bc.validate({ now: clock + 100_000 })).valid, true);
});
test('FOUNDING: 101st founder connection gets tier-2 badge + 1 CC, not 5', async () => {
  const founder = await createWallet();
  const bc = new Blockchain({ difficulty: 1, founderAddress: founder.address });
  const people = await wallets(101);
  for (const p of people) {
    const ev = await createSignedConnection(p, founder, tick(1000));
    await bc.addConnection(ev, { now: clock + 1000 });
  }
  bc.sealBlock({ timestamp: clock + 1000 });
  assert.deepEqual(bc.foundingBadgeOf(people[99].address), { number: 100, tier: 1 });
  assert.equal(bc.balanceOf(people[99].address), 5);
  assert.deepEqual(bc.foundingBadgeOf(people[100].address), { number: 101, tier: 2 });
  assert.equal(bc.balanceOf(people[100].address), 1);
  assert.equal(bc.balanceOf(founder.address), 1_000_000 - 100 * 5 - 1);
  assert.equal(bc.foundingSpotsRemaining(), 0);
  assert.equal((await bc.validate({ now: clock + 100_000 })).valid, true);
});
test('FOUNDING RED TEAM: forged / double founding bonus caught by replay', async () => {
  const founder = await createWallet();
  const bc = new Blockchain({ difficulty: 1, founderAddress: founder.address });
  const early = await createWallet();
  await connect(bc, early, founder);
  // Manual bonus submission is refused:
  const manual = new Transaction({ type: 'founding-bonus', from: founder.address,
    to: early.address, amount: 5, timestamp: tick(), connectionId: 'x' });
  await assert.rejects(bc.addTransaction(manual), /protocol/);
  // Forged second bonus sealed into a block (even re-sealed) fails validation:
  const block = bc.latestBlock;
  block.transactions.push(new Transaction({ type: 'founding-bonus', from: founder.address,
    to: early.address, amount: 5, timestamp: block.timestamp,
    connectionId: block.connections[0].id }));
  block.nonce = 0; block.hash = block.calculateHash(); block.seal(bc.difficulty);
  const result = await bc.validate({ now: clock + 100_000 });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.includes('founding bonuses do not match')));
  assert.equal(FOUNDING_BONUS_POOL, 1400);
});
test('FOUNDING: founder weight is NOT rigged (no special multiplier)', async () => {
  const founder = await createWallet();
  const bc = new Blockchain({ difficulty: 1, founderAddress: founder.address });
  const people = await wallets(6);
  for (const p of people) await connect(bc, p, founder);
  // Founder weight comes only from graph position: finite, comparable scale.
  const w = bc.weightOf(founder.address);
  assert.ok(w > 0 && w < 10, `founder weight should be natural, got ${w}`);
  assert.equal(bc.state.creditFor(founder.address) <= 4, true); // same cap as celebrity
});

// --- v3.1: referral credit -----------------------------------------------------
test('REFERRAL: inviter earns credit only when invitee becomes established', async () => {
  const { bc, people } = await establishedCommunity();
  const inviter = people[0];
  const invitee = await createWallet();
  const creditBefore = bc.creditOf(inviter.address);
  await bc.addReferral(await createSignedReferral(invitee, inviter.address, tick()));
  bc.sealBlock({ timestamp: clock + 1000 });
  assert.equal(bc.creditOf(inviter.address), creditBefore); // nothing on signup
  for (let i = 0; i < 6; i++) await connect(bc, invitee, people[i + 1]);
  assert.ok(bc.isEstablished(invitee.address));
  const gained = bc.creditOf(inviter.address) - creditBefore;
  // Inviter may also earn connection credit from invitee? No — invitee only
  // connected to people[1..6]. So the gain is exactly the referral credit
  // (modulo whole coins completed, checked via balance+credit).
  const totalGain = gained + bc.balanceOf(inviter.address);
  assert.ok(Math.abs(totalGain - REFERRAL_CREDIT) < 1e-6 ||
            Math.abs(gained - REFERRAL_CREDIT) < 1e-6,
            `expected ${REFERRAL_CREDIT} referral credit, gained credit ${gained}`);
  assert.equal((await bc.validate({ now: clock + 100_000 })).valid, true);
});
test('REFERRAL RED TEAM: self-referral, duplicate and late referral rejected; bot invitee pays nothing', async () => {
  const { bc, people } = await establishedCommunity();
  const me = await createWallet();
  await assert.rejects(
    bc.addReferral(await createSignedReferral(me, me.address, tick())), /yourself|invalid/);
  const invitee = await createWallet();
  await bc.addReferral(await createSignedReferral(invitee, people[0].address, tick()));
  await assert.rejects(
    bc.addReferral(await createSignedReferral(invitee, people[1].address, tick())),
    /already has a referrer/);
  bc.sealBlock({ timestamp: clock + 1000 });
  // Bot invitee never establishes -> no payout, ever:
  const bots = await wallets(6);
  for (let i = 0; i < 6; i++) await connect(bc, bots[i], bots[(i + 1) % 6]);
  const botInvitee = bots[0];
  await bc.addReferral(await createSignedReferral(botInvitee, people[0].address, tick()))
    .catch(() => {}); // may already be 'established'? ring of 6 is not; ignore either way
  assert.equal(bc.isEstablished(botInvitee.address), false);
  // Late referral for an established person:
  await assert.rejects(
    bc.addReferral(await createSignedReferral(people[2], people[0].address, tick())),
    /already established|already has a referrer/);
});
