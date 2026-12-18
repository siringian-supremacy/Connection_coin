// Connection Coin v3 — Proof-of-Connection.
//
// Mining is not computation. Mining is forming *proven human connections*:
//   * a connection is an event mutually signed (ECDSA) by both wallets;
//   * each pair of people can only ever connect once;
//   * a connection earns minting credit only if the counterparty is an
//     *established* person (diverse connections + network weight), so fresh
//     alt wallets and bot clusters earn nothing;
//   * credit is scaled by the counterparty's network weight (PageRank-style,
//     diversity-discounted, tier-multiplied), so connecting to a highly
//     connected person is worth more — capped, so one mega-connection cannot
//     break supply;
//   * baseline: 4 credits (four average established connections) = 1 CC.
//     The connections-per-coin difficulty adjusts with mint rate: mint too
//     fast and it rises (4 -> 6 -> 10 ...), too slow and it eases, bounded.
//
// Blocks are still sealed with light proof-of-work purely as tamper-evident
// integrity. There is NO mining reward: new coins are minted only by
// connections (plus the transparent one-off founder allocation in genesis).
//
// v3.1 adds the Founding Programme (first direct connections to the founder
// earn numbered badges + a bonus paid FROM the founder allocation — never
// minted, never a rigged founder weight: the founder is simply the network
// root hub and earns weight like everyone else) and post-quantum hybrid
// signatures (ECDSA + ML-DSA-65, both must verify; v1 ECDSA-only events from
// v3 chains remain valid for backward compatibility).
//
// Zero npm dependencies; runs in browser and Node. Educational — not real money.
import { sha256, verify, hybridVerify, hybridSign, hasPostQuantumKeys, addressFromPublicKey, importPrivateKey, sign } from './crypto.js';

export const PROTOCOL = 'connection-coin-v3';
export const FOUNDER_ADDRESS = 'CC19c09fe83308d896ff1818d225510b531d0fefe2';
export const FOUNDER_ALLOCATION = 1_000_000;
export const GENESIS_TIMESTAMP = 1797580000000; // 2026-12-18
export const DEFAULT_DIFFICULTY = 2; // PoW seal: leading hex zeros (integrity only)
export const BASELINE_CONNECTIONS_PER_COIN = 4;
export const MIN_CONNECTIONS_PER_COIN = 2;
export const MAX_CONNECTIONS_PER_COIN = 50;
export const MAX_CREDIT_PER_CONNECTION = 4;
export const TARGET_MINT_INTERVAL_MS = 60 * 1000; // target: 1 coin / minute network-wide
export const ADJUSTMENT_WINDOW = 20; // mints per difficulty adjustment
export const TIER_MULTIPLIERS = [1, 1.5, 2.5]; // Tier 0 open, 1 phone, 2 ID-verified
export const MAX_AMOUNT = 1_000_000_000;
// Founding Programme (v3.1): first direct connections to the founder.
// Tier 1: first 100 -> badge #1-100 + 5 CC bonus. Tier 2: next 900 (to #1000)
// -> badge + 1 CC bonus. Bonuses are paid FROM the founder allocation
// (protocol-enforced transfers, total pool 100*5 + 900*1 = 1,400 CC), never
// minted. The founder gets NO special weight — root-hub position only.
export const FOUNDING_TIER1_LIMIT = 100;
export const FOUNDING_TIER1_BONUS = 5;
export const FOUNDING_TIER2_LIMIT = 1000;
export const FOUNDING_TIER2_BONUS = 1;
export const FOUNDING_BONUS_POOL =
  FOUNDING_TIER1_LIMIT * FOUNDING_TIER1_BONUS +
  (FOUNDING_TIER2_LIMIT - FOUNDING_TIER1_LIMIT) * FOUNDING_TIER2_BONUS; // 1,400
export const REFERRAL_CREDIT = 0.5; // credit to inviter when invitee establishes
const ADDRESS_RE = /^CC[0-9a-f]{40}$/;
const MAX_TIMESTAMP = 4102444800000; // 2100-01-01

export const isValidAddress = (a) => typeof a === 'string' && ADDRESS_RE.test(a);
const pairKey = (a, b) => [a, b].sort().join('|');
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const round6 = (x) => Math.round(x * 1e6) / 1e6;

function timestampError(ts) {
  if (!Number.isSafeInteger(ts) || ts <= 0 || ts > MAX_TIMESTAMP) return 'Invalid timestamp';
  return null;
}

