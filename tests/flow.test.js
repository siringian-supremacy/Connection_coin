// v3.4 flow + privacy tests: encrypted relay payloads, automated JSON core,
// seamless newcomer flow, offline link fallback, already-connected state.
// No live network — envelopes are handed over directly (mock transport).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWallet } from '../src/crypto.js';
import { Blockchain, GENESIS_TIMESTAMP } from '../src/blockchain.js';
import {
  ensureTransportKey, connectionEnvelope, blockEnvelope, decryptEnvelope,
  mergeRemoteBlock,
} from '../src/relay.js';
import {
  buildConnectInvite, parseConnectInvite, connectLink,
  encodeLinkPayload, decodeLinkPayload, inviteState, prepareAccept,
  parseAcceptPayload, buildDonePayload, parseDonePayload,
  completeAccept, adoptDoneConnection,
} from '../src/flow.js';
import { qrMatrix } from '../src/qr.js';

let clock = GENESIS_TIMESTAMP + 60_000;
const tick = (ms = 60_000) => (clock += ms);
const chainFor = (founder) =>
  new Blockchain({ difficulty: 1, founderAddress: founder.address });

test('newcomer end-to-end: link → create account → encrypted accept → founding + referral', async () => {
  const founder = await createWallet();
  ensureTransportKey(founder);
  const founderChain = chainFor(founder);

  // Inviter shares a connect link (carries ML-KEM key + invite code).
  const invitePayload = buildConnectInvite(
    { wallet: founder, name: 'Edward', inviteNonce: 'nonce-1' });
  const link = connectLink('https://example.com/', invitePayload);
  const parsed = parseConnectInvite(
    decodeLinkPayload(new URL(link).searchParams.get('connect')));
  assert.equal(parsed.address, founder.address);
  assert.equal(parsed.name, 'Edward');
  assert.equal(parsed.kemPublicKey, founder.kemPublicKey);
  assert.equal(parsed.nostrPublicKey, founder.nostrPublicKey);
  assert.equal(inviteState({ wallet: null, invite: parsed }), 'newcomer');

  // Newcomer: one-tap account creation, then automated accept.
  const newcomer = await createWallet();
  ensureTransportKey(newcomer);
  const newcomerChain = chainFor(founder);
  assert.equal(inviteState({ wallet: newcomer, chain: newcomerChain, invite: parsed }),
    'returning');
  const prepared = await prepareAccept({ wallet: newcomer, name: 'ZawadiTestName',
    invite: parsed, chain: newcomerChain, timestamp: tick() });
  assert.equal(prepared.status, 'accepted');
  // Canonical JSON core: half-signed by newcomer only, both keys present.
  const ev = prepared.event.toJSON();
  assert.ok(ev.a && ev.b && ev.publicKeyA && ev.publicKeyB && ev.timestamp);
  assert.equal([ev.signatureA, ev.signatureB].filter(Boolean).length, 1);
  // Referral declared for the inviter, before establishing.
  assert.equal(prepared.referral.invitee, newcomer.address);
  assert.equal(prepared.referral.referrer, founder.address);
  // prepareAccept sealed the referral locally before signing the connection
  // (protocol rejects connections predating the latest block).
  assert.equal(newcomerChain.height, 1);
  assert.ok(newcomerChain.state.referrals.has(newcomer.address));

  // Encrypted relay envelope: only founder can open it.
  assert.ok(prepared.envelope);
  assert.equal(await decryptEnvelope(prepared.envelope, newcomer), null);
  const inner = await decryptEnvelope(prepared.envelope, founder);
  assert.equal(inner.type, 'connect-accept');
  assert.equal(inner.payload.inviteNonce, 'nonce-1');
  assert.equal(inner.payload.from.kemPublicKey, newcomer.kemPublicKey);

  // Founder phone auto-completes (invite code recognised by app layer).
  const done = await completeAccept({ chain: founderChain, wallet: founder,
    accept: { event: inner.payload.event, referral: inner.payload.referral,
              from: inner.payload.from, name: inner.payload.from.name } });
  assert.equal(done.status, 'connected');
  assert.deepEqual(founderChain.foundingBadgeOf(newcomer.address),
    { number: 1, tier: 1 });
  assert.equal(founderChain.balanceOf(newcomer.address), 5); // founding bonus
  assert.equal(founderChain.balanceOf(founder.address), 1_000_000 - 5);
  assert.ok(founderChain.state.referrals.has(newcomer.address));

  // Done + block travel back encrypted; newcomer adopts, badge + bonus land.
  const doneEnv = await connectionEnvelope({ wallet: founder, type: 'connect-done',
    event: done.event, fromName: 'Edward',
    toNostrPublicKey: newcomer.nostrPublicKey,
    recipientKemPublicKey: newcomer.kemPublicKey });
  const blockEnv = await blockEnvelope({ wallet: founder, block: done.block,
    toNostrPublicKey: newcomer.nostrPublicKey,
    recipientKemPublicKey: newcomer.kemPublicKey });
  const doneInner = await decryptEnvelope(doneEnv, newcomer);
  const blockInner = await decryptEnvelope(blockEnv, newcomer);
  // Ancestry differs (referral block vs connection block): merge says fork,
  // local chain untouched, then adopting the signed connection converges.
  const merge = await mergeRemoteBlock(newcomerChain, blockInner.payload.block);
  assert.equal(merge.status, 'fork');
  const adopted = await adoptDoneConnection(
    { chain: newcomerChain, wallet: newcomer, event: doneInner.payload.event });
  assert.equal(adopted.status, 'connected');
  assert.deepEqual(adopted.badge, { number: 1, tier: 1 });
  assert.ok(newcomerChain.balanceOf(newcomer.address) >= 5);
  assert.deepEqual(newcomerChain.connectionsOf(newcomer.address), [founder.address]);
  assert.ok(newcomerChain.state.referrals.has(newcomer.address));
  assert.equal((await founderChain.validate()).valid, true);
  assert.equal((await newcomerChain.validate()).valid, true);

  // Already-connected pair: friendly state, no double-connect.
  assert.equal(inviteState({ wallet: newcomer, chain: newcomerChain, invite: parsed }),
    'already-connected');
  const again = await prepareAccept({ wallet: newcomer, name: 'ZawadiTestName',
    invite: parsed, chain: newcomerChain, timestamp: tick() });
  assert.equal(again.status, 'already-connected');
  const adoptAgain = await adoptDoneConnection(
    { chain: newcomerChain, wallet: newcomer, event: doneInner.payload.event });
  assert.equal(adoptAgain.status, 'already-connected');
});

