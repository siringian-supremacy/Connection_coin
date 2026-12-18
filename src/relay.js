// Connection Coin v3.3 — serverless transport over public Nostr relays.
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
// holds no coins, and losing it loses nothing but reachability.
//
// Event kind 30721 is in the parameterized-replaceable range (30000–39999):
// relays keep the latest event per (pubkey, kind, "d" tag), so each block /
// connection pair uses a unique "d" value and nothing overwrites anything
// else. Kind 1 was rejected: it would spam people's social feeds. Only
// single-letter tags are relay-filterable (NIP-01), so subscriptions use
// "#p" (addressed to my transport key) and "#t" (app traffic, for blocks);
// longer tags below are client-side metadata only.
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
import { verify, addressFromPublicKey } from './crypto.js';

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

/** Build + Schnorr-sign a Nostr event carrying a Connection Coin envelope. */
export function createEnvelopeEvent({ secretKey, type, payload, toNostrPublicKey = null,
                                      dTag = null, createdAt = Math.floor(Date.now() / 1000) }) {
  if (!ENVELOPE_TYPES.includes(type)) throw new Error(`Unknown envelope type: ${type}`);
  const content = JSON.stringify({ v: 1, app: APP_TAG, type, payload });
  if (content.length > MAX_CONTENT_BYTES) throw new Error('Envelope too large for relays');
  const pubkey = bytesToHex(schnorr.getPublicKey(secretKey));
  const tags = [['t', APP_TAG], ['d', dTag ?? `${type}-${createdAt}`]];
  if (toNostrPublicKey) {
    if (!HEX64.test(toNostrPublicKey)) throw new Error('Bad recipient transport key');
    tags.push(['p', toNostrPublicKey]);
  }
  const unsigned = { pubkey, created_at: createdAt, kind: RELAY_KIND, tags, content };
  const id = nostrEventId(unsigned);
  const sig = bytesToHex(schnorr.sign(hexToBytes(id), secretKey));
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

/** Parse the Connection Coin envelope inside a (verified) Nostr event. */
export function parseEnvelope(event) {
  try {
    const env = JSON.parse(event.content);
    if (env?.v !== 1 || env?.app !== APP_TAG) return null;
    if (!ENVELOPE_TYPES.includes(env.type) || !env.payload || typeof env.payload !== 'object')
      return null;
    return env;
  } catch { return null; }
}

const pairTag = (a, b) => [a, b].sort().join('|');

/** Envelope for a half-signed connection (request or accept) or a fully
 *  signed one (done). `from` is the sender's public identity; the protocol
 *  signatures inside `event` are what actually prove consent. */
export function connectionEnvelope({ wallet, type, event, fromName = null,
                                     toNostrPublicKey = null, inviteNonce = null }) {
  const { secretKey } = ensureTransportKey(wallet);
  return createEnvelopeEvent({
    secretKey, type, toNostrPublicKey,
    dTag: `conn-${pairTag(event.a, event.b)}`,
    payload: {
      event: event.toJSON ? event.toJSON() : event,
      from: { address: wallet.address, publicKey: wallet.publicKey,
              name: fromName, nostrPublicKey: wallet.nostrPublicKey },
      inviteNonce,
    },
  });
}

export function blockEnvelope({ wallet, block }) {
  const { secretKey } = ensureTransportKey(wallet);
  return createEnvelopeEvent({
    secretKey, type: 'block', dTag: `block-${block.hash}`,
    payload: { block: block.toJSON ? block.toJSON() : block },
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