// ---------------------------------------------------------------------------
// Transactions (transfers + mint/allocation records)
// ---------------------------------------------------------------------------
export class Transaction {
  constructor({ type = 'transfer', from = null, to, amount, timestamp = Date.now(),
                publicKey = null, signature = null, memo = '', connectionId = null,
                version = 1, pqPublicKey = null, pqSignature = null }) {
    this.type = type; // 'transfer' | 'connection-mint' | 'founder-allocation' | 'founding-bonus'
    this.from = from;
    this.to = to;
    this.amount = amount;
    this.timestamp = timestamp;
    this.publicKey = publicKey;
    this.signature = signature;
    this.memo = memo;
    this.connectionId = connectionId;
    this.version = version; // 1 = ECDSA only (v3 legacy), 2 = hybrid ECDSA+ML-DSA
    this.pqPublicKey = pqPublicKey;
    this.pqSignature = pqSignature;
  }
  get isMint() { return this.from === null; }
  hash() {
    const base = [PROTOCOL, this.type, this.from, this.to, this.amount,
      this.timestamp, this.memo, this.connectionId];
    if (this.version >= 2) base.push('v2', this.pqPublicKey);
    return sha256(base.join('|'));
  }
  shapeError() {
    if (!['transfer', 'connection-mint', 'founder-allocation', 'founding-bonus'].includes(this.type))
      return 'Unknown transaction type';
    if (![1, 2].includes(this.version)) return 'Unknown transaction version';
    if (!isValidAddress(this.to)) return 'Recipient address is invalid';
    if (typeof this.amount !== 'number' || !Number.isFinite(this.amount))
      return 'Amount must be a number';
    if (this.amount <= 0) return 'Amount must be greater than zero';
    if (this.amount > MAX_AMOUNT) return 'Amount exceeds maximum';
    if (Math.abs(this.amount * 1e6 - Math.round(this.amount * 1e6)) > 1e-6)
      return 'Amount has too many decimal places (max 6)';
    const tsErr = timestampError(this.timestamp);
    if (tsErr) return tsErr;
    if (this.type === 'transfer') {
      if (!isValidAddress(this.from)) return 'Sender address is invalid';
      if (this.from === this.to) return 'You cannot send coins to yourself';
      if (!this.signature) return 'Transaction is not signed';
      if (!this.publicKey || addressFromPublicKey(this.publicKey) !== this.from)
        return 'Public key does not match sender address';
      if (this.version >= 2 && (!this.pqPublicKey || !this.pqSignature))
        return 'Hybrid (v2) transaction needs ML-DSA public key and signature';
    } else if (this.type === 'founding-bonus') {
      // Protocol-enforced disbursement from the founder allocation. No
      // signature: legitimacy is recomputed exactly during replay validation
      // (right person, right amount, right founding number, once ever) —
      // exactly like connection mints. Any deviation fails validation.
      if (!isValidAddress(this.from)) return 'Founding bonus sender is invalid';
      if (![FOUNDING_TIER1_BONUS, FOUNDING_TIER2_BONUS].includes(this.amount))
        return 'Founding bonus amount must be 5 CC (tier 1) or 1 CC (tier 2)';
      if (!this.connectionId) return 'Founding bonus must reference its founder connection';
    } else if (this.from !== null) {
      return 'Mint transactions must have no sender';
    }
    if (this.type === 'connection-mint' && !this.connectionId)
      return 'Connection mint must reference its connection';
    return null;
  }
  async isValid() {
    if (this.shapeError()) return false;
    if (this.isMint || this.type === 'founding-bonus') return true; // checked by replay in validate()
    if (this.version >= 2)
      return hybridVerify({ publicKey: this.publicKey, pqPublicKey: this.pqPublicKey,
        signature: this.signature, pqSignature: this.pqSignature }, this.hash());
    return verify(this.publicKey, this.signature, this.hash());
  }
  toJSON() { return { ...this }; }
  static fromJSON(o) { return new Transaction(o); }
}

// ---------------------------------------------------------------------------
// Connection events — the mining action. Mutually signed, unique pair, ever.
// ---------------------------------------------------------------------------
export class ConnectionEvent {
  constructor({ a, b, publicKeyA, publicKeyB, signatureA = null, signatureB = null,
                timestamp = Date.now(), version = 1,
                pqPublicKeyA = null, pqPublicKeyB = null,
                pqSignatureA = null, pqSignatureB = null }) {
    // Canonical order: the pair is unordered, so sort addresses. This kills
    // duplicate-pair tricks via swapping a/b or case/encoding games (the
    // address format itself is strict lowercase hex).
    if (a && b && a > b) {
      [a, b] = [b, a];
      [publicKeyA, publicKeyB] = [publicKeyB, publicKeyA];
      [signatureA, signatureB] = [signatureB, signatureA];
      [pqPublicKeyA, pqPublicKeyB] = [pqPublicKeyB, pqPublicKeyA];
      [pqSignatureA, pqSignatureB] = [pqSignatureB, pqSignatureA];
    }
    this.a = a; this.b = b;
    this.publicKeyA = publicKeyA; this.publicKeyB = publicKeyB;
    this.signatureA = signatureA; this.signatureB = signatureB;
    this.timestamp = timestamp;
    this.version = version; // 1 = ECDSA only (v3 legacy), 2 = hybrid ECDSA+ML-DSA
    this.pqPublicKeyA = pqPublicKeyA; this.pqPublicKeyB = pqPublicKeyB;
    this.pqSignatureA = pqSignatureA; this.pqSignatureB = pqSignatureB;
  }
  get pairKey() { return pairKey(this.a, this.b); }
  /** The exact payload both parties sign. Domain-separated, binds both
   *  addresses, both public keys and the timestamp — a signature cannot be
   *  replayed for a different pair, person or moment. */
  signingPayload() {
    const base = [PROTOCOL, 'connection', this.a, this.b,
      this.publicKeyA, this.publicKeyB, this.timestamp];
    // v2 binds both ML-DSA public keys into what both parties sign, so a
    // PQ key cannot be swapped after the fact.
    if (this.version >= 2) base.push('v2', this.pqPublicKeyA, this.pqPublicKeyB);
    return sha256(base.join('|'));
  }
  get id() { return this.signingPayload(); }
  shapeError() {
    if (!isValidAddress(this.a) || !isValidAddress(this.b)) return 'Connection address is invalid';
    if (this.a === this.b) return 'You cannot connect to yourself';
    if (!this.publicKeyA || addressFromPublicKey(this.publicKeyA) !== this.a)
      return 'Public key A does not match address A';
    if (!this.publicKeyB || addressFromPublicKey(this.publicKeyB) !== this.b)
      return 'Public key B does not match address B';
    if (!this.signatureA || !this.signatureB)
      return 'Connection needs BOTH signatures (mutual confirmation)';
    if (![1, 2].includes(this.version)) return 'Unknown connection version';
    if (this.version >= 2 &&
        (!this.pqPublicKeyA || !this.pqPublicKeyB || !this.pqSignatureA || !this.pqSignatureB))
      return 'Hybrid (v2) connection needs ML-DSA keys and signatures from BOTH people';
    return timestampError(this.timestamp);
  }
  async isValid() {
    if (this.shapeError()) return false;
    const payload = this.signingPayload();
    if (this.version >= 2) {
      return (await hybridVerify({ publicKey: this.publicKeyA, pqPublicKey: this.pqPublicKeyA,
                signature: this.signatureA, pqSignature: this.pqSignatureA }, payload)) &&
             (await hybridVerify({ publicKey: this.publicKeyB, pqPublicKey: this.pqPublicKeyB,
                signature: this.signatureB, pqSignature: this.pqSignatureB }, payload));
    }
    return (await verify(this.publicKeyA, this.signatureA, payload)) &&
           (await verify(this.publicKeyB, this.signatureB, payload));
  }
  toJSON() { return { ...this }; }
  static fromJSON(o) { return new ConnectionEvent(o); }
}

