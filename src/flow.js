// Connection Coin v3.4 — connect-link / newcomer flow (pure, testable).
//
// The canonical signed connection-request JSON
//   { a, b, publicKeyA, publicKeyB, signatureA, signatureB, timestamp, … }
// remains the core mechanism (Edward's original design), but it is fully
// automated: users tap "Yes" and never see JSON outside Advanced
// export/import. The JSON travels either
//   * inside an ML-KEM-768-encrypted relay envelope (src/relay.js), or
//   * inside an encrypted reply/done link (offline fallback), encrypted to
//     the other person's ML-KEM public key, which the connect link carries
//     so even a brand-new person's first accept is encrypted.
// A connect link itself is meant for one recipient (shared privately, e.g.
// WhatsApp) and necessarily carries the inviter's display name + public
// keys so the landing page can say "Edward wants to connect with you" and
// the newcomer's reply can be encrypted. It carries no secret material.
import {
  ConnectionEvent, ReferralEvent, signConnection, createSignedReferral,
} from './blockchain.js';
import {
  bytesToB64, b64ToBytes, addressFromPublicKey,
  encryptForRecipient, decryptWithKem, hasPostQuantumKeys, addPostQuantumKeys,
} from './crypto.js';
import {
  ensureTransportKey, connectionEnvelope, verifyConnectionSignatures,
} from './relay.js';