test('offline fallback: encrypted reply + done links, no relays at all', async () => {
  const inviter = await createWallet();
  ensureTransportKey(inviter);
  const inviterChain = chainFor(inviter);
  const invite = parseConnectInvite(buildConnectInvite(
    { wallet: inviter, name: 'InviterTestName', inviteNonce: 'nonce-2' }));

  const newcomer = await createWallet();
  ensureTransportKey(newcomer);
  const newcomerChain = chainFor(inviter);
  const prepared = await prepareAccept({ wallet: newcomer, name: 'NewTestName',
    invite, chain: newcomerChain, timestamp: tick() });
  // Relay envelope deliberately dropped (offline). Reply link is encrypted.
  assert.ok(prepared.replyPayload.enc);
  assert.ok(!JSON.stringify(prepared.replyPayload).includes(newcomer.address));
  assert.ok(!JSON.stringify(prepared.replyPayload).includes('NewTestName'));
  const stranger = await createWallet();
  assert.equal(await parseAcceptPayload(prepared.replyPayload, stranger), null);

  const accept = await parseAcceptPayload(prepared.replyPayload, inviter);
  assert.equal(accept.name, 'NewTestName');
  assert.equal(accept.inviteNonce, 'nonce-2');
  const done = await completeAccept(
    { chain: inviterChain, wallet: inviter, accept });
  assert.equal(done.status, 'connected');

  const donePayload = await buildDonePayload({ wallet: inviter,
    name: 'InviterTestName', event: done.event, from: accept.from });
  assert.ok(donePayload.enc);
  assert.ok(!JSON.stringify(donePayload).includes(newcomer.address));
  assert.equal(await parseDonePayload(donePayload, stranger), null);
  const parsedDone = await parseDonePayload(donePayload, newcomer);
  const adopted = await adoptDoneConnection(
    { chain: newcomerChain, wallet: newcomer, event: parsedDone.event });
  assert.equal(adopted.status, 'connected');
  assert.deepEqual(newcomerChain.connectionsOf(newcomer.address), [inviter.address]);
});