// ---------------------------------------------------------------------------
// Tier attestations (optional KYC). Only a flag is recorded — never documents.
// An attestation is valid only if signed by a trusted attestor (the founder
// by default; in production a KYC provider). Self-attestation is worthless.
// ---------------------------------------------------------------------------
export class TierAttestation {
  constructor({ address, publicKey, tier, attestor, attestorPublicKey,
                signature = null, timestamp = Date.now() }) {
    this.address = address; this.publicKey = publicKey; this.tier = tier;
    this.attestor = attestor; this.attestorPublicKey = attestorPublicKey;
    this.signature = signature; this.timestamp = timestamp;
  }
  signingPayload() {
    return sha256([PROTOCOL, 'tier-attestation', this.address, this.tier,
      this.attestor, this.timestamp].join('|'));
  }
  get id() { return this.signingPayload(); }
  shapeError(trustedAttestors) {
    if (!isValidAddress(this.address)) return 'Attestation address is invalid';
    if (!this.publicKey || addressFromPublicKey(this.publicKey) !== this.address)
      return 'Attestation public key does not match address';
    if (![1, 2].includes(this.tier)) return 'Tier must be 1 or 2';
    if (!isValidAddress(this.attestor) || !trustedAttestors.has(this.attestor))
      return 'Attestor is not trusted (self-attestation does not count)';
    if (this.attestor === this.address) return 'You cannot attest yourself';
    if (!this.attestorPublicKey || addressFromPublicKey(this.attestorPublicKey) !== this.attestor)
      return 'Attestor public key does not match attestor address';
    if (!this.signature) return 'Attestation is not signed';
    return timestampError(this.timestamp);
  }
  async isValid(trustedAttestors) {
    if (this.shapeError(trustedAttestors)) return false;
    return verify(this.attestorPublicKey, this.signature, this.signingPayload());
  }
  toJSON() { return { ...this }; }
  static fromJSON(o) { return new TierAttestation(o); }
}

// ---------------------------------------------------------------------------
// Referral declarations (v3.1). The invitee signs "X invited me" once, ever,
// before becoming established. The inviter earns REFERRAL_CREDIT only when
// the invitee actually becomes established — never on signup — so inviting
// bots/alts pays nothing. Credit (and any coin it completes) is recomputed
// during replay validation.
// ---------------------------------------------------------------------------
export class ReferralEvent {
  constructor({ invitee, referrer, publicKey, signature = null,
                timestamp = Date.now(), version = 1,
                pqPublicKey = null, pqSignature = null }) {
    this.invitee = invitee; this.referrer = referrer;
    this.publicKey = publicKey; this.signature = signature;
    this.timestamp = timestamp; this.version = version;
    this.pqPublicKey = pqPublicKey; this.pqSignature = pqSignature;
  }
  signingPayload() {
    const base = [PROTOCOL, 'referral', this.invitee, this.referrer, this.timestamp];
    if (this.version >= 2) base.push('v2', this.pqPublicKey);
    return sha256(base.join('|'));
  }
  get id() { return this.signingPayload(); }
  shapeError() {
    if (!isValidAddress(this.invitee) || !isValidAddress(this.referrer))
      return 'Referral address is invalid';
    if (this.invitee === this.referrer) return 'You cannot refer yourself';
    if (!this.publicKey || addressFromPublicKey(this.publicKey) !== this.invitee)
      return 'Referral public key does not match invitee address';
    if (!this.signature) return 'Referral is not signed by the invitee';
    if (![1, 2].includes(this.version)) return 'Unknown referral version';
    if (this.version >= 2 && (!this.pqPublicKey || !this.pqSignature))
      return 'Hybrid (v2) referral needs ML-DSA public key and signature';
    return timestampError(this.timestamp);
  }
  async isValid() {
    if (this.shapeError()) return false;
    if (this.version >= 2)
      return hybridVerify({ publicKey: this.publicKey, pqPublicKey: this.pqPublicKey,
        signature: this.signature, pqSignature: this.pqSignature }, this.signingPayload());
    return verify(this.publicKey, this.signature, this.signingPayload());
  }
  toJSON() { return { ...this }; }
  static fromJSON(o) { return new ReferralEvent(o); }
}

// ---------------------------------------------------------------------------
// Connection graph state: weights, established rule, credits, difficulty.
// Replayed deterministically from genesis during validation, so mint amounts
// in blocks can be recomputed and compared — forged mints are caught.
// ---------------------------------------------------------------------------
export class ConnectionState {
  constructor({ founderAddress = FOUNDER_ADDRESS,
                baseline = BASELINE_CONNECTIONS_PER_COIN,
                targetMintIntervalMs = TARGET_MINT_INTERVAL_MS,
                adjustmentWindow = ADJUSTMENT_WINDOW } = {}) {
    this.founderAddress = founderAddress;
    this.baseline = baseline;
    this.targetMintIntervalMs = targetMintIntervalMs;
    this.adjustmentWindow = adjustmentWindow;
    this.adjacency = new Map(); // address -> Set of addresses
    this.tiers = new Map();     // address -> 0|1|2
    this.credits = new Map();   // address -> unredeemed minting credit
    this.seenPairs = new Set();
    this.seenAttestations = new Set();
    this.foundingBadges = new Map(); // address -> { number, tier } (direct founder connections)
    this.foundingCount = 0;
    this.referrals = new Map();      // invitee -> { referrer, id, paid }
    this._establishedEver = new Set();
    this.connectionsPerCoin = baseline; // current difficulty
    this.mintTimestamps = [];   // timestamps of connection-minted coins
    this._mintsSinceAdjustment = 0;
    this._weightsCache = null;
    this.addNode(founderAddress);
  }
  addNode(address) {
    if (!this.adjacency.has(address)) { this.adjacency.set(address, new Set()); this._weightsCache = null; }
  }
  degree(address) { return this.adjacency.get(address)?.size ?? 0; }
  tierOf(address) { return this.tiers.get(address) ?? 0; }

  /** Local clustering coefficient: how clique-like a person's neighbourhood is. */
  clustering(address) {
    const nbrs = [...(this.adjacency.get(address) ?? [])];
    if (nbrs.length < 2) return 0;
    let links = 0;
    for (let i = 0; i < nbrs.length; i++)
      for (let j = i + 1; j < nbrs.length; j++)
        if (this.adjacency.get(nbrs[i])?.has(nbrs[j])) links++;
    return links / ((nbrs.length * (nbrs.length - 1)) / 2);
  }

