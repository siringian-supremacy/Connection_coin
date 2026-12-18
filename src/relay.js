// Connection Coin v3.4 — serverless transport over public Nostr relays,
// with ENCRYPTED payloads (option C: encrypted relays + link/QR fallback).
//
// There is no Connection Coin server. Signed protocol events (connection
// requests/acceptances, sealed blocks) travel as Nostr events (NIP-01)
// through free public relays, which are UNTRUSTED couriers: a relay can
// delay, drop or censor, but it cannot forge anything, because
//   * every Nostr event carries a BIP-340 Schnorr signature (relays verify
//     it before accepting the event — vendored @noble/curves, MIT, see
//     src/vendor/README.md; we do not home-roll secp256k1), and
//   * inside the envelope, our own protocol signatures (ECDSA / ML-DSA
//     hybrid) are the source of truth and are verified before anything is
//     applied, and blocks are merged only after full replay validation.
// The Nostr keypair is a TRANSPORT identity only. It is not the wallet, it
// holds no coins, and losing it loses nothing but reachability. Since v3.4
// every envelope payload is encrypted to the recipient's ML-KEM-768 public
// key (AES-256-GCM) before it touches a relay: relays see ciphertext plus
// minimal routing tags only — no names, no coin addresses, no connection
// graph, not even the message type. The canonical signed connection-request
// JSON (a, b, publicKeys, signatures, timestamp) lives INSIDE the
// encryption, unchanged. Sender transport keys are ephemeral (one per
// envelope) so a sender cannot be linked across messages by transport key.
// Residual metadata, honestly: a relay still sees that *someone* sent an
// app-tagged event to a given recipient transport key, when, and roughly
// how big it was; the recipient transport key is stable per wallet, so
// inbound traffic to it is linkable as traffic to one (pseudonymous)
// transport identity. It cannot see who the people are or what they agreed.
//
// Event kind 30721 is in the parameterized-replaceable range (30000–39999):
// relays keep the latest event per (pubkey, kind, "d" tag), so each envelope
// uses a unique RANDOM "d" value (never addresses or block hashes — those
// leaked the graph in v3.3) and nothing overwrites anything else. Kind 1
// was rejected: it would spam people's social feeds. Only single-letter
// tags are relay-filterable (NIP-01), so subscriptions use "#p" (addressed
// to my transport key) only; blocks are no longer broadcast — each block
// copy is encrypted to a specific known peer. Plaintext v1 envelopes
// (v3.3) are rejected outright: accepting them would keep the leak alive.
//
// Consensus, honestly: eventual consistency by replay. Each phone keeps its
// own chain, merges blocks that extend it after full validation, keeps its
// own branch on a fork (first-seen wins locally), and re-queues the signed
// connections/referrals/transfers from fork/orphan blocks so the human
// graph converges even when block ancestry differs. There is no global
// consensus, no push when the app is closed (sync happens on open / while
// open), and relay censorship is mitigated by using several relays plus
// the link/QR fallback — not eliminated.
import { schnorr } from './vendor/noble-curves/secp256k1.js';
import { sha256 as sha256Bytes } from './vendor/noble-hashes/sha2.js';
import { bytesToHex, hexToBytes } from './vendor/noble-hashes/utils.js';
import { ConnectionEvent, Block, isValidAddress } from './blockchain.js';
import { verify, addressFromPublicKey, encryptForRecipient, decryptWithKem } from './crypto.js';

export const RELAY_KIND = 30721;
export const APP_TAG = 'connection-coin';
// Well-known free public relays (checked Dec 2026; relays come and go, so
// the list is configurable in Advanced and several are used at once).
export const DEFAULT_RELAYS = [
  'wss://relay.damus.io',
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://relay.nostr.net',
  'wss://relay.nostr.band',
];
export const ENVELOPE_TYPES = ['connect-request', 'connect-accept', 'connect-done', 'block'];
const MAX_CONTENT_BYTES = 256 * 1024; // blocks can be chunky; relays cap too
const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;