export const b64url = (bytes) =>
  bytesToB64(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
export const unb64url = (s) =>
  b64ToBytes(String(s).replaceAll('-', '+').replaceAll('_', '/'));

/** JSON -> base64url, so connecting is just sharing a link. */
export const encodeLinkPayload = (obj) =>
  b64url(new TextEncoder().encode(JSON.stringify(obj)));
export function decodeLinkPayload(s) {
  try { return JSON.parse(new TextDecoder().decode(unb64url(s))); }
  catch { return null; }
}

const SPKI_P256_PREFIX = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE';
export const ML_KEM_768_PUBLIC_KEY_BYTES = 1184;

/** Make sure a wallet can take part in the encrypted flow (transport +
 *  ML-KEM keys). Older wallets are upgraded in place. */
export function ensureFlowKeys(wallet) {
  if (!hasPostQuantumKeys(wallet)) addPostQuantumKeys(wallet);
  ensureTransportKey(wallet);
  return wallet;
}

/**
 * Build the connect-link payload for an inviter. Compact keys:
 * n=name, p=raw EC point (address derived from it), r=transport key,
 * i=one-time invite code, k=ML-KEM public key (raw bytes, base64url).
 * The ML-KEM key makes the link long (~1.9k chars) — the price of the
 * newcomer's first message being encrypted; see WHITEPAPER.md §9.
 */
export function buildConnectInvite({ wallet, name = null, inviteNonce = null }) {
  ensureFlowKeys(wallet);
  const point = b64ToBytes(wallet.publicKey).subarray(26); // raw EC point
  return {
    n: String(name ?? '').slice(0, 30) || null,
    p: b64url(point),
    r: b64url(Uint8Array.from(
      wallet.nostrPublicKey.match(/../g).map((h) => parseInt(h, 16)))),
    i: inviteNonce ? String(inviteNonce).slice(0, 64) : null,
    k: b64url(b64ToBytes(wallet.kemPublicKey)),
  };
}
export const connectLink = (baseUrl, invitePayload) =>
  `${baseUrl}?connect=${encodeLinkPayload(invitePayload)}`;

/** Parse a connect-link payload. Old links ({a, p: SPKI, r: hex}, no ML-KEM
 *  key) still parse with kemPublicKey=null — replies to them fall back to
 *  the legacy plaintext reply link shared privately. Tampered links
 *  (address ≠ key) are rejected. */
export function parseConnectInvite(connect) {
  try {
    if (!connect || typeof connect.p !== 'string') return null;
    let publicKey;
    if (connect.p.startsWith('MFkw')) publicKey = connect.p;        // old link
    else {
      const point = unb64url(connect.p);
      if (point.length !== 65 || point[0] !== 0x04) return null;
      publicKey = bytesToB64(new Uint8Array(
        [...b64ToBytes(SPKI_P256_PREFIX).subarray(0, 26), ...point]));
    }
    const address = addressFromPublicKey(publicKey);
    if (connect.a && connect.a !== address) return null;           // tampered link
    let nostrPublicKey = null;
    if (/^[0-9a-f]{64}$/.test(connect.r ?? '')) nostrPublicKey = connect.r;
    else if (typeof connect.r === 'string') {
      const raw = unb64url(connect.r);
      if (raw.length === 32)
        nostrPublicKey = [...raw].map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    let kemPublicKey = null;
    if (typeof connect.k === 'string') {
      const raw = unb64url(connect.k);
      if (raw.length !== ML_KEM_768_PUBLIC_KEY_BYTES) return null; // bad key = bad link
      kemPublicKey = bytesToB64(raw);
    }
    return { name: String(connect.n ?? '').slice(0, 30) || null, address, publicKey,
      nostrPublicKey, kemPublicKey,
      inviteNonce: typeof connect.i === 'string' ? connect.i.slice(0, 64) : null };
  } catch { return null; }
}

/** Where does this person stand relative to an invite? Drives the landing
 *  page: newcomer (create account), returning (Accept only),
 *  already-connected (friendly state), own-link, address-only. */
export function inviteState({ wallet = null, chain = null, invite }) {
  if (!invite?.address) return 'invalid';
  if (!wallet) return 'newcomer';
  if (invite.address === wallet.address) return 'own-link';
  if (chain?.connectionsOf(wallet.address).includes(invite.address))
    return 'already-connected';
  if (!invite.publicKey) return 'address-only';
  return 'returning';
}

const publicIdentity = (wallet, name) => ({
  address: wallet.address, publicKey: wallet.publicKey,
  name: name ?? null, nostrPublicKey: wallet.nostrPublicKey ?? null,
  kemPublicKey: wallet.kemPublicKey ?? null,
});

/**
 * The newcomer/returning accept step, automated: half-sign the canonical
 * connection-request JSON, sign a referral declaration for the inviter
 * (once, before establishing), encrypt the accept to the inviter for relay
 * delivery, and build an encrypted reply-link payload as the offline
 * fallback. The user sees none of this — one Accept tap.
 * Returns { status, event, referral, envelope, replyPayload } where
 * envelope is null when relay delivery is impossible (old link / no keys)
 * and replyPayload is the object to encode into the ?accept= link.
 */
export async function prepareAccept({ wallet, name = null, invite, chain = null,
                                      timestamp = Date.now() }) {
  ensureFlowKeys(wallet);
  const state = inviteState({ wallet, chain, invite });
  if (state === 'already-connected') return { status: 'already-connected' };
  if (state === 'own-link') return { status: 'own-link' };
  if (!invite.publicKey) return { status: 'address-only' };

  let referral = null;
  const alreadyReferred = chain?.state.referrals.has(wallet.address);
  const established = chain?.isEstablished(wallet.address);
  if (!alreadyReferred && !established && invite.address !== wallet.address) {
    try { referral = await createSignedReferral(wallet, invite.address, timestamp); }
    catch { referral = null; /* referral is a bonus, never a blocker */ }
  }

  // Seal the referral declaration BEFORE creating the connection event:
  // the protocol rejects connections predating the latest block, so the
  // connection timestamp must not be earlier than the referral block.
  let eventTimestamp = timestamp;
  if (chain && referral) {
    try {
      await chain.addReferral(referral);
      const sealAt = Math.max(timestamp, chain.latestBlock.timestamp);
      chain.sealBlock({ timestamp: sealAt });
      eventTimestamp = sealAt + 1;
    } catch { /* referral already recorded; connection still proceeds */ }
  }
  const event = new ConnectionEvent({
    a: wallet.address, b: invite.address,
    publicKeyA: wallet.publicKey, publicKeyB: invite.publicKey,
    timestamp: eventTimestamp,
  });
  await signConnection(event, wallet); // my half; inviter countersigns

  const inner = {
    v: 2, kind: 'connect-accept', n: name ?? null,
    event: event.toJSON(),
    referral: referral?.toJSON() ?? null,
    from: publicIdentity(wallet, name),
    inviteNonce: invite.inviteNonce ?? null,
  };
  let envelope = null;
  if (invite.nostrPublicKey && invite.kemPublicKey) {
    envelope = await connectionEnvelope({
      wallet, type: 'connect-accept', event, fromName: name,
      toNostrPublicKey: invite.nostrPublicKey,
      recipientKemPublicKey: invite.kemPublicKey,
      inviteNonce: invite.inviteNonce ?? null, referral,
    });
  }
  const replyPayload = invite.kemPublicKey
    ? { enc: await encryptForRecipient(invite.kemPublicKey, JSON.stringify(inner)) }
    : { n: name ?? null, e: event.toJSON() }; // legacy old-link fallback
  return { status: 'accepted', event, referral, envelope, replyPayload, inner };
}

/** Open an ?accept= link payload (encrypted, or legacy plaintext).
 *  Returns { name, event, referral, from, inviteNonce } or null. */
export async function parseAcceptPayload(payload, wallet) {
  try {
    if (payload?.enc) {
      if (!wallet?.kemSecretKey) return null;
      const inner = JSON.parse(await decryptWithKem(wallet.kemSecretKey, payload.enc));
      if (inner?.kind !== 'connect-accept' || !inner.event) return null;
      return { name: inner.n ?? inner.from?.name ?? null, event: inner.event,
               referral: inner.referral ?? null, from: inner.from ?? null,
               inviteNonce: inner.inviteNonce ?? null };
    }
    if (payload?.e) // legacy v3.3 reply link
      return { name: payload.n ?? null, event: payload.e,
               referral: null, from: null, inviteNonce: null };
    return null;
  } catch { return null; }
}

/** Build the encrypted ?done= link payload carrying the fully-signed
 *  connection back to the accepter (offline fallback). Legacy plaintext
 *  only when the accepter's ML-KEM key is unknown (old links). */
export async function buildDonePayload({ wallet, name = null, event, from = null }) {
  const inner = {
    v: 2, kind: 'connect-done', n: name ?? null,
    event: event.toJSON ? event.toJSON() : event,
    from: publicIdentity(wallet, name),
  };
  if (from?.kemPublicKey)
    return { enc: await encryptForRecipient(from.kemPublicKey, JSON.stringify(inner)) };
  return { n: name ?? null, e: inner.event };
}

/** Open a ?done= link payload. Returns { name, event, from } or null. */
export async function parseDonePayload(payload, wallet) {
  try {
    if (payload?.enc) {
      if (!wallet?.kemSecretKey) return null;
      const inner = JSON.parse(await decryptWithKem(wallet.kemSecretKey, payload.enc));
      if (inner?.kind !== 'connect-done' || !inner.event) return null;
      return { name: inner.n ?? inner.from?.name ?? null,
               event: inner.event, from: inner.from ?? null };
    }
    if (payload?.e)
      return { name: payload.n ?? null, event: payload.e, from: null };
    return null;
  } catch { return null; }
}

/**
 * Inviter side: finish an accept (from relay or reply link). Records the
 * referral declaration first (so referral credit can pay out later),
 * countersigns the canonical JSON, seals. Returns
 * { status: 'connected'|'already-connected', event, block, earned }.
 */
export async function completeAccept({ chain, wallet, accept }) {
  const { valid, signedBy, event } = await verifyConnectionSignatures(accept.event);
  if (!valid || !event) throw new Error('That acceptance could not be verified.');
  const other = event.a === wallet.address ? event.b : event.a;
  if (!signedBy.includes(other))
    throw new Error('That acceptance was not signed by the other person.');
  if (chain.connectionsOf(wallet.address).includes(other))
    return { status: 'already-connected', event, block: null, earned: 0 };
  if (accept.referral) {
    try {
      await chain.addReferral(ReferralEvent.fromJSON(accept.referral));
    } catch { /* already declared / too late — connection still proceeds */ }
  }
  const before = chain.balanceOf(wallet.address);
  const mine = event.a === wallet.address ? event.signatureA : event.signatureB;
  if (!mine) await signConnection(event, wallet);
  await chain.addConnection(event);
  const block = chain.sealBlock();
  return { status: 'connected', event, block,
           earned: chain.balanceOf(wallet.address) - before };
}

/**
 * Accepter side: adopt a fully-signed connection (from a done envelope /
 * done link / fork block). Seals locally, which recomputes any founding
 * badge + bonus and mint exactly as replay validation will.
 * Returns { status, earned, badge }.
 */
export async function adoptDoneConnection({ chain, wallet, event: eventJson }) {
  const { valid, signedBy, event } = await verifyConnectionSignatures(eventJson);
  if (!valid || !event || signedBy.length !== 2)
    throw new Error('That finished connection could not be verified.');
  const other = event.a === wallet.address ? event.b : event.a;
  if (chain.connectionsOf(wallet.address).includes(other))
    return { status: 'already-connected', earned: 0,
             badge: chain.foundingBadgeOf(wallet.address) };
  const before = chain.balanceOf(wallet.address);
  await chain.addConnection(event);
  chain.sealBlock();
  return { status: 'connected',
           earned: chain.balanceOf(wallet.address) - before,
           badge: chain.foundingBadgeOf(wallet.address) };
}