  /**
   * Network weight for every known address.
   * weight = PageRank (scaled so the average person = 1)
   *        × diversity factor (1 − 0.9·clustering²; bot cliques collapse)
   *        × tier multiplier (proven humans weigh more).
   */
  weights() {
    if (this._weightsCache) return this._weightsCache;
    const nodes = [...this.adjacency.keys()];
    const n = nodes.length;
    const rank = new Map(nodes.map((id) => [id, 1 / n]));
    const damping = 0.85;
    for (let iter = 0; iter < 100; iter++) {
      const next = new Map(nodes.map((id) => [id, (1 - damping) / n]));
      let dangling = 0;
      for (const id of nodes) {
        const nbrs = this.adjacency.get(id);
        if (nbrs.size === 0) { dangling += rank.get(id); continue; }
        const share = (damping * rank.get(id)) / nbrs.size;
        for (const nb of nbrs) next.set(nb, next.get(nb) + share);
      }
      for (const id of nodes) next.set(id, next.get(id) + (damping * dangling) / n);
      let delta = 0;
      for (const id of nodes) delta += Math.abs(next.get(id) - rank.get(id));
      for (const id of nodes) rank.set(id, next.get(id));
      if (delta < 1e-10) break;
    }
    const weights = new Map();
    for (const id of nodes) {
      const diversity = 1 - 0.9 * this.clustering(id) ** 2;
      weights.set(id, rank.get(id) * n * diversity * TIER_MULTIPLIERS[this.tierOf(id)]);
    }
    this._weightsCache = weights;
    return weights;
  }
  weightOf(address) { return this.weights().get(address) ?? 0; }

  /**
   * Established = a real, embedded person, not a fresh alt or bot:
   * at least 3 connections, at least 3 of those neighbours themselves
   * connected (degree ≥ 3 — kills bot stars with leaf accounts), enough
   * network weight, and a neighbourhood that is not one dense clique.
   */
  isEstablished(address) {
    if (address === this.founderAddress) return true;
    const nbrs = [...(this.adjacency.get(address) ?? [])];
    if (nbrs.length < 3) return false;
    if (nbrs.filter((nb) => this.degree(nb) >= 3).length < 3) return false;
    if (this.clustering(address) > 0.85) return false;
    return this.weightOf(address) >= 0.45;
  }

  /** Trust in a whole component: full if it contains the founder or an
   *  ID-verified (Tier 2) person, near-full with phone-verified, low if it is
   *  a purely anonymous island (possible Sybil ring — earns slowly). */
  componentTrust(address) {
    const seen = new Set([address]);
    const queue = [address];
    let hasTier1 = false;
    while (queue.length) {
      const id = queue.pop();
      if (id === this.founderAddress || this.tierOf(id) === 2) return 1;
      if (this.tierOf(id) === 1) hasTier1 = true;
      for (const nb of this.adjacency.get(id) ?? [])
        if (!seen.has(nb)) { seen.add(nb); queue.push(nb); }
    }
    return hasTier1 ? 0.85 : 0.4;
  }

  /** Minting credit earned by connecting TO `counterparty` (0 if they are
   *  not established). Average established person ≈ 1 credit; a celebrity
   *  caps at MAX_CREDIT_PER_CONNECTION. */
  creditFor(counterparty) {
    if (!this.isEstablished(counterparty)) return 0;
    const raw = this.weightOf(counterparty) / 0.85;
    return clamp(raw, 0, MAX_CREDIT_PER_CONNECTION) * this.componentTrust(counterparty);
  }

  applyAttestation(att) {
    if (this.seenAttestations.has(att.id)) throw new Error('Duplicate attestation (replay)');
    if (att.tier <= this.tierOf(att.address)) throw new Error('Tier can only be upgraded');
    this.seenAttestations.add(att.id);
    this.addNode(att.address);
    this.tiers.set(att.address, att.tier);
    this._weightsCache = null;
  }

  /** Record a referral declaration. Rejected if the invitee already has a
   *  referrer or is already established (credit is for bringing NEW people
   *  in, not for claiming established ones after the fact). */
  applyReferral(event) {
    if (this.referrals.has(event.invitee))
      throw new Error('Invitee already has a referrer — referrals are once, ever');
    if (this.isEstablished(event.invitee))
      throw new Error('Invitee is already established — referral must be declared before that');
    this.addNode(event.invitee); this.addNode(event.referrer);
    this.referrals.set(event.invitee, { referrer: event.referrer, id: event.id, paid: false });
  }
  foundingBadgeOf(address) { return this.foundingBadges.get(address) ?? null; }
  foundingSpotsRemaining() {
    return Math.max(0, FOUNDING_TIER1_LIMIT - Math.min(this.foundingCount, FOUNDING_TIER1_LIMIT));
  }

  /** Add credit to a person; returns mint records for whole coins completed. */
  _addCredit(person, credit, connectionId, timestamp, mints) {
    if (credit <= 0) return;
    const total = (this.credits.get(person) ?? 0) + credit;
    const coins = Math.floor(total / this.connectionsPerCoin);
    this.credits.set(person, round6(total - coins * this.connectionsPerCoin));
    if (coins > 0) {
      mints.push({ to: person, amount: coins, connectionId });
      for (let i = 0; i < coins; i++) this._recordMint(timestamp);
    }
  }