export const isRelayUrl = (u) =>
  typeof u === 'string' && /^wss:\/\/[^\s/$.?#].[^\s]*$/i.test(u.trim());

/** Give a wallet a transport (Nostr) keypair if it has none. Mutates the
 *  wallet; the secret is stored with the wallet (encrypted when the user
 *  set a password) and exported with it — same care as the private key. */
export function ensureTransportKey(wallet) {
  if (!wallet) throw new Error('No wallet');
  if (!HEX64.test(wallet.nostrSecretKey ?? '') || !HEX64.test(wallet.nostrPublicKey ?? '')) {
    const { secretKey, publicKey } = schnorr.keygen();
    wallet.nostrSecretKey = bytesToHex(secretKey);
    wallet.nostrPublicKey = bytesToHex(publicKey);
  }
  return { secretKey: hexToBytes(wallet.nostrSecretKey), publicKey: wallet.nostrPublicKey };
}
export const transportPublicKeyOf = (wallet) =>
  HEX64.test(wallet?.nostrPublicKey ?? '') ? wallet.nostrPublicKey : null;

/** NIP-01 event id: sha256 of the canonical serialisation. */
export function nostrEventId({ pubkey, created_at, kind, tags, content }) {
  const serialised = JSON.stringify([0, pubkey, created_at, kind, tags, content]);
  return bytesToHex(sha256Bytes(new TextEncoder().encode(serialised)));
}

const randomHex = (bytes) => bytesToHex(
  globalThis.crypto.getRandomValues(new Uint8Array(bytes)));

/**
 * Build + Schnorr-sign a Nostr event carrying an ENCRYPTED Connection Coin
 * envelope. The inner { type, payload } — which contains the canonical
 * signed connection-request JSON / block JSON, names and addresses — is
 * encrypted to the recipient's ML-KEM public key; the relay-visible content
 * is only { v: 2, app, enc: { alg, cipherText, iv, data } } and the tags are
 * only t=app, d=<random>, p=<recipient transport key>. The sender transport
 * key is ephemeral unless a secretKey is explicitly supplied.
 */
export async function createEnvelopeEvent({ secretKey = null, type, payload,
                                      toNostrPublicKey, recipientKemPublicKey,
                                      createdAt = Math.floor(Date.now() / 1000) }) {
  if (!ENVELOPE_TYPES.includes(type)) throw new Error(`Unknown envelope type: ${type}`);
  if (!HEX64.test(toNostrPublicKey ?? ''))
    throw new Error('Encrypted envelopes need a recipient transport key');
  if (!recipientKemPublicKey)
    throw new Error('Encrypted envelopes need the recipient ML-KEM public key');
  const inner = JSON.stringify({ v: 2, app: APP_TAG, type, payload });
  const enc = await encryptForRecipient(recipientKemPublicKey, inner);
  const content = JSON.stringify({ v: 2, app: APP_TAG, enc });
  if (content.length > MAX_CONTENT_BYTES) throw new Error('Envelope too large for relays');
  const senderSecret = secretKey ?? schnorr.keygen().secretKey; // ephemeral sender
  const pubkey = bytesToHex(schnorr.getPublicKey(senderSecret));
  const tags = [['t', APP_TAG], ['d', randomHex(16)], ['p', toNostrPublicKey]];
  const unsigned = { pubkey, created_at: createdAt, kind: RELAY_KIND, tags, content };
  const id = nostrEventId(unsigned);
  const sig = bytesToHex(schnorr.sign(hexToBytes(id), senderSecret));
  return { id, ...unsigned, sig };
}

/** Verify a Nostr event's shape, id and Schnorr signature. Never throws. */
export function verifyNostrEvent(event) {
  try {
    if (!event || typeof event !== 'object') return false;
    if (event.kind !== RELAY_KIND) return false;
    if (!HEX64.test(event.id ?? '') || !HEX64.test(event.pubkey ?? '')) return false;
    if (!HEX128.test(event.sig ?? '')) return false;
    if (!Number.isSafeInteger(event.created_at) || event.created_at <= 0) return false;
    if (!Array.isArray(event.tags) || typeof event.content !== 'string') return false;
    if (event.content.length > MAX_CONTENT_BYTES) return false;
    if (!event.tags.every((t) => Array.isArray(t) && t.every((x) => typeof x === 'string')))
      return false;
    if (nostrEventId(event) !== event.id) return false;
    return schnorr.verify(hexToBytes(event.sig), hexToBytes(event.id), hexToBytes(event.pubkey));
  } catch { return false; }
}

/** Parse the outer (encrypted) envelope of a verified Nostr event.
 *  Returns { v: 2, app, enc } or null. Plaintext v1 envelopes (v3.3) are
 *  rejected — they leaked names/addresses/graph to relays. */
export function parseEnvelope(event) {
  try {
    const env = JSON.parse(event.content);
    if (env?.v !== 2 || env?.app !== APP_TAG) return null;
    const enc = env.enc;
    if (!enc || typeof enc !== 'object') return null;
    if (typeof enc.alg !== 'string' || !enc.alg.startsWith('ML-KEM-768')) return null;
    if (![enc.cipherText, enc.iv, enc.data].every((x) => typeof x === 'string' && x))
      return null;
    if ('type' in env || 'payload' in env) return null; // no plaintext fields, ever
    return env;
  } catch { return null; }
}

/**
 * Decrypt an envelope addressed to this wallet. Returns the inner
 * { type, payload } or null (wrong recipient, tampered ciphertext, or not
 * an encrypted envelope). Never throws. Only the holder of the ML-KEM
 * secret key can read it — relays and other subscribers cannot.
 */
export async function decryptEnvelope(eventOrEnvelope, walletOrKemSecretKey) {
  try {
    const env = eventOrEnvelope?.content ? parseEnvelope(eventOrEnvelope) : eventOrEnvelope;
    if (!env?.enc) return null;
    const kemSecretKey = typeof walletOrKemSecretKey === 'string'
      ? walletOrKemSecretKey : walletOrKemSecretKey?.kemSecretKey;
    if (!kemSecretKey) return null;
    const inner = JSON.parse(await decryptWithKem(kemSecretKey, env.enc));
    if (inner?.v !== 2 || inner?.app !== APP_TAG) return null;
    if (!ENVELOPE_TYPES.includes(inner.type) ||
        !inner.payload || typeof inner.payload !== 'object') return null;
    return inner;
  } catch { return null; }
}

/** Envelope for a half-signed connection (request or accept) or a fully
 *  signed one (done), encrypted to the recipient. `from` (inside the
 *  encryption) carries the sender's public identity incl. ML-KEM +
 *  transport keys so the recipient can reply encrypted; the protocol
 *  signatures inside `event` are what actually prove consent. An optional
 *  signed referral declaration rides along so the inviter's chain records
 *  it too. */
export async function connectionEnvelope({ wallet, type, event, fromName = null,
                                     toNostrPublicKey, recipientKemPublicKey,
                                     inviteNonce = null, referral = null }) {
  ensureTransportKey(wallet);
  return createEnvelopeEvent({
    type, toNostrPublicKey, recipientKemPublicKey,
    payload: {
      event: event.toJSON ? event.toJSON() : event,
      from: { address: wallet.address, publicKey: wallet.publicKey,
              name: fromName, nostrPublicKey: wallet.nostrPublicKey,
              kemPublicKey: wallet.kemPublicKey ?? null },
      inviteNonce,
      referral: referral?.toJSON ? referral.toJSON() : referral,
    },
  });
}

/** A sealed block, encrypted to one specific known peer (chain sync is
 *  peer-to-peer gossip now, never a plaintext broadcast). */
export async function blockEnvelope({ wallet, block, toNostrPublicKey,
                                      recipientKemPublicKey }) {
  ensureTransportKey(wallet);
  return createEnvelopeEvent({
    type: 'block', toNostrPublicKey, recipientKemPublicKey,
    payload: { block: block.toJSON ? block.toJSON() : block,
               from: { address: wallet.address, publicKey: wallet.publicKey,
                       nostrPublicKey: wallet.nostrPublicKey,
                       kemPublicKey: wallet.kemPublicKey ?? null } },
  });
}

/**
 * Verify the protocol signatures on a connection event that may be
 * half-signed (request/accept) or fully signed (done). Returns
 * { valid, signedBy: [addresses], event } — a forged or missing-both
 * signature is invalid, and public keys must match their addresses.
 */
export async function verifyConnectionSignatures(eventJson) {
  try {
    const event = ConnectionEvent.fromJSON(eventJson);
    if (!isValidAddress(event.a) || !isValidAddress(event.b) || event.a === event.b)
      return { valid: false, signedBy: [], event: null };
    if (!event.publicKeyA || addressFromPublicKey(event.publicKeyA) !== event.a)
      return { valid: false, signedBy: [], event: null };
    if (!event.publicKeyB || addressFromPublicKey(event.publicKeyB) !== event.b)
      return { valid: false, signedBy: [], event: null };
    if (event.signatureA && event.signatureB)
      return { valid: await event.isValid(),
               signedBy: [event.a, event.b], event };
    const payload = event.signingPayload();
    if (event.signatureA && !event.signatureB)
      return { valid: await verify(event.publicKeyA, event.signatureA, payload),
               signedBy: [event.a], event };
    if (event.signatureB && !event.signatureA)
      return { valid: await verify(event.publicKeyB, event.signatureB, payload),
               signedBy: [event.b], event };
    return { valid: false, signedBy: [], event: null }; // nobody signed
  } catch { return { valid: false, signedBy: [], event: null }; }
}

/** Spam guard for incoming connect prompts: one pending prompt per pair,
 *  a small cap, and stale requests expire. Pure — unit-tested. */
export function shouldPromptRequest(pending, incoming, { now = Date.now(), cap = 5,
                                                         maxAgeMs = 7 * 24 * 3600 * 1000 } = {}) {
  if (!incoming?.pairKey || !incoming?.fromAddress) return false;
  if (now - (incoming.receivedAt ?? now) > maxAgeMs) return false;
  const live = pending.filter((p) => now - (p.receivedAt ?? now) <= maxAgeMs);
  if (live.some((p) => p.pairKey === incoming.pairKey)) return false;
  if (live.length >= cap) return false;
  return true;
}

/**
 * Merge a remote block into the local chain by replay validation.
 * Returns { status } where status is:
 *   'merged'    — extended the local chain and full validation passed
 *   'duplicate' — already have this exact block
 *   'fork'      — same height / different ancestry; local branch kept
 *   'orphan'    — parent unknown yet; caller buffers and retries
 *   'invalid'   — failed validation (forged mint, bad signature, …); rejected
 * The local chain is never mutated on a non-'merged' outcome.
 */
export async function mergeRemoteBlock(chain, blockJson) {
  let block;
  try { block = Block.fromJSON(blockJson); }
  catch { return { status: 'invalid', reason: 'unparseable block' }; }
  if (block.hash !== block.calculateHash())
    return { status: 'invalid', reason: 'hash does not match contents' };
  if (chain.chain.some((b) => b.hash === block.hash)) return { status: 'duplicate', block };
  if (block.index === 0) return { status: 'fork', block, reason: 'different genesis' };
  const latest = chain.latestBlock;
  if (block.index > latest.index + 1) return { status: 'orphan', block };
  if (block.index <= latest.index || block.previousHash !== latest.hash)
    return { status: 'fork', block };
  chain.chain.push(block);
  const { valid, errors } = await chain.validate();
  if (!valid) {
    chain.chain.pop();
    return { status: 'invalid', block, reason: errors.join(' · ') };
  }
  chain._state = null;
  return { status: 'merged', block };
}

/** Drop pending items that a merge just confirmed, so replaying state
 *  (confirmed + pending) cannot double-apply a connection/referral/etc. */
export function prunePending(chain) {
  const pairs = new Set(), referrals = new Set(), attestations = new Set(), txHashes = new Set();
  for (const b of chain.chain) {
    for (const c of b.connections) pairs.add(c.pairKey);
    for (const r of b.referrals ?? []) referrals.add(r.invitee);
    for (const a of b.attestations) attestations.add(a.id);
    for (const t of b.transactions) txHashes.add(t.hash());
  }
  chain.pendingConnections = chain.pendingConnections.filter((c) => !pairs.has(c.pairKey));
  chain.pendingReferrals = chain.pendingReferrals.filter((r) => !referrals.has(r.invitee));
  chain.pendingAttestations = chain.pendingAttestations.filter((a) => !attestations.has(a.id));
  chain.pendingTransactions = chain.pendingTransactions.filter((t) => !txHashes.has(t.hash()));
  chain._state = null;
}

/**
 * Minimal multi-relay client. WebSocket implementation is injectable so
 * tests use a mock and never touch the network. Incoming events are
 * Schnorr-verified, de-duplicated across relays, and rate-limited before
 * onEvent sees them. Publishing queues while offline and flushes on
 * reconnect. Reconnects with capped backoff per relay.
 */
export class RelayClient {
  constructor({ relays = DEFAULT_RELAYS, WebSocketImpl = globalThis.WebSocket,
                onEvent = () => {}, onStatus = () => {},
                maxSeen = 5000, maxQueue = 100, maxEventsPerMinute = 300,
                reconnectBaseMs = 2000 } = {}) {
    this.relays = [...new Set(relays.filter(isRelayUrl))];
    this.WebSocketImpl = WebSocketImpl;
    this.onEvent = onEvent;
    this.onStatus = onStatus;
    this.maxSeen = maxSeen;
    this.maxQueue = maxQueue;
    this.maxEventsPerMinute = maxEventsPerMinute;
    this.reconnectBaseMs = reconnectBaseMs;
    this.sockets = new Map();   // url -> { ws, open, attempts, timer }
    this.filters = null;
    this.seen = new Set();
    this.queue = [];
    this.closed = false;
    this._windowStart = Date.now();
    this._windowCount = 0;
    this.dropped = 0;
  }
  get connectedCount() {
    return [...this.sockets.values()].filter((s) => s.open).length;
  }
  status() {
    return { connected: this.connectedCount, total: this.relays.length,
             queued: this.queue.length, dropped: this.dropped };
  }
  #emitStatus() { try { this.onStatus(this.status()); } catch { /* UI only */ } }

  subscribe(filters) {
    this.filters = filters;
    for (const [url, s] of this.sockets) if (s.open) this.#sendReq(url, s);
  }
  #sendReq(url, s) {
    if (!this.filters) return;
    try { s.ws.send(JSON.stringify(['REQ', 'cc', ...this.filters])); } catch { /* reconnect handles */ }
  }

  connect() {
    this.closed = false;
    for (const url of this.relays) this.#connectOne(url);
    this.#emitStatus();
  }
  #connectOne(url) {
    if (this.closed || !this.WebSocketImpl) return;
    let ws;
    try { ws = new this.WebSocketImpl(url); }
    catch { this.#scheduleReconnect(url); return; }
    const entry = { ws, open: false, attempts: this.sockets.get(url)?.attempts ?? 0, timer: null };
    this.sockets.set(url, entry);
    ws.onopen = () => {
      entry.open = true; entry.attempts = 0;
      this.#sendReq(url, entry);
      this.#flush();
      this.#emitStatus();
    };
    ws.onmessage = (msg) => this.#handleMessage(msg?.data);
    ws.onerror = () => { try { ws.close(); } catch { /* already closed */ } };
    ws.onclose = () => {
      entry.open = false;
      this.#emitStatus();
      this.#scheduleReconnect(url);
    };
  }
  #scheduleReconnect(url) {
    if (this.closed) return;
    const entry = this.sockets.get(url) ?? { attempts: 0 };
    entry.attempts = (entry.attempts ?? 0) + 1;
    this.sockets.set(url, entry);
    const delay = Math.min(this.reconnectBaseMs * 2 ** Math.min(entry.attempts, 4), 30_000);
    entry.timer = setTimeout(() => this.#connectOne(url), delay);
    entry.timer?.unref?.();
  }
  close() {
    this.closed = true;
    for (const s of this.sockets.values()) {
      if (s.timer) clearTimeout(s.timer);
      try { s.ws?.close(); } catch { /* ignore */ }
    }
    this.sockets.clear();
    this.#emitStatus();
  }

  #handleMessage(data) {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    if (!Array.isArray(msg) || msg[0] !== 'EVENT' || !msg[2]) return; // EOSE/OK/NOTICE ignored
    const event = msg[2];
    if (this.seen.has(event.id)) return;                    // duplicate across relays
    const now = Date.now();
    if (now - this._windowStart > 60_000) { this._windowStart = now; this._windowCount = 0; }
    if (++this._windowCount > this.maxEventsPerMinute) { this.dropped++; return; }
    if (!verifyNostrEvent(event)) { this.dropped++; return; } // forged / not ours
    const envelope = parseEnvelope(event);
    if (!envelope) { this.dropped++; return; }
    this.seen.add(event.id);
    if (this.seen.size > this.maxSeen)
      this.seen.delete(this.seen.values().next().value);    // bounded memory
    try { this.onEvent(envelope, event); } catch { /* handler errors stay local */ }
  }

  /** Publish to every open relay; queue while offline. Returns how many
   *  relays it was sent to now (0 = queued, will sync later). */
  publish(event) {
    if (!verifyNostrEvent(event)) throw new Error('Refusing to publish an invalid event');
    this.seen.add(event.id); // don't process our own echo
    let sent = 0;
    for (const s of this.sockets.values()) {
      if (!s.open) continue;
      try { s.ws.send(JSON.stringify(['EVENT', event])); sent++; } catch { /* queue below */ }
    }
    if (sent === 0) {
      if (this.queue.length >= this.maxQueue) this.queue.shift();
      this.queue.push(event);
    }
    this.#emitStatus();
    return sent;
  }
  #flush() {
    if (!this.queue.length || this.connectedCount === 0) return;
    const pending = this.queue;
    this.queue = [];
    for (const event of pending) this.publish(event);
  }
}