test('privacy audit: relay envelopes + reply/done links leak no plaintext', async () => {
  const [a, b] = await Promise.all([createWallet(), createWallet()]);
  ensureTransportKey(a); ensureTransportKey(b);
  const invite = parseConnectInvite(buildConnectInvite(
    { wallet: a, name: 'AliceTestName', inviteNonce: 'nonce-3' }));
  const prepared = await prepareAccept({ wallet: b, name: 'BobTestName',
    invite, chain: chainFor(a), timestamp: tick() });
  const bc = chainFor(a);
  bc.sealBlock({ timestamp: tick() });
  const blockEnv = await blockEnvelope({ wallet: a, block: bc.latestBlock,
    toNostrPublicKey: b.nostrPublicKey, recipientKemPublicKey: b.kemPublicKey });

  const secrets = [a.address, b.address, 'AliceTestName', 'BobTestName',
    a.publicKey, b.publicKey, a.kemPublicKey, b.kemPublicKey,
    'signatureA', 'signatureB', 'publicKeyA', 'publicKeyB',
    'connect-accept', 'connect-done', '"event"', '"block"', '"from"',
    'nonce-3', bc.latestBlock.hash];
  for (const published of [prepared.envelope, blockEnv]) {
    const wire = JSON.stringify(published);
    for (const secret of secrets)
      assert.ok(!wire.includes(secret), `leaked ${secret.slice(0, 24)}…`);
    // Minimal routing tags only; d-tag is random, not pair/block derived.
    assert.deepEqual(published.tags.map((t) => t[0]).sort(), ['d', 'p', 't']);
    assert.match(published.tags.find((t) => t[0] === 'd')[1], /^[0-9a-f]{32}$/);
    assert.deepEqual(Object.keys(JSON.parse(published.content)).sort(),
      ['app', 'enc', 'v']);
  }
  for (const linkPayload of [prepared.replyPayload]) {
    const wire = JSON.stringify(linkPayload);
    for (const secret of secrets)
      assert.ok(!wire.includes(secret), `link leaked ${secret.slice(0, 24)}…`);
  }
  // Connect link: name + public keys by design (one private recipient),
  // but never secret material.
  const linkWire = encodeLinkPayload(buildConnectInvite(
    { wallet: a, name: 'AliceTestName', inviteNonce: 'nonce-3' }));
  for (const secret of [a.kemSecretKey, a.pqSecretKey, a.nostrSecretKey,
                        a.privateKeyJwk.d])
    assert.ok(!linkWire.includes(secret));
  // QR encodes the same link; it fits, but is dense (documented limit).
  const qr = qrMatrix(connectLink('https://example.com/',
    buildConnectInvite({ wallet: a, name: 'Alice', inviteNonce: 'n' })),
    { errorCorrectionLevel: 'L' });
  assert.ok(qr.size > 100);
});

test('tampered / old connect links: bad key rejected, old link still parses', async () => {
  const a = await createWallet();
  ensureTransportKey(a);
  const payload = buildConnectInvite({ wallet: a, name: 'A', inviteNonce: 'x' });
  assert.equal(parseConnectInvite({ ...payload, a: 'CC' + '0'.repeat(40) }), null);
  assert.equal(parseConnectInvite({ ...payload, k: 'AAAA' }), null); // wrong KEM size
  const old = parseConnectInvite({ n: 'A', p: a.publicKey, r: a.nostrPublicKey });
  assert.equal(old.address, a.address);
  assert.equal(old.kemPublicKey, null); // legacy fallback path
  assert.equal(parseConnectInvite(null), null);
  assert.equal(parseConnectInvite({ p: '!!!' }), null);
});