  /**
   * Apply a (signature-verified) connection. Returns mint records
   * [{to, amount, connectionId}] — whole coins only; leftover credit carries.
   * Credits are computed from the graph BEFORE this connection, so a
   * connection cannot bootstrap its own counterparty into "established".
   */
  applyConnection(event) {
    if (this.seenPairs.has(event.pairKey))
      throw new Error('This pair has already connected — connections mint only once, ever');
    const creditA = this.creditFor(event.b); // A earns based on B's weight
    const creditB = this.creditFor(event.a);
    this.seenPairs.add(event.pairKey);
    this.addNode(event.a); this.addNode(event.b);
    this.adjacency.get(event.a).add(event.b);
    this.adjacency.get(event.b).add(event.a);
    this._weightsCache = null;

    const mints = [];
    this._addCredit(event.a, creditA, event.id, event.timestamp, mints);
    this._addCredit(event.b, creditB, event.id, event.timestamp, mints);

    // Founding Programme: a direct connection to the founder earns the other
    // person a numbered badge (+ bonus from the founder allocation) if they
    // are within the first FOUNDING_TIER2_LIMIT. Order is chain order —
    // deterministic under replay. The founder's own weight is NOT rigged.
    const bonuses = [];
    const founderPeer = event.a === this.founderAddress ? event.b
      : event.b === this.founderAddress ? event.a : null;
    if (founderPeer && !this.foundingBadges.has(founderPeer)) {
      this.foundingCount++;
      const number = this.foundingCount;
      if (number <= FOUNDING_TIER2_LIMIT) {
        const tier = number <= FOUNDING_TIER1_LIMIT ? 1 : 2;
        this.foundingBadges.set(founderPeer, { number, tier });
        bonuses.push({
          to: founderPeer,
          amount: tier === 1 ? FOUNDING_TIER1_BONUS : FOUNDING_TIER2_BONUS,
          connectionId: event.id, number, tier,
        });
      }
    }

    // Referral payout: anyone who has JUST become established (endpoints or
    // their neighbours — the only people whose status this connection can
    // change) triggers REFERRAL_CREDIT to their declared referrer, once.
    const candidates = new Set([event.a, event.b,
      ...(this.adjacency.get(event.a) ?? []), ...(this.adjacency.get(event.b) ?? [])]);
    for (const person of [...candidates].sort()) {
      if (this._establishedEver.has(person) || !this.isEstablished(person)) continue;
      this._establishedEver.add(person);
      const ref = this.referrals.get(person);
      if (ref && !ref.paid) {
        ref.paid = true;
        this._addCredit(ref.referrer, REFERRAL_CREDIT, ref.id, event.timestamp, mints);
      }
    }
    return { mints, bonuses };
  }

  /** Difficulty adjustment: every `adjustmentWindow` minted coins, compare
   *  the actual timespan with the target. Minting too fast (high demand)
   *  raises connections-per-coin; too slow eases it. Factor clamped to
   *  [0.5, 2] per window and difficulty bounded — timing games can only
   *  move it slowly, and waiting is legitimate (that IS lower demand). */
  _recordMint(timestamp) {
    this.mintTimestamps.push(timestamp);
    this._mintsSinceAdjustment++;
    if (this._mintsSinceAdjustment < this.adjustmentWindow) return;
    const window = this.mintTimestamps.slice(-this.adjustmentWindow);
    const actual = Math.max(window[window.length - 1] - window[0], 1);
    const expected = (this.adjustmentWindow - 1) * this.targetMintIntervalMs;
    const factor = clamp(expected / actual, 0.5, 2);
    this.connectionsPerCoin = clamp(
      round6(this.connectionsPerCoin * factor),
      MIN_CONNECTIONS_PER_COIN, MAX_CONNECTIONS_PER_COIN);
    this._mintsSinceAdjustment = 0;
  }
}

// ---------------------------------------------------------------------------
// Blocks (light PoW seal for tamper-evidence; no mining reward)
// ---------------------------------------------------------------------------
export class Block {
  constructor({ index, timestamp = Date.now(), transactions = [], connections = [],
                attestations = [], referrals = [], previousHash = '0', nonce = 0 }) {
    this.index = index;
    this.timestamp = timestamp;
    this.transactions = transactions.map((t) => (t instanceof Transaction ? t : Transaction.fromJSON(t)));
    this.connections = connections.map((c) => (c instanceof ConnectionEvent ? c : ConnectionEvent.fromJSON(c)));
    this.attestations = attestations.map((a) => (a instanceof TierAttestation ? a : TierAttestation.fromJSON(a)));
    this.referrals = referrals.map((r) => (r instanceof ReferralEvent ? r : ReferralEvent.fromJSON(r)));
    this.previousHash = previousHash;
    this.nonce = nonce;
    this.hash = this.calculateHash();
  }
  calculateHash() {
    const parts = [
      ...this.transactions.map((t) => t.hash() + (t.signature ?? '') + (t.pqSignature ?? '')),
      ...this.connections.map((c) => c.id + c.signatureA + c.signatureB +
        (c.pqSignatureA ?? '') + (c.pqSignatureB ?? '')),
      ...this.attestations.map((a) => a.id + a.signature),
      ...this.referrals.map((r) => r.id + r.signature + (r.pqSignature ?? '')),
    ].join(',');
    return sha256([PROTOCOL, this.index, this.timestamp, this.previousHash, this.nonce, parts].join('|'));
  }
  seal(difficulty = DEFAULT_DIFFICULTY) {
    const target = '0'.repeat(difficulty);
    while (!this.hash.startsWith(target)) { this.nonce++; this.hash = this.calculateHash(); }
    return this;
  }
  mine(difficulty) { return this.seal(difficulty); } // v2 alias
  toJSON() {
    return { ...this,
      transactions: this.transactions.map((t) => t.toJSON()),
      connections: this.connections.map((c) => c.toJSON()),
      attestations: this.attestations.map((a) => a.toJSON()),
      referrals: this.referrals.map((r) => r.toJSON()) };
  }
  static fromJSON(o) {
    const b = new Block(o);
    b.hash = o.hash; // keep stored hash so validation can detect tampering
    return b;
  }
}

// ---------------------------------------------------------------------------
// The chain
// ---------------------------------------------------------------------------
export class Blockchain {
  constructor({ difficulty = DEFAULT_DIFFICULTY, founderAddress = FOUNDER_ADDRESS,
                trustedAttestors = [], baseline = BASELINE_CONNECTIONS_PER_COIN,
                targetMintIntervalMs = TARGET_MINT_INTERVAL_MS,
                adjustmentWindow = ADJUSTMENT_WINDOW } = {}) {
    this.difficulty = difficulty;
    this.founderAddress = founderAddress;
    this.trustedAttestors = new Set([founderAddress, ...trustedAttestors]);
    this.params = { baseline, targetMintIntervalMs, adjustmentWindow };
    this.pendingTransactions = [];
    this.pendingConnections = [];
    this.pendingAttestations = [];
    this.pendingReferrals = [];
    this.chain = [this.#genesis()];
    this._state = null; // cached replayed ConnectionState (confirmed + pending)
  }
  #genesis() {
    const allocation = new Transaction({
      type: 'founder-allocation', from: null, to: this.founderAddress,
      amount: FOUNDER_ALLOCATION, timestamp: GENESIS_TIMESTAMP,
      memo: 'Founder allocation (transparent genesis seeding — see WHITEPAPER.md)',
    });
    return new Block({ index: 0, timestamp: GENESIS_TIMESTAMP,
      transactions: [allocation], previousHash: '0' }).seal(this.difficulty);
  }
  get latestBlock() { return this.chain[this.chain.length - 1]; }
  get height() { return this.chain.length - 1; }
  get totalSupply() {
    return this.chain.reduce((sum, b) =>
      sum + b.transactions.filter((t) => t.isMint).reduce((s, t) => s + t.amount, 0), 0);
  }
  get connectionMintedSupply() {
    return this.chain.reduce((sum, b) =>
      sum + b.transactions.filter((t) => t.type === 'connection-mint')
        .reduce((s, t) => s + t.amount, 0), 0);
  }

  balanceOf(address) {
    let balance = 0;
    for (const block of this.chain)
      for (const tx of block.transactions) {
        if (tx.from === address) balance -= tx.amount;
        if (tx.to === address) balance += tx.amount;
      }
    return round6(balance);
  }
  availableBalance(address) {
    const committed = this.pendingTransactions
      .filter((t) => t.from === address).reduce((s, t) => s + t.amount, 0);
    return round6(this.balanceOf(address) - committed);
  }

  /** Replay confirmed chain (+ optionally pending) into a ConnectionState. */
  replayState({ includePending = false } = {}) {
    const state = new ConnectionState({ founderAddress: this.founderAddress, ...this.params });
    const applyBlock = (block) => {
      for (const att of block.attestations) state.applyAttestation(att);
      for (const ref of block.referrals ?? []) state.applyReferral(ref);
      for (const conn of block.connections) state.applyConnection(conn);
    };
    for (const block of this.chain) applyBlock(block);
    if (includePending) {
      for (const att of this.pendingAttestations) state.applyAttestation(att);
      for (const ref of this.pendingReferrals) state.applyReferral(ref);
      for (const conn of this.pendingConnections) state.applyConnection(conn);
    }
    return state;
  }
  /** Current state including pending — for UI weight/difficulty display. */
  get state() {
    if (!this._state) this._state = this.replayState({ includePending: true });
    return this._state;
  }
  get connectionsPerCoin() { return this.state.connectionsPerCoin; }
  weightOf(address) { return this.state.weightOf(address); }
  isEstablished(address) { return this.state.isEstablished(address); }
  tierOf(address) { return this.state.tierOf(address); }
  creditOf(address) { return this.state.credits.get(address) ?? 0; }
  connectionsOf(address) { return [...(this.state.adjacency.get(address) ?? [])]; }
  foundingBadgeOf(address) { return this.state.foundingBadgeOf(address); }
  get foundingCount() { return this.state.foundingCount; }
  foundingSpotsRemaining() { return this.state.foundingSpotsRemaining(); }
  mintHistory() {
    return this.chain.flatMap((b) => b.transactions
      .filter((t) => t.type === 'connection-mint')
      .map((t) => ({ block: b.index, to: t.to, amount: t.amount, timestamp: t.timestamp })));
  }

  async addTransaction(tx) {
    const shape = tx.shapeError();
    if (shape) throw new Error(shape);
    if (tx.isMint) throw new Error('Coins are minted by connections, not sent');
    if (tx.type === 'founding-bonus')
      throw new Error('Founding bonuses are paid by the protocol from the founder allocation, not sent manually');
    if (!(await tx.isValid())) throw new Error('Invalid signature — transaction rejected');
    if (this.availableBalance(tx.from) < tx.amount)
      throw new Error(`Insufficient balance: you have ${this.availableBalance(tx.from)} CC available`);
    this.pendingTransactions.push(tx);
    return tx;
  }

  /** Queue a mutually-signed connection. Rejects duplicates (confirmed or
   *  pending), self-connections, forged/missing signatures, stale/future
   *  timestamps. Returns the credit each side will earn when sealed. */
  async addConnection(event, { now = Date.now() } = {}) {
    const shape = event.shapeError();
    if (shape) throw new Error(shape);
    if (event.timestamp > now + 2 * 60 * 60 * 1000)
      throw new Error('Connection timestamp is in the future');
    if (event.timestamp < this.latestBlock.timestamp && this.height > 0)
      throw new Error('Connection timestamp predates the latest block');
    if (!(await event.isValid()))
      throw new Error('Invalid connection signature — both people must sign');
    const state = this.state; // includes pending: double-mint in two blocks is impossible
    if (state.seenPairs.has(event.pairKey))
      throw new Error('This pair has already connected — connections mint only once, ever');
    const preview = { creditA: state.creditFor(event.b), creditB: state.creditFor(event.a) };
    this.pendingConnections.push(event);
    this._state = null;
    return preview;
  }

  async addAttestation(att) {
    if (!(await att.isValid(this.trustedAttestors)))
      throw new Error(att.shapeError(this.trustedAttestors) ?? 'Invalid attestation signature');
    const state = this.state;
    if (state.seenAttestations.has(att.id)) throw new Error('Duplicate attestation (replay)');
    if (att.tier <= state.tierOf(att.address)) throw new Error('Tier can only be upgraded');
    this.pendingAttestations.push(att);
    this._state = null;
    return att;
  }

  /** Queue a referral declaration (invitee-signed). */
  async addReferral(event) {
    if (!(await event.isValid()))
      throw new Error(event.shapeError() ?? 'Invalid referral signature');
    const state = this.state; // includes pending: duplicates are impossible
    if (state.referrals.has(event.invitee))
      throw new Error('Invitee already has a referrer — referrals are once, ever');
    if (state.isEstablished(event.invitee))
      throw new Error('Invitee is already established — referral must be declared before that');
    this.pendingReferrals.push(event);
    this._state = null;
    return event;
  }

  /**
   * Seal pending transfers/connections/attestations/referrals into a block. Connection
   * mints are computed by replaying state in order and appended as mint
   * transactions. No mining reward — sealing pays nothing.
   */
  sealBlock({ timestamp = Date.now() } = {}) {
    if (timestamp < this.latestBlock.timestamp)
      throw new Error('Block timestamp cannot go backwards');
    const state = this.replayState();
    for (const att of this.pendingAttestations) state.applyAttestation(att);
    for (const ref of this.pendingReferrals) state.applyReferral(ref);
    const mintTxs = [];
    for (const conn of this.pendingConnections) {
      const { mints, bonuses } = state.applyConnection(conn);
      for (const mint of mints) {
        mintTxs.push(new Transaction({
          type: 'connection-mint', from: null, to: mint.to, amount: mint.amount,
          timestamp: conn.timestamp, connectionId: mint.connectionId,
          memo: 'Minted by human connection',
        }));
      }
      for (const bonus of bonuses) {
        mintTxs.push(new Transaction({
          type: 'founding-bonus', from: this.founderAddress, to: bonus.to,
          amount: bonus.amount, timestamp: conn.timestamp,
          connectionId: bonus.connectionId,
          memo: `Founding Connector #${bonus.number} bonus (from founder allocation)`,
        }));
      }
    }
    const block = new Block({
      index: this.chain.length, timestamp,
      transactions: [...this.pendingTransactions, ...mintTxs],
      connections: this.pendingConnections,
      attestations: this.pendingAttestations,
      referrals: this.pendingReferrals,
      previousHash: this.latestBlock.hash,
    }).seal(this.difficulty);
    this.chain.push(block);
    this.pendingTransactions = [];
    this.pendingConnections = [];
    this.pendingAttestations = [];
    this.pendingReferrals = [];
    this.pendingReferrals = [];
    this._state = null;
    return block;
  }
  minePendingTransactions(_minerAddress, opts) { return this.sealBlock(opts); } // v2 alias, no reward

  /**
   * Full validation by replay: genesis founder allocation pinned, hashes,
   * PoW seal, links, monotonic timestamps, every signature (transfers,
   * both connection signatures, attestations from trusted attestors only),
   * pair uniqueness, tier upgrades only, mint amounts recomputed exactly,
   * no negative balances. Returns { valid, errors[] }.
   */
  async validate({ now = Date.now(), expectedGenesisHash = null } = {}) {
    const errors = [];
    const balances = new Map();
    const target = '0'.repeat(this.difficulty);
    const state = new ConnectionState({ founderAddress: this.founderAddress, ...this.params });
    if (this.params.baseline !== BASELINE_CONNECTIONS_PER_COIN)
      errors.push('Protocol baseline connections-per-coin must be 4');
    if (expectedGenesisHash && this.chain[0]?.hash !== expectedGenesisHash)
      errors.push('Genesis hash does not match the pinned genesis (different chain/fork)');

    for (let i = 0; i < this.chain.length; i++) {
      const block = this.chain[i];
      if (block.index !== i) errors.push(`Block ${i}: index mismatch`);
      if (block.hash !== block.calculateHash())
        errors.push(`Block ${i}: hash does not match contents (tampered?)`);
      if (!block.hash.startsWith(target)) errors.push(`Block ${i}: proof-of-work seal missing`);
      if (timestampError(block.timestamp)) errors.push(`Block ${i}: invalid timestamp`);
      if (block.timestamp > now + 2 * 60 * 60 * 1000)
        errors.push(`Block ${i}: timestamp is in the future`);
      if (i > 0 && block.timestamp < this.chain[i - 1].timestamp)
        errors.push(`Block ${i}: timestamp goes backwards`);
      if (i === 0) {
        if (block.previousHash !== '0') errors.push('Genesis block: previousHash must be "0"');
        const allocs = block.transactions.filter((t) => t.type === 'founder-allocation');
        if (block.transactions.length !== 1 || allocs.length !== 1 ||
            allocs[0].to !== this.founderAddress || allocs[0].amount !== FOUNDER_ALLOCATION)
          errors.push(`Genesis block: must contain exactly the ${FOUNDER_ALLOCATION} CC founder allocation`);
        if (block.connections.length || block.attestations.length || (block.referrals ?? []).length)
          errors.push('Genesis block: must contain no connections, attestations or referrals');
      } else if (block.previousHash !== this.chain[i - 1].hash) {
        errors.push(`Block ${i}: previousHash does not link to block ${i - 1}`);
      }

      // Attestations first (they affect weights), then connections + mints.
      for (const att of block.attestations) {
        if (!(await att.isValid(this.trustedAttestors))) {
          errors.push(`Block ${i}: invalid tier attestation (${att.shapeError(this.trustedAttestors) ?? 'bad signature'})`);
          continue;
        }
        try { state.applyAttestation(att); }
        catch (e) { errors.push(`Block ${i}: ${e.message}`); }
      }
      for (const ref of block.referrals ?? []) {
        if (!(await ref.isValid())) {
          errors.push(`Block ${i}: invalid referral (${ref.shapeError() ?? 'bad signature'})`);
          continue;
        }
        if (ref.timestamp > block.timestamp)
          errors.push(`Block ${i}: referral timestamp after block timestamp`);
        try { state.applyReferral(ref); }
        catch (e) { errors.push(`Block ${i}: ${e.message}`); }
      }
      const expectedMints = [];
      const expectedBonuses = [];
      for (const conn of block.connections) {
        if (!(await conn.isValid())) {
          errors.push(`Block ${i}: invalid connection (${conn.shapeError() ?? 'bad signature'})`);
          continue;
        }
        if (conn.timestamp > block.timestamp)
          errors.push(`Block ${i}: connection timestamp after block timestamp`);
        try {
          const { mints, bonuses } = state.applyConnection(conn);
          expectedMints.push(...mints);
          expectedBonuses.push(...bonuses);
        } catch (e) { errors.push(`Block ${i}: ${e.message}`); }
      }
      const actualMints = block.transactions.filter((t) => t.type === 'connection-mint')
        .map((t) => ({ to: t.to, amount: t.amount, connectionId: t.connectionId }));
      const mintKey = (m) => `${m.to}|${m.amount}|${m.connectionId}`;
      if (expectedMints.map(mintKey).sort().join(';') !== actualMints.map(mintKey).sort().join(';'))
        errors.push(`Block ${i}: connection mints do not match recomputed mints (forged or missing mint)`);
      // Founding bonuses: exact recomputation — right person, amount and
      // founding connection, paid from the founder, once ever. A forged,
      // duplicated, inflated or 101st-at-tier-1 bonus fails here.
      const actualBonuses = block.transactions.filter((t) => t.type === 'founding-bonus');
      const bonusKey = (b) => `${b.from}|${b.to}|${b.amount}|${b.connectionId}`;
      const expectedBonusKeys = expectedBonuses
        .map((b) => bonusKey({ from: this.founderAddress, ...b })).sort().join(';');
      if (expectedBonusKeys !== actualBonuses.map(bonusKey).sort().join(';'))
        errors.push(`Block ${i}: founding bonuses do not match recomputed bonuses (forged, duplicated or missing bonus)`);
      if (i > 0 && block.transactions.some((t) => t.type === 'founder-allocation'))
        errors.push(`Block ${i}: founder allocation only exists in genesis`);

      for (const tx of block.transactions) {
        if (!(await tx.isValid()))
          errors.push(`Block ${i}: invalid transaction (${tx.shapeError() ?? 'bad signature'})`);
        if (!tx.isMint) {
          const bal = balances.get(tx.from) ?? 0;
          if (bal < tx.amount)
            errors.push(`Block ${i}: ${tx.from} spends ${tx.amount} CC with only ${bal} CC`);
          balances.set(tx.from, round6(bal - tx.amount));
        }
        balances.set(tx.to, round6((balances.get(tx.to) ?? 0) + tx.amount));
      }
    }
    return { valid: errors.length === 0, errors };
  }

  toJSON() {
    return {
      version: 3.1, difficulty: this.difficulty, founderAddress: this.founderAddress,
      trustedAttestors: [...this.trustedAttestors], params: this.params,
      chain: this.chain.map((b) => b.toJSON()),
      pendingTransactions: this.pendingTransactions.map((t) => t.toJSON()),
      pendingConnections: this.pendingConnections.map((c) => c.toJSON()),
      pendingAttestations: this.pendingAttestations.map((a) => a.toJSON()),
      pendingReferrals: this.pendingReferrals.map((r) => r.toJSON()),
    };
  }
  static fromJSON(data) {
    const bc = new Blockchain({
      difficulty: data.difficulty,
      founderAddress: data.founderAddress ?? FOUNDER_ADDRESS,
      trustedAttestors: data.trustedAttestors ?? [],
      ...(data.params ?? {}),
    });
    bc.chain = data.chain.map((b) => Block.fromJSON(b));
    bc.pendingTransactions = (data.pendingTransactions ?? []).map((t) => Transaction.fromJSON(t));
    bc.pendingConnections = (data.pendingConnections ?? []).map((c) => ConnectionEvent.fromJSON(c));
    bc.pendingAttestations = (data.pendingAttestations ?? []).map((a) => TierAttestation.fromJSON(a));
    bc.pendingReferrals = (data.pendingReferrals ?? []).map((r) => ReferralEvent.fromJSON(r));
    bc._state = null;
    return bc;
  }
}

/** Sign a connection with a wallet, placing the signature(s) on the correct
 *  (canonically sorted) side. Hybrid wallets produce BOTH ECDSA and ML-DSA
 *  signatures (v2 event); legacy ECDSA-only wallets produce v1. Used for the
 *  connect-request flow: one person signs, sends the event JSON, the
 *  counterparty signs, then it is submitted. */
export async function signConnection(event, wallet) {
  const payload = event.signingPayload();
  let signature, pqSignature = null;
  if (event.version >= 2) {
    ({ signature, pqSignature } = await hybridSign(wallet, payload));
  } else {
    signature = await sign(await importPrivateKey(wallet.privateKeyJwk), payload);
  }
  if (wallet.address === event.a) { event.signatureA = signature; event.pqSignatureA = pqSignature; }
  else if (wallet.address === event.b) { event.signatureB = signature; event.pqSignatureB = pqSignature; }
  else throw new Error('Wallet is not a party to this connection');
  return event;
}

/** Convenience: a fully mutually-signed connection between two wallets.
 *  Hybrid (v2) when both wallets have post-quantum keys, else legacy v1. */
export async function createSignedConnection(walletA, walletB, timestamp = Date.now()) {
  const hybrid = hasPostQuantumKeys(walletA) && hasPostQuantumKeys(walletB);
  const event = new ConnectionEvent({
    a: walletA.address, b: walletB.address,
    publicKeyA: walletA.publicKey, publicKeyB: walletB.publicKey, timestamp,
    version: hybrid ? 2 : 1,
    pqPublicKeyA: hybrid ? walletA.pqPublicKey : null,
    pqPublicKeyB: hybrid ? walletB.pqPublicKey : null,
  });
  await signConnection(event, walletA);
  await signConnection(event, walletB);
  return event;
}

/** Convenience: a tier attestation signed by a trusted attestor wallet. */
export async function createSignedAttestation(subjectWallet, tier, attestorWallet, timestamp = Date.now()) {
  const att = new TierAttestation({
    address: subjectWallet.address, publicKey: subjectWallet.publicKey, tier,
    attestor: attestorWallet.address, attestorPublicKey: attestorWallet.publicKey, timestamp,
  });
  att.signature = await sign(await importPrivateKey(attestorWallet.privateKeyJwk), att.signingPayload());
  return att;
}

/** Convenience: a hybrid-signed transfer transaction. */
export async function createSignedTransaction(wallet, to, amount, { memo = '', timestamp = Date.now() } = {}) {
  const hybrid = hasPostQuantumKeys(wallet);
  const tx = new Transaction({
    from: wallet.address, to, amount, memo, timestamp,
    publicKey: wallet.publicKey,
    version: hybrid ? 2 : 1,
    pqPublicKey: hybrid ? wallet.pqPublicKey : null,
  });
  const payload = tx.hash();
  if (hybrid) {
    const sigs = await hybridSign(wallet, payload);
    tx.signature = sigs.signature; tx.pqSignature = sigs.pqSignature;
  } else {
    tx.signature = await sign(await importPrivateKey(wallet.privateKeyJwk), payload);
  }
  return tx;
}

/** Convenience: a referral declaration signed by the invitee (hybrid if possible). */
export async function createSignedReferral(inviteeWallet, referrerAddress, timestamp = Date.now()) {
  const hybrid = hasPostQuantumKeys(inviteeWallet);
  const event = new ReferralEvent({
    invitee: inviteeWallet.address, referrer: referrerAddress,
    publicKey: inviteeWallet.publicKey, timestamp,
    version: hybrid ? 2 : 1,
    pqPublicKey: hybrid ? inviteeWallet.pqPublicKey : null,
  });
  const payload = event.signingPayload();
  if (hybrid) {
    const sigs = await hybridSign(inviteeWallet, payload);
    event.signature = sigs.signature; event.pqSignature = sigs.pqSignature;
  } else {
    event.signature = await sign(await importPrivateKey(inviteeWallet.privateKeyJwk), payload);
  }
  return event;
}
