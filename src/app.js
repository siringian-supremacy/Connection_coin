// Connection Coin — friendly UI layer (v3.4: encrypted relay payloads +
// link/QR fallback, automated JSON core, seamless newcomer flow).
// Baseline user: someone who struggles with basic computer tasks, on a phone.
// One tap to join, share a link to connect, plain words everywhere.
// ALL protocol/crypto logic lives in blockchain.js / crypto.js and is
// unchanged: mutually-signed connections, hybrid post-quantum signatures,
// founding programme, referrals, tiers. Technical detail is tucked under
// "How it works" and "Advanced" in index.html. State stays in localStorage.
import {
  Blockchain, ConnectionEvent,
  createSignedConnection, createSignedAttestation, createSignedTransaction,
  createSignedReferral, signConnection,
  FOUNDER_ADDRESS,
} from './blockchain.js';
import {
  createWallet, addPostQuantumKeys, hasPostQuantumKeys,
  encryptForRecipient, decryptWithKem, encryptWallet, decryptWallet,
} from './crypto.js';
import {
  encodeLinkPayload, decodeLinkPayload, buildConnectInvite, parseConnectInvite,
  inviteState, prepareAccept, parseAcceptPayload, buildDonePayload,
  parseDonePayload, completeAccept, adoptDoneConnection, ensureFlowKeys,
} from './flow.js';
import {
  RelayClient, DEFAULT_RELAYS, RELAY_KIND, isRelayUrl,
  ensureTransportKey, transportPublicKeyOf,
  connectionEnvelope, blockEnvelope, decryptEnvelope, verifyConnectionSignatures,
  shouldPromptRequest, mergeRemoteBlock, prunePending,
} from './relay.js';
import { drawQr } from './qr.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (x, d = 2) => Number(x).toFixed(d).replace(/\.?0+$/, '') || '0';
const ADDRESS_RE = /^CC[0-9a-f]{40}$/;

// --- stored state (keys unchanged from v3 so existing accounts carry over) ---
const K = {
  chain: 'connection-coin-chain-v3',
  wallet: 'connection-coin-wallet-v3',          // plain (only if no password)
  walletEnc: 'connection-coin-wallet-enc-v3',   // password-encrypted keystore
  profile: 'connection-coin-profile-v1',        // { name }
  contacts: 'connection-coin-contacts-v1',      // address -> friendly name
  demoPeople: 'connection-coin-demo-people-v3',
  demoAttestor: 'connection-coin-demo-attestor-v3',
  pendingInvite: 'connection-coin-pending-invite-v1',
  pendingAccept: 'connection-coin-pending-accept-v1',
  pendingDone: 'connection-coin-pending-done-v1',
  pendingReferrer: 'connection-coin-pending-referrer',
  relays: 'connection-coin-relays-v1',          // custom relay list (Advanced)
  issuedInvites: 'connection-coin-issued-invites-v1', // [{nonce, used, at}]
  pendingRequests: 'connection-coin-pending-requests-v1',
  peers: 'connection-coin-peers-v1',            // address -> {name, publicKey, nostrPublicKey, kemPublicKey}
};
function load(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
function save(key, value) {
  if (value) localStorage.setItem(key, JSON.stringify(value));
  else localStorage.removeItem(key);
}

let demoAttestor = load(K.demoAttestor);
let chain = loadChain();
let wallet = load(K.wallet);                    // null if locked or new
let lockedKeystore = wallet ? null : load(K.walletEnc);
let sessionPassword = null;                     // memory only, never stored
let profile = load(K.profile) ?? { name: '' };
let contacts = load(K.contacts) ?? {};
let demoPeople = load(K.demoPeople) ?? [];      // [{name, wallet, kind}]
let replyLink = null;                           // acceptance reply to share back
let pendingRestore = null;                      // { data, row } awaiting password
let pendingSend = null;                         // { to, name, amount, memo }
let peers = load(K.peers) ?? {};
let pendingRequests = load(K.pendingRequests) ?? [];
let relayClient = null;
let relayQueue = Promise.resolve();             // serialise relay-driven chain changes
const orphanBlocks = new Map();                 // hash -> block awaiting its parent
let scanStream = null;
let resolvedAccept = null; // decrypted ?accept= payload, once wallet is open

function loadChain() {
  try {
    const raw = localStorage.getItem(K.chain);
    if (raw) return Blockchain.fromJSON(JSON.parse(raw));
  } catch { /* corrupted storage falls through to a fresh chain */ }
  return freshChain();
}
function freshChain() {
  return new Blockchain({ trustedAttestors: demoAttestor ? [demoAttestor.address] : [] });
}
function saveChain() { save(K.chain, chain.toJSON()); }
function download(name, data) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  a.download = name; a.click(); URL.revokeObjectURL(a.href);
}

// --- link payloads (src/flow.js): JSON -> base64url; reply/done payloads
// are ML-KEM-encrypted to the other person, connect links carry the
// inviter's ML-KEM public key so a newcomer's first accept is encrypted ---
const encodePayload = encodeLinkPayload;
const decodePayload = decodeLinkPayload;

// Capture invite / acceptance / done links, remember them across the
// create-account and unlock steps, then clean the address bar.
(function captureLinks() {
  const params = new URLSearchParams(location.search);
  const connect = params.get('connect') ? decodePayload(params.get('connect')) : null;
  const ref = params.get('ref');
  const invite = parseConnectInvite(connect);
  if (invite) {
    save(K.pendingInvite, invite);
    localStorage.setItem(K.pendingReferrer, invite.address);
  } else if (ref && ADDRESS_RE.test(ref)) {
    // Old-style invite link (address only): we can record who invited them,
    // even though finishing the connection needs the full connect link.
    save(K.pendingInvite, { name: ref === FOUNDER_ADDRESS ? 'Edward' : null,
      address: ref, publicKey: null });
  }
  if (ref && ADDRESS_RE.test(ref)) localStorage.setItem(K.pendingReferrer, ref);
  const accept = params.get('accept') ? decodePayload(params.get('accept')) : null;
  if (accept?.e || accept?.enc) save(K.pendingAccept, { payload: accept });
  const done = params.get('done') ? decodePayload(params.get('done')) : null;
  if (done?.e || done?.enc) save(K.pendingDone, { payload: done });
  if (params.has('connect') || params.has('ref') || params.has('accept') || params.has('done'))
    history.replaceState(null, '', location.pathname);
})();
const pendingInvite = () => load(K.pendingInvite);
const pendingAccept = () => load(K.pendingAccept);
const pendingReferrer = () => localStorage.getItem(K.pendingReferrer);

// --- friendly names, avatars, stars ---
const myName = () => profile.name?.trim() || 'A friend';
const nameOf = (address) => {
  if (wallet && address === wallet.address) return 'You';
  if (address === FOUNDER_ADDRESS) return 'Edward (founder)';
  return demoPeople.find((p) => p.wallet.address === address)?.name
    ?? contacts[address]
    ?? `Friend ••${address.slice(-4)}`;
};
const initialOf = (name) => (name?.trim()?.[0] ?? '?').toUpperCase();
const starsFor = (address) => {
  const credit = chain.state.creditFor(address);
  const n = credit >= 3.5 ? 5 : credit >= 2.5 ? 4 : credit >= 1.5 ? 3
    : credit >= 0.75 ? 2 : credit > 0 ? 1 : 0;
  return { credit, text: '★'.repeat(n) + '☆'.repeat(5 - n) };
};
const wellKnownText = (address) => {
  const { credit } = starsFor(address);
  if (credit >= 2) return 'Very well connected — connecting earns a lot';
  if (credit >= 1) return 'Well connected';
  if (credit > 0) return 'Getting known';
  return 'New here — connecting helps them grow';
};
function friendlyError(err) {
  const m = String(err?.message ?? err);
  if (/already.*connect|duplicate/i.test(m)) return 'You are already connected with this person ✓';
  if (/insufficient/i.test(m)) return "You don't have that many coins yet.";
  if (/yourself|self/i.test(m)) return "That's your own link — share it with a friend instead 🙂";
  if (/wrong password/i.test(m)) return "That password didn't work. Check it and try again.";
  if (/not a party/i.test(m)) return 'This reply was meant for a different account on a different phone.';
  return m;
}
async function shareLink(url, text, statusEl) {
  if (navigator.share) {
    try { await navigator.share({ title: 'Connection Coin', text, url }); return; }
    catch { /* user closed the share sheet — fall through to copy */ }
  }
  try {
    await navigator.clipboard.writeText(url);
    statusEl.className = 'ok';
    statusEl.textContent = 'Link copied ✓ Paste it into WhatsApp or a message to your friend.';
  } catch {
    statusEl.className = '';
    statusEl.textContent = `Copy this link and send it to your friend: ${url}`;
  }
}

// --- rendering ---
function render() {
  const hasAccount = !!wallet;
  const need = chain.connectionsPerCoin;
  document.querySelectorAll('.need-num').forEach((el) => { el.textContent = fmt(need); });

  $('unlock-card').hidden = hasAccount || !lockedKeystore;
  if (lockedKeystore && profile.name) $('unlock-name').textContent = `, ${profile.name}`;
  $('welcome-card').hidden = hasAccount || !!lockedKeystore;
  for (const id of ['home-card', 'connect-card', 'practice-card', 'founding-card',
                    'send-card', 'backup-card'])
    $(id).hidden = !hasAccount;

  renderInviteBanner();
  renderAcceptBanner();
  renderRequests();
  renderFounding();
  renderAdvancedStats();
  updateRelayStatusUI(relayClient?.status());

  $('request-btn').disabled = !hasAccount;
  $('send-btn').disabled = !hasAccount;
  $('tier1').disabled = !hasAccount || chain.tierOf(wallet.address) >= 1;
  $('tier2').disabled = !hasAccount || chain.tierOf(wallet.address) >= 2;
  if (!hasAccount) return;

  if (!hasPostQuantumKeys(wallet) || !transportPublicKeyOf(wallet)) {
    ensureFlowKeys(wallet); persistWallet(); // older account: upgrade silently
  }
  const balance = chain.balanceOf(wallet.address);
  const credit = chain.creditOf(wallet.address);
  const connections = chain.connectionsOf(wallet.address);
  const badge = chain.foundingBadgeOf(wallet.address);

  $('my-avatar').textContent = profile.name ? initialOf(profile.name) : '🙂';
  $('my-hello').textContent = profile.name ? `Hello, ${profile.name}!` : 'Hello!';
  $('my-badge').hidden = !badge;
  if (badge) $('my-badge').textContent = `🏅 Founding spot #${badge.number} — yours forever`;
  $('my-connections-line').textContent =
    `${connections.length} connection${connections.length === 1 ? '' : 's'}` +
    (chain.isEstablished(wallet.address)
      ? ' · people can earn by connecting with you ✓'
      : connections.length ? ' · connect with a few more people so others can earn from you too' : '');
  $('user-balance').textContent = fmt(balance, 6);
  const avail = chain.availableBalance(wallet.address);
  $('available-note').textContent = avail !== balance
    ? `${fmt(avail, 6)} coins ready to send` : '';

  $('progress-title').textContent =
    `You need ${fmt(need)} connections to earn 1 coin`;
  const dotCount = Math.min(10, Math.max(1, Math.ceil(need)));
  const filled = Math.min(dotCount, Math.floor((credit / need) * dotCount));
  $('progress-dots').innerHTML = Array.from({ length: dotCount }, (_, i) =>
    `<span class="dot ${i < filled ? 'filled' : credit > 0 && i === filled ? 'partial' : ''}">🙂</span>`).join('');
  const pct = Math.min(100, (credit / need) * 100);
  $('credit-bar').style.width = `${pct}%`;
  $('progress-bar-wrap').setAttribute('aria-valuenow', String(Math.round(pct)));
  $('progress-note').textContent = credit > 0
    ? "You're part-way to your next coin — keep connecting! Well-connected people (more stars) move you further."
    : balance > 0
      ? 'Nice — you have earned coins. Connect with more people to earn the next one.'
      : 'Connect with the practice people below to see this move. 👇';

  $('password-state').textContent = lockedKeystore || sessionPassword
    ? '🔒 Your account on this phone is protected by a password.'
    : 'Your account on this phone has no password yet. Anyone holding your phone could open it.';

  // Advanced details
  $('wallet-address').textContent = wallet.address;
  $('my-pubkey').textContent = wallet.publicKey;
  $('my-kem-pubkey').textContent = wallet.kemPublicKey;
  $('my-nostr-pubkey').textContent = wallet.nostrPublicKey ?? '—';
  const tierText = ['open', 'phone-verified ✓', 'ID-verified ✓'][chain.tierOf(wallet.address)];
  $('wallet-meta').textContent =
    `Verification: ${tierText} · weight ${fmt(chain.weightOf(wallet.address))} · ` +
    `${connections.length} connections · ${chain.isEstablished(wallet.address) ? 'established ✓' : 'not established yet'}`;
  $('tier-note').textContent = `Your verification: ${tierText}. ` +
    'Higher verification = your connections are worth more to others.';

  renderMyPeople(connections);
  renderPracticePeople(connections);
  renderSendOptions(connections);
  renderMints();
  renderChain();
  drawGraph();
}

function renderInviteBanner() {
  const invite = pendingInvite();
  const banner = $('invite-banner');
  if (!invite || replyLink) { banner.hidden = !replyLink; if (!replyLink) return; }
  else banner.hidden = false;
  if (!invite) return;
  const who = invite.name || 'A friend';
  $('invite-avatar').textContent = initialOf(invite.name);
  $('invite-avatar').className = 'avatar big' + (invite.address === FOUNDER_ADDRESS ? ' gold' : '');
  const state = inviteState({ wallet, chain, invite });
  if (state === 'own-link') {
    $('invite-title').textContent = 'This is your own connect link';
    $('invite-text').textContent = 'Share it with a friend — when they tap Yes, you both move closer to earning a coin.';
    $('invite-accept').hidden = true;
    return;
  }
  if (state === 'already-connected') {
    $('invite-title').textContent = `You're already connected with ${who} ✓`;
    $('invite-text').textContent = 'No need to connect again — each pair of people connects once. Share your own link below to meet someone new.';
    $('invite-accept').hidden = true;
    return;
  }
  $('invite-accept').hidden = false;
  $('invite-title').textContent = `${who} wants to connect with you`;
  $('invite-text').textContent = invite.address === FOUNDER_ADDRESS
    ? 'Edward started Connection Coin. Connecting with him early can earn you a founding badge and bonus coins.'
    : 'Connecting is free and takes one tap. You both move closer to earning a coin.';
  if (state === 'newcomer' && !lockedKeystore)
    $('invite-text').textContent += ' New here? Create your free account below — one tap — and we will finish connecting you automatically.';
  $('invite-accept').textContent = wallet ? '✅ Yes, connect' : '✅ Yes — create my free account';
}

function renderAcceptBanner() {
  const accept = pendingAccept();
  $('accept-banner').hidden = !accept;
  if (!accept) return;
  const who = resolvedAccept?.name || null;
  $('accept-avatar').textContent = initialOf(who);
  $('accept-title').textContent = who ? `${who} said yes! 🎉` : 'Someone said yes! 🎉';
}

function renderFounding() {
  $('founding-spots').textContent = chain.foundingSpotsRemaining();
  const badge = wallet ? chain.foundingBadgeOf(wallet.address) : null;
  $('founding-note').textContent = badge
    ? `🏅 You hold founding spot #${badge.number}. It stays yours forever.`
    : chain.foundingCount
      ? `${chain.foundingCount} founding spot(s) already claimed.`
      : 'No founding spots claimed yet — the first one could be yours.';
}

function renderAdvancedStats() {
  $('stat-difficulty').textContent = fmt(chain.connectionsPerCoin);
  $('stat-supply').textContent = chain.totalSupply.toLocaleString();
  $('stat-minted').textContent = chain.connectionMintedSupply.toLocaleString();
  $('stat-height').textContent = chain.height;
}

function personCard(address, { button = '' } = {}) {
  const name = nameOf(address);
  const isPractice = demoPeople.some((p) => p.wallet.address === address);
  const { text } = starsFor(address);
  const count = chain.connectionsOf(address).length;
  return `<div class="person">
    <div class="avatar ${address === FOUNDER_ADDRESS ? 'gold' : isPractice ? 'grey' : ''}">${esc(initialOf(name))}</div>
    <div class="who">
      <div class="name">${esc(name)} ${isPractice ? '<span class="badge soft">practice</span>' : ''}</div>
      <div class="stars" aria-label="How well connected">${text}</div>
      <div class="sub">${wellKnownText(address)} · ${count} connection${count === 1 ? '' : 's'}</div>
    </div>${button}</div>`;
}

function renderMyPeople(connections) {
  $('my-people').innerHTML = connections.length
    ? connections.map((addr) => personCard(addr, {
        button: `<button class="ghost" data-send-to="${esc(addr)}">Send coins</button>`,
      })).join('')
    : `<p class="empty">No connections yet. Share your link above, or practise with the
         practice people below — that's the fastest way to see how it works. 👇</p>`;
  $('my-people').querySelectorAll('[data-send-to]').forEach((btn) => {
    btn.onclick = () => {
      $('send-to').value = btn.dataset.sendTo;
      $('send-card').scrollIntoView({ behavior: 'smooth' });
      $('send-amount').focus();
    };
  });
}

function renderPracticePeople(connections) {
  const connected = new Set(connections);
  const visible = demoPeople.filter((p) =>
    p.kind !== 'fan' && !/^Fan \d+$/.test(p.name));
  $('seed-demo').hidden = visible.length > 0;
  $('demo-people').innerHTML = visible.map((p) => {
    const addr = p.wallet.address;
    const isConn = connected.has(addr);
    return personCard(addr, {
      button: `<button class="${isConn ? 'ghost' : 'primary'}" data-connect="${esc(addr)}" ${isConn ? 'disabled' : ''}>
        ${isConn ? 'Connected ✓' : 'Connect'}</button>`,
    });
  }).join('');
  $('demo-people').querySelectorAll('[data-connect]').forEach((btn) => {
    btn.onclick = () => connectToPractice(btn.dataset.connect);
  });
}

function renderSendOptions(connections) {
  $('send-empty').hidden = connections.length > 0;
  $('send-form').hidden = connections.length === 0 || !!pendingSend;
  const select = $('send-to');
  const previous = select.value;
  select.innerHTML = connections.map((addr) =>
    `<option value="${esc(addr)}">${esc(nameOf(addr))}</option>`).join('');
  if (connections.includes(previous)) select.value = previous;
}

function renderMints() {
  const mints = chain.mintHistory();
  $('mint-history').innerHTML = mints.length
    ? [...mints].reverse().slice(0, 20).map((m) =>
      `<div class="tx">🪙 <strong>${m.amount} CC</strong> earned by ${esc(nameOf(m.to))} ` +
      `<span class="meta">block #${m.block} · ${new Date(m.timestamp).toLocaleString()}</span></div>`).join('')
    : '<p class="hint">No coins earned by connecting yet.</p>';
}

function renderChain() {
  const txHtml = (tx) => `<div class="tx">${tx.type === 'founder-allocation'
    ? `🏦 Founder starting coins → ${esc(nameOf(tx.to))}`
    : tx.type === 'connection-mint'
      ? `🪙 Coin earned by connecting → ${esc(nameOf(tx.to))}`
      : tx.type === 'founding-bonus'
        ? `🏅 Founding bonus → ${esc(nameOf(tx.to))}`
        : `${esc(nameOf(tx.from))} → ${esc(nameOf(tx.to))}`}
    <strong>${fmt(tx.amount, 6)} CC</strong>${tx.memo ? ` · ${esc(tx.memo)}` : ''}</div>`;
  const connHtml = (c) =>
    `<div class="tx">🤝 ${esc(nameOf(c.a))} ⇄ ${esc(nameOf(c.b))} <span class="meta">both agreed ✓</span></div>`;
  const attHtml = (a) =>
    `<div class="tx">🪪 ${esc(nameOf(a.address))} verified <span class="meta">✓</span></div>`;
  const refHtml = (r) =>
    `<div class="tx">🔗 ${esc(nameOf(r.invitee))} was invited by ${esc(nameOf(r.referrer))}</div>`;
  const pending = chain.pendingTransactions.length + chain.pendingConnections.length +
    chain.pendingAttestations.length + chain.pendingReferrals.length;
  $('pending-list').innerHTML = pending
    ? `<div class="block pending"><h3>⏳ Waiting to be confirmed (${pending})</h3>` +
      chain.pendingConnections.map(connHtml).join('') +
      chain.pendingAttestations.map(attHtml).join('') +
      chain.pendingReferrals.map(refHtml).join('') +
      chain.pendingTransactions.map(txHtml).join('') + '</div>'
    : '';
  $('chain').innerHTML = [...chain.chain].reverse().map((b) => `
    <div class="block">
      <h3>Block #${b.index}${b.index === 0 ? ' (the very first)' : ''}</h3>
      <div class="meta">hash <code>${b.hash}</code><br>
      previous <code>${b.previousHash}</code> · ${new Date(b.timestamp).toLocaleString()}</div>
      ${b.attestations.map(attHtml).join('')}
      ${(b.referrals ?? []).map(refHtml).join('')}
      ${b.connections.map(connHtml).join('')}
      ${b.transactions.map(txHtml).join('') || '<div class="tx">Empty block.</div>'}
    </div>`).join('');
}

// Connection picture (advanced): you in the middle, bigger = better connected.
function drawGraph() {
  const canvas = $('network');
  if (!canvas || !$('advanced').open) {
    $('graph-note').textContent = 'Open Advanced to see the connection picture.';
    return;
  }
  const ctx = canvas.getContext('2d');
  const state = chain.state;
  const ids = [...state.adjacency.keys()];
  const weights = state.weights();
  const centre = wallet?.address;
  const others = ids.filter((id) => id !== centre)
    .sort((x, y) => (weights.get(y) ?? 0) - (weights.get(x) ?? 0));
  const pos = new Map();
  if (centre && ids.includes(centre)) pos.set(centre, [canvas.width / 2, canvas.height / 2]);
  others.forEach((id, i) => {
    const a = (i / Math.max(others.length, 1)) * Math.PI * 2 - Math.PI / 2;
    pos.set(id, [canvas.width / 2 + Math.cos(a) * (canvas.width / 2 - 70),
                 canvas.height / 2 + Math.sin(a) * (canvas.height / 2 - 45)]);
  });
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#2a4a3a'; ctx.lineWidth = 1.5;
  for (const id of ids) for (const nb of state.adjacency.get(id)) {
    if (!pos.has(id) || !pos.has(nb)) continue;
    ctx.beginPath(); ctx.moveTo(...pos.get(id)); ctx.lineTo(...pos.get(nb)); ctx.stroke();
  }
  for (const id of ids) {
    if (!pos.has(id)) continue;
    const [x, y] = pos.get(id);
    const r = 8 + Math.min(20, (weights.get(id) ?? 0) * 5);
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = id === centre ? '#ffd166'
      : id === FOUNDER_ADDRESS ? '#ff9f43'
      : chain.isEstablished(id) ? '#00e0a4' : '#5a7a68';
    ctx.fill();
    ctx.fillStyle = '#e8f2ec'; ctx.font = '12px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(nameOf(id), x, y - r - 5);
  }
  $('graph-note').textContent = ids.length <= 1
    ? 'Only Edward is here so far. Create your account and add the practice people.'
    : `${ids.length} people · gold = you · orange = Edward · green = well connected. Bigger circles know more people.`;
}
$('advanced').addEventListener('toggle', drawGraph);

// --- account: create / unlock / persist ---
async function persistWallet() {
  if (!wallet) return;
  if (sessionPassword) {
    lockedKeystore = await encryptWallet(wallet, sessionPassword);
    save(K.walletEnc, lockedKeystore);
    save(K.wallet, null);
  } else if (!lockedKeystore) {
    save(K.wallet, wallet);
  }
}
async function afterAccountReady(statusEl, message) {
  if (wallet) {
    const before = JSON.stringify([wallet.kemPublicKey, wallet.nostrPublicKey]);
    ensureFlowKeys(wallet); // ML-KEM + transport keys for encrypted flow
    if (JSON.stringify([wallet.kemPublicKey, wallet.nostrPublicKey]) !== before)
      await persistWallet();
  }
  startRelays(); // (re)subscribe addressed to this account
  await resolvePendingAccept();
  render();
  if (statusEl && message) { statusEl.className = 'ok'; statusEl.textContent = message; }
  await processPendingDone();
  if (pendingInvite() && wallet && pendingInvite().address !== wallet.address)
    await acceptInvite();
}

async function resolvePendingAccept() {
  const pending = pendingAccept();
  resolvedAccept = (pending && wallet)
    ? await parseAcceptPayload(pending.payload ?? pending, wallet) : null;
  return resolvedAccept;
}

$('create-account').onclick = async () => {
  const status = $('signup-status');
  const password = $('signup-password').value;
  if (password && password.length < 8) {
    status.className = 'err';
    status.textContent = 'Your password needs at least 8 characters — or leave it empty for now.';
    return;
  }
  $('create-account').disabled = true;
  status.className = ''; status.textContent = 'Creating your account…';
  try {
    profile = { name: $('signup-name').value.trim().slice(0, 30) };
    save(K.profile, profile);
    wallet = await createWallet();
    sessionPassword = password || null;
    lockedKeystore = null;
    await persistWallet();
    $('signup-password').value = '';
    await afterAccountReady($('home-status'),
      `🎉 Welcome${profile.name ? `, ${profile.name}` : ''}! Your account is ready. ` +
      'Now connect with people below to earn your first coin.');
    $('home-card').scrollIntoView({ behavior: 'smooth' });
  } catch (err) {
    status.className = 'err'; status.textContent = friendlyError(err);
  } finally { $('create-account').disabled = false; }
};

$('unlock-btn').onclick = async () => {
  const status = $('unlock-status');
  try {
    wallet = await decryptWallet(lockedKeystore, $('unlock-password').value);
    sessionPassword = $('unlock-password').value;
    $('unlock-password').value = '';
    await afterAccountReady($('home-status'), 'Welcome back! 👋');
  } catch (err) { status.textContent = friendlyError(err); }
};
$('unlock-password').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('unlock-btn').click();
});

// --- connecting via links (signing + encryption behind the scenes) ---
async function declareReferralIfAny() {
  const ref = pendingReferrer();
  if (!wallet || !ref || ref === wallet.address) return null;
  if (chain.state.referrals.has(wallet.address) || chain.isEstablished(wallet.address)) return null;
  try {
    const referral = await createSignedReferral(wallet, ref);
    await chain.addReferral(referral);
    chain.sealBlock(); saveChain();
    localStorage.removeItem(K.pendingReferrer);
    return referral;
  } catch { return null; /* already declared or too late — nothing to fix */ }
}

async function acceptInvite() {
  const invite = pendingInvite();
  const status = $('invite-status');
  if (!invite) return;
  if (!wallet) {
    // Newcomer main path: one-tap account creation below, then
    // afterAccountReady() calls acceptInvite() again automatically.
    $('welcome-card').hidden = lockedKeystore ? true : false;
    (lockedKeystore ? $('unlock-card') : $('welcome-card'))
      .scrollIntoView({ behavior: 'smooth' });
    status.className = '';
    status.textContent = lockedKeystore
      ? 'Open your account first, then tap Yes again.'
      : 'Create your free account below — it takes one tap — and we will finish connecting you automatically.';
    return;
  }
  const state = inviteState({ wallet, chain, invite });
  if (state === 'own-link' || state === 'already-connected') { render(); return; }
  try {
    if (state === 'address-only') {
      await declareReferralIfAny();
      save(K.pendingInvite, null); render();
      $('home-status').className = 'ok';
      $('home-status').textContent =
        `You're in! 🎉 Ask ${invite.name || 'your friend'} to send their connect link ` +
        'so you can finish connecting and start earning.';
      return;
    }
    // Automated JSON core: half-sign the connection request, declare the
    // referral, encrypt the accept to the inviter (relay + reply link).
    // The user never sees a key, a file, or the word "signature".
    const prepared = await prepareAccept(
      { wallet, name: myName(), invite, chain });
    if (prepared.status !== 'accepted') { render(); return; }
    if (prepared.referral) { // already sealed locally by prepareAccept
      saveChain();
      localStorage.removeItem(K.pendingReferrer);
    }
    if (invite.name) { contacts[invite.address] = invite.name; save(K.contacts, contacts); }
    rememberPeer({ address: invite.address, name: invite.name,
      publicKey: invite.publicKey, nostrPublicKey: invite.nostrPublicKey,
      kemPublicKey: invite.kemPublicKey });
    const sent = prepared.envelope ? publishSafe(prepared.envelope) : 0;
    replyLink = `${location.origin}${location.pathname}?accept=` +
      encodePayload(prepared.replyPayload);
    save(K.pendingInvite, null);
    $('invite-title').textContent = sent ? 'Done! 🎉' : 'Almost done! 🎉';
    $('invite-text').textContent = sent
      ? `You said yes to ${invite.name || 'your friend'} — we've sent it automatically and privately. ` +
        'You will be connected as soon as their phone next opens the app. ' +
        'If nothing happens, send the reply link below instead.'
      : `You said yes to ${invite.name || 'your friend'}. ` +
        'Send the reply back (one tap below) and you will be connected — ' +
        'it also works with no internet on either phone, as long as the link reaches them.';
    $('invite-accept').hidden = true;
    $('invite-reply').hidden = false;
    $('invite-banner').hidden = false;
    status.textContent = '';
    render();
    $('invite-banner').hidden = false; // render() hides it without an invite
    $('invite-reply').hidden = false;
  } catch (err) {
    status.className = 'err'; status.textContent = friendlyError(err);
  }
}
$('invite-accept').onclick = acceptInvite;
$('invite-dismiss').onclick = () => {
  save(K.pendingInvite, null); replyLink = null;
  $('invite-reply').hidden = true; render();
};
$('invite-reply-share').onclick = () =>
  shareLink(replyLink, `I said yes! Tap this to finish connecting us on Connection Coin.`,
    $('invite-status'));
$('invite-reply-copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(replyLink);
    $('invite-status').className = 'ok';
    $('invite-status').textContent = 'Reply link copied ✓ Send it back to your friend.';
  } catch { $('invite-status').textContent = `Copy this reply link: ${replyLink}`; }
};

let doneLink = null; // encrypted "we're connected" link to share back offline
$('accept-finish').onclick = async () => {
  const pending = pendingAccept();
  const status = $('accept-status');
  if (!pending) return;
  if (!wallet) {
    status.className = '';
    status.textContent = lockedKeystore
      ? 'Open your account first, then tap Finish connecting.'
      : 'Create your free account below first, then tap Finish connecting.';
    (lockedKeystore ? $('unlock-card') : $('welcome-card'))
      .scrollIntoView({ behavior: 'smooth' });
    return;
  }
  try {
    const accept = resolvedAccept ?? await resolvePendingAccept();
    if (!accept) throw new Error('This reply was meant for a different account on a different phone.');
    const result = await completeAccept({ chain, wallet, accept });
    const other = result.event.a === wallet.address ? result.event.b : result.event.a;
    if (accept.name) { contacts[other] = accept.name; save(K.contacts, contacts); }
    if (accept.from) rememberPeer(accept.from);
    saveChain();
    const peer = peers[other];
    let sent = 0;
    if (peer?.nostrPublicKey && peer?.kemPublicKey) {
      sent = publishSafe(await connectionEnvelope({ wallet, type: 'connect-done',
        event: result.event, fromName: myName(),
        toNostrPublicKey: peer.nostrPublicKey,
        recipientKemPublicKey: peer.kemPublicKey }));
    }
    publishLatestBlock();
    doneLink = `${location.origin}${location.pathname}?done=` +
      encodePayload(await buildDonePayload(
        { wallet, name: myName(), event: result.event, from: peer }));
    save(K.pendingAccept, null);
    resolvedAccept = null;
    render();
    $('accept-banner').hidden = false;
    $('accept-finish').hidden = true;
    $('accept-done').hidden = false;
    $('accept-done-text').textContent = sent
      ? "We've told them automatically. If they don't see it, send this link back instead."
      : 'One last step: send this link back so they know you are connected. It works offline too.';
    $('home-status').className = 'ok';
    $('home-status').textContent = result.status === 'already-connected'
      ? `You're already connected with ${accept.name || 'your friend'} ✓`
      : result.earned > 0
        ? `🤝 Connected with ${accept.name || 'your friend'} — and you earned ${fmt(result.earned, 6)} coin(s)! 🎉`
        : `🤝 Connected with ${accept.name || 'your friend'}! Keep connecting to earn your first coin.`;
    $('home-card').scrollIntoView({ behavior: 'smooth' });
  } catch (err) {
    status.className = 'err'; status.textContent = friendlyError(err);
  }
};
$('accept-dismiss').onclick = () => {
  save(K.pendingAccept, null); resolvedAccept = null; doneLink = null; render();
};
$('accept-done-share').onclick = () =>
  shareLink(doneLink, `We're connected on Connection Coin! 🎉 Tap to see it on your phone.`,
    $('accept-status'));
$('accept-done-copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(doneLink);
    $('accept-status').className = 'ok';
    $('accept-status').textContent = 'Link copied ✓ Send it back to your friend.';
  } catch { $('accept-status').textContent = `Copy this link: ${doneLink}`; }
};

// A "done" link carries the fully-agreed connection back to the first person.
async function processPendingDone() {
  const pending = load(K.pendingDone);
  if (!pending || !wallet) return;
  save(K.pendingDone, null);
  try {
    const done = await parseDonePayload(pending.payload ?? pending, wallet);
    if (!done) return;
    const result = await adoptDoneConnection(
      { chain, wallet, event: done.event });
    const event = ConnectionEvent.fromJSON(done.event);
    const other = event.a === wallet.address ? event.b : event.a;
    if (done.name) { contacts[other] = done.name; save(K.contacts, contacts); }
    if (done.from) rememberPeer(done.from);
    saveChain(); publishLatestBlock(); render();
    if (result.status === 'already-connected') return;
    $('home-status').className = 'ok';
    $('home-status').textContent = result.badge
      ? `🏅 You're connected — and you claimed founding spot #${result.badge.number}! ` +
        `Your bonus coins are in your balance. 🎉`
      : result.earned > 0
        ? `🤝 You are now connected with ${done.name || 'your friend'} — and you earned ${fmt(result.earned, 6)} coin(s)! 🎉`
        : `🤝 You are now connected with ${done.name || 'your friend'}! Watch the dots — you're closer to a coin.`;
  } catch { /* stale or meant for another account — stay quiet */ }
}

function myConnectLink() {
  // Each link/QR carries a one-time invite code plus my ML-KEM public key,
  // so a friend's accept is encrypted to me from their very first message —
  // even if they had no account before tapping the link. When they accept,
  // my phone recognises the code and finishes connecting automatically; an
  // acceptance without a live code becomes a prompt I approve myself.
  ensureFlowKeys(wallet);
  const nonce = [...crypto.getRandomValues(new Uint8Array(8))]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
  const issued = (load(K.issuedInvites) ?? []).slice(-49);
  issued.push({ nonce, used: false, at: Date.now() });
  save(K.issuedInvites, issued);
  return `${location.origin}${location.pathname}?connect=` +
    encodePayload(buildConnectInvite({ wallet, name: myName(), inviteNonce: nonce }));
}
$('share-link').onclick = () => shareLink(myConnectLink(),
  `${myName()} wants to connect with you on Connection Coin — tap Yes and you both earn towards a coin.`,
  $('share-status'));
$('copy-link').onclick = async () => {
  const link = myConnectLink();
  try {
    await navigator.clipboard.writeText(link);
    $('share-status').className = 'ok';
    $('share-status').textContent = 'Your link is copied ✓ Paste it into WhatsApp or a message.';
  } catch { $('share-status').textContent = `Copy your link: ${link}`; }
};
$('show-qr').onclick = () => {
  const wrap = $('qr-wrap');
  wrap.hidden = !wrap.hidden;
  if (!wrap.hidden) drawQr($('qr-canvas'), myConnectLink());
};
// Camera scanning uses the browser's built-in QR reader where available
// (Chrome on Android); elsewhere the button stays hidden and links work.
if ('BarcodeDetector' in window && navigator.mediaDevices?.getUserMedia)
  $('scan-qr').hidden = false;
$('scan-qr').onclick = async () => {
  const status = $('share-status');
  try {
    scanStream = await navigator.mediaDevices.getUserMedia(
      { video: { facingMode: 'environment' } });
    const video = $('scan-video');
    video.srcObject = scanStream;
    $('scan-wrap').hidden = false;
    await video.play();
    const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
    const tick = async () => {
      if (!scanStream) return;
      try {
        const codes = await detector.detect(video);
        const value = codes[0]?.rawValue;
        if (value && handleScannedLink(value)) return;
      } catch { /* keep scanning */ }
      requestAnimationFrame(tick);
    };
    tick();
  } catch {
    status.className = 'err';
    status.textContent = 'Camera could not open. Ask your friend to send their link instead.';
  }
};
function stopScan() {
  scanStream?.getTracks().forEach((t) => t.stop());
  scanStream = null;
  $('scan-wrap').hidden = true;
}
$('scan-stop').onclick = stopScan;
function handleScannedLink(value) {
  let url;
  try { url = new URL(value); } catch { return false; }
  const invite = parseConnectInvite(url.searchParams.get('connect')
    ? decodePayload(url.searchParams.get('connect')) : null);
  if (!invite) return false;
  stopScan();
  save(K.pendingInvite, invite);
  localStorage.setItem(K.pendingReferrer, invite.address);
  render();
  $('invite-banner').scrollIntoView({ behavior: 'smooth' });
  return true;
}

// --- serverless transport: public relays, no Connection Coin server ---
// Signed requests/acceptances/blocks travel through free Nostr relays,
// ENCRYPTED to the recipient (ML-KEM-768 + AES-256-GCM): relays see
// ciphertext + routing tags only, never names/addresses/graph. Relays are
// untrusted couriers; protocol signatures + replay validation decide truth
// here. Offline is fine: publishing queues, encrypted links/QR work, and
// everything syncs when the app next opens.
const relayList = () => {
  const custom = load(K.relays);
  return Array.isArray(custom) && custom.filter(isRelayUrl).length
    ? custom.filter(isRelayUrl) : DEFAULT_RELAYS;
};
function updateRelayStatusUI(status) {
  const el = $('relay-status');
  if (!el) return;
  const connected = status?.connected ?? 0;
  el.className = 'relay-status' + (connected ? ' on' : '');
  el.textContent = connected
    ? '● Connected ✓ — friends can reach you automatically'
    : '○ Offline — will sync later. Your link and QR code still work.';
  const detail = $('relay-detail');
  if (detail) detail.textContent = status
    ? `Relays: ${status.connected}/${status.total} connected` +
      (status.queued ? ` · ${status.queued} message(s) waiting to send` : '') +
      (status.dropped ? ` · ${status.dropped} invalid/duplicate message(s) ignored` : '')
    : 'Relays: not started yet.';
}
function startRelays() {
  relayClient?.close();
  relayClient = new RelayClient({
    relays: relayList(),
    onStatus: updateRelayStatusUI,
    onEvent: (envelope, nostrEvent) => {
      relayQueue = relayQueue
        .then(() => handleRelayEnvelope(envelope, nostrEvent))
        .catch(() => { /* one bad message must not stop sync */ });
    },
  });
  // Subscribe ONLY to envelopes addressed to my transport key. There is no
  // broadcast feed any more: blocks are encrypted peer-to-peer, so other
  // people's ciphertext is useless (and none of our business) anyway.
  const me = transportPublicKeyOf(wallet);
  relayClient.subscribe(me ? [{ kinds: [RELAY_KIND], '#p': [me], limit: 100 }] : []);
  relayClient.connect();
  updateRelayStatusUI(relayClient.status());
}
function publishSafe(nostrEvent) {
  try { return relayClient?.publish(nostrEvent) ?? 0; } catch { return 0; }
}
const demoAddresses = () => new Set([
  ...demoPeople.map((p) => p.wallet.address),
  ...(demoAttestor ? [demoAttestor.address] : []),
]);
/** Send the latest sealed block, encrypted separately to each known real
 *  peer (peer-to-peer gossip — never a plaintext broadcast). Practice
 *  blocks are local-only and never published. Fire-and-forget: publishing
 *  queues while offline and flushes on reconnect. */
function publishLatestBlock() {
  if (!wallet) return;
  const block = chain.latestBlock;
  const demo = demoAddresses();
  const touchesDemo =
    block.connections.some((c) => demo.has(c.a) || demo.has(c.b)) ||
    block.attestations.some((a) => demo.has(a.address) || demo.has(a.attestor)) ||
    block.transactions.some((t) => demo.has(t.from) || demo.has(t.to));
  if (touchesDemo || block.index === 0) return;
  const recipients = Object.entries(peers)
    .filter(([address, peer]) => address !== wallet.address && !demo.has(address) &&
      peer?.nostrPublicKey && peer?.kemPublicKey)
    .slice(0, 25);
  (async () => {
    for (const [, peer] of recipients) {
      publishSafe(await blockEnvelope({ wallet, block,
        toNostrPublicKey: peer.nostrPublicKey,
        recipientKemPublicKey: peer.kemPublicKey }));
    }
  })().catch(() => { /* sync retries on next block/open */ });
}
function rememberPeer(from) {
  if (!from?.address || !ADDRESS_RE.test(from.address)) return;
  peers[from.address] = { name: from.name ?? peers[from.address]?.name ?? null,
    publicKey: from.publicKey ?? peers[from.address]?.publicKey ?? null,
    nostrPublicKey: from.nostrPublicKey ?? peers[from.address]?.nostrPublicKey ?? null,
    kemPublicKey: from.kemPublicKey ?? peers[from.address]?.kemPublicKey ?? null };
  save(K.peers, peers);
  if (from.name) { contacts[from.address] = String(from.name).slice(0, 30); save(K.contacts, contacts); }
}
function notifyHome(message) {
  render();
  $('home-status').className = 'ok';
  $('home-status').textContent = message;
}

/** Complete a connection I am party to: record referral, countersign if
 *  needed, seal, publish the finished connection (encrypted) + block
 *  gossip so the other phone syncs. */
async function completeConnection(event, from, referral = null) {
  const result = await completeAccept({ chain, wallet,
    accept: { event: event.toJSON(), referral, from, name: from?.name ?? null } });
  saveChain();
  const other = event.a === wallet.address ? event.b : event.a;
  const peer = peers[other];
  if (peer?.nostrPublicKey && peer?.kemPublicKey) {
    publishSafe(await connectionEnvelope({ wallet, type: 'connect-done',
      event: result.event, fromName: myName(),
      toNostrPublicKey: peer.nostrPublicKey,
      recipientKemPublicKey: peer.kemPublicKey }));
  }
  publishLatestBlock();
  const who = from?.name || nameOf(other);
  const badge = chain.foundingBadgeOf(wallet.address);
  notifyHome(result.status === 'already-connected'
    ? `You're already connected with ${who} ✓`
    : badge && other === FOUNDER_ADDRESS
      ? `🏅 Connected with ${who} — founding spot #${badge.number} is yours, bonus included! 🎉`
      : result.earned > 0
        ? `🤝 Connected with ${who} — and you earned ${fmt(result.earned, 6)} coin(s)! 🎉`
        : `🤝 Connected with ${who}! Keep connecting to earn your first coin.`);
  return result.earned;
}

async function handleRelayEnvelope(envelope, nostrEvent) {
  if (!wallet) return; // envelopes wait on relays until an account exists
  const inner = await decryptEnvelope(envelope, wallet);
  if (!inner) return; // not addressed to me / tampered / legacy plaintext
  const { type, payload } = inner;
  if (type === 'block') {
    if (payload.from) rememberPeer(payload.from);
    return handleRemoteBlock(payload.block);
  }
  const from = payload.from;
  if (!from?.address || from.address === wallet.address) return;
  const { valid, signedBy, event } = await verifyConnectionSignatures(payload.event);
  if (!valid || !event) return;                       // forged: ignore silently
  if (!signedBy.includes(from.address)) return;       // sender must have signed
  if (event.a !== wallet.address && event.b !== wallet.address) return; // not for me
  rememberPeer(from);
  const other = event.a === wallet.address ? event.b : event.a;
  if (chain.connectionsOf(wallet.address).includes(other)) return; // already connected

  if (type === 'connect-done') {
    if (signedBy.length !== 2) return;
    const result = await adoptDoneConnection(
      { chain, wallet, event: payload.event });
    saveChain(); publishLatestBlock();
    notifyHome(result.badge
      ? `🏅 You're connected with ${from.name || nameOf(other)} — founding spot #${result.badge.number} claimed, bonus in your balance! 🎉`
      : result.earned > 0
        ? `🤝 You are now connected with ${from.name || nameOf(other)} — and you earned ${fmt(result.earned, 6)} coin(s)! 🎉`
        : `🤝 You are now connected with ${from.name || nameOf(other)}! Watch the dots — you're closer to a coin.`);
    return;
  }
  if (type === 'connect-accept') {
    // Auto-complete ONLY for an invite I actually issued (nonce in my link/
    // QR, unused). Anyone else asking becomes a prompt I approve with a tap
    // — so nobody can drain founding spots by "accepting" an invite that
    // was never sent.
    const issued = load(K.issuedInvites) ?? [];
    const match = issued.find((i) => i.nonce === payload.inviteNonce && !i.used);
    if (match && payload.inviteNonce) {
      match.used = true; save(K.issuedInvites, issued);
      await completeConnection(event, from, payload.referral ?? null);
      return;
    }
  }
  // connect-request, or an accept without a live invite: ask the human.
  const incoming = { pairKey: event.pairKey, fromAddress: from.address,
    from, event: event.toJSON(), referral: payload.referral ?? null,
    receivedAt: Date.now(), nostrEventId: nostrEvent.id };
  pendingRequests = pendingRequests.filter(
    (p) => Date.now() - p.receivedAt <= 7 * 24 * 3600 * 1000);
  if (shouldPromptRequest(pendingRequests, incoming)) {
    pendingRequests.push(incoming);
    save(K.pendingRequests, pendingRequests);
    render();
  }
}

async function handleRemoteBlock(blockJson) {
  if (!blockJson) return;
  const result = await mergeRemoteBlock(chain, blockJson);
  if (result.status === 'merged') {
    orphanBlocks.delete(result.block.hash);
    prunePending(chain); saveChain(); render();
    for (const orphan of [...orphanBlocks.values()])
      await handleRemoteBlock(orphan.toJSON());
  } else if (result.status === 'orphan') {
    if (orphanBlocks.size < 50 && !orphanBlocks.has(result.block.hash)) {
      orphanBlocks.set(result.block.hash, result.block);
      // Parent may never arrive (e.g. sender practised first, so ancestry
      // differs). After a grace period, re-queue the signed items that
      // involve me so my graph still converges.
      setTimeout(() => {
        if (orphanBlocks.delete(result.block.hash))
          relayQueue = relayQueue.then(() => requeueMyItems(result.block)).catch(() => {});
      }, 15_000);
    }
  } else if (result.status === 'fork') {
    await requeueMyItems(result.block);
  }
  // 'duplicate' / 'invalid': nothing to do — invalid means forged, rejected.
}

/** From a fork/orphan block, adopt the signed items that involve me
 *  (connections, referrals, transfers). Each is signature- and
 *  balance-checked by the protocol before sealing. */
async function requeueMyItems(block) {
  if (!wallet || !block) return;
  let added = 0;
  for (const conn of block.connections) {
    if (conn.a !== wallet.address && conn.b !== wallet.address) continue;
    if (chain.connectionsOf(wallet.address).includes(
          conn.a === wallet.address ? conn.b : conn.a)) continue;
    try { await chain.addConnection(conn); added++; } catch { /* duplicate/forged */ }
  }
  for (const ref of block.referrals ?? []) {
    if (ref.invitee !== wallet.address && ref.referrer !== wallet.address) continue;
    try { await chain.addReferral(ref); added++; } catch { /* already declared */ }
  }
  for (const tx of block.transactions) {
    if (tx.type !== 'transfer') continue;
    if (tx.from !== wallet.address && tx.to !== wallet.address) continue;
    try { await chain.addTransaction(tx); added++; } catch { /* double-spend/forged */ }
  }
  if (added) {
    chain.sealBlock(); saveChain(); publishLatestBlock(); render();
  }
}

function renderRequests() {
  const card = $('requests-card');
  if (!card) return;
  const live = wallet ? pendingRequests.filter((p) =>
    !chain.connectionsOf(wallet.address).includes(p.fromAddress)) : [];
  card.hidden = live.length === 0;
  $('requests-list').innerHTML = live.map((p, i) => `
    <div class="request-row">
      <p><strong>${esc(p.from?.name || nameOf(p.fromAddress))}</strong> wants to connect
         with you. Connecting is free, and you both move closer to earning a coin.</p>
      <button class="primary huge" data-request-accept="${i}">✅ Yes, connect</button>
      <button class="ghost big-btn" data-request-ignore="${i}">Not now</button>
    </div>`).join('');
  $('requests-list').querySelectorAll('[data-request-accept]').forEach((btn) => {
    btn.onclick = () => acceptRequest(live[Number(btn.dataset.requestAccept)]);
  });
  $('requests-list').querySelectorAll('[data-request-ignore]').forEach((btn) => {
    btn.onclick = () => {
      const target = live[Number(btn.dataset.requestIgnore)];
      pendingRequests = pendingRequests.filter((p) => p.pairKey !== target.pairKey);
      save(K.pendingRequests, pendingRequests); render();
    };
  });
}
async function acceptRequest(request) {
  const status = $('requests-status');
  try {
    const { valid, event } = await verifyConnectionSignatures(request.event);
    if (!valid || !event) throw new Error('That request could not be verified.');
    pendingRequests = pendingRequests.filter((p) => p.pairKey !== request.pairKey);
    save(K.pendingRequests, pendingRequests);
    await completeConnection(event, request.from, request.referral ?? null);
  } catch (err) {
    status.className = 'err'; status.textContent = friendlyError(err);
  }
}

// --- practice people (simulated, clearly labelled) ---
async function seedDemo() {
  const status = $('demo-status');
  status.className = ''; status.textContent = 'Adding practice people…';
  $('seed-demo').disabled = true;
  try {
    if (!demoAttestor) {
      demoAttestor = await createWallet();
      save(K.demoAttestor, demoAttestor);
      if (chain.height === 0 && !chain.trustedAttestors.has(demoAttestor.address)) {
        chain = freshChain(); saveChain();
      }
    }
    if (!chain.trustedAttestors.has(demoAttestor.address))
      throw new Error('This phone has older records. Open Advanced and tap "Reset everything", then try again.');
    const names = ['Amina', 'Brian', 'Chao', 'Diana', 'Eli', 'Fatima', 'George', 'Hana'];
    const community = [];
    for (const name of names)
      community.push({ name, wallet: await createWallet(), kind: 'practice' });
    const celeb = { name: '⭐ Celebrity', wallet: await createWallet(), kind: 'celebrity' };
    const fans = [];
    for (let i = 0; i < 12; i++)
      fans.push({ name: `Fan ${i + 1}`, wallet: await createWallet(), kind: 'fan' });
    demoPeople = [...community, celeb, ...fans];
    save(K.demoPeople, demoPeople);

    for (const p of community)
      await chain.addAttestation(await createSignedAttestation(p.wallet, 1, demoAttestor));
    await chain.addAttestation(await createSignedAttestation(celeb.wallet, 2, demoAttestor));
    chain.sealBlock();
    const link = async (x, y) =>
      chain.addConnection(await createSignedConnection(x.wallet, y.wallet));
    for (let i = 0; i < community.length; i++) {
      await link(community[i], community[(i + 1) % community.length]);
      await link(community[i], community[(i + 2) % community.length]);
    }
    for (let i = 0; i < fans.length; i++) await link(fans[i], fans[(i + 1) % fans.length]);
    for (const f of fans) await link(celeb, f);
    for (const p of community) await link(celeb, p);
    chain.sealBlock(); saveChain(); render();
    status.className = 'ok';
    status.textContent = 'Practice people are here ✓ Tap Connect on someone to try it.';
  } catch (err) {
    status.className = 'err'; status.textContent = friendlyError(err);
  } finally { $('seed-demo').disabled = false; }
}
$('seed-demo').onclick = seedDemo;

async function connectToPractice(address) {
  const person = demoPeople.find((p) => p.wallet.address === address);
  const status = $('demo-status');
  try {
    const before = chain.balanceOf(wallet.address);
    await chain.addConnection(await createSignedConnection(wallet, person.wallet));
    chain.sealBlock(); saveChain(); render();
    const earned = chain.balanceOf(wallet.address) - before;
    status.className = 'ok';
    status.textContent = earned > 0
      ? `🎉 Connected with ${person.name} — you earned ${fmt(earned, 6)} coin(s)! Your balance is now ${fmt(chain.balanceOf(wallet.address), 6)} coins.`
      : `🤝 Connected with ${person.name}! Watch the dots at the top — you are closer to a coin.`;
    $('home-card').scrollIntoView({ behavior: 'smooth' });
  } catch (err) {
    status.className = 'err'; status.textContent = friendlyError(err);
  }
}

// --- send coins: pick a person, type amount, confirm ---
$('send-form').onsubmit = (e) => {
  e.preventDefault();
  const status = $('send-status');
  const to = $('send-to').value;
  const amount = Number($('send-amount').value);
  if (!to) { status.className = 'err'; status.textContent = 'Choose who to send to.'; return; }
  if (!(amount > 0)) { status.className = 'err'; status.textContent = 'Type how many coins to send.'; return; }
  if (amount > chain.availableBalance(wallet.address)) {
    status.className = 'err';
    status.textContent = `You have ${fmt(chain.availableBalance(wallet.address), 6)} coins ready to send.`;
    return;
  }
  pendingSend = { to, name: nameOf(to), amount, memo: $('send-memo').value.trim() };
  $('send-confirm-text').textContent =
    `Send ${fmt(amount, 6)} coin(s) to ${pendingSend.name}?`;
  $('send-form').hidden = true;
  $('send-confirm').hidden = false;
  status.textContent = '';
};
$('send-no').onclick = () => {
  pendingSend = null;
  $('send-confirm').hidden = true;
  render();
};
$('send-yes').onclick = async () => {
  const status = $('send-status');
  if (!pendingSend) return;
  $('send-yes').disabled = true;
  try {
    const tx = await createSignedTransaction(
      wallet, pendingSend.to, pendingSend.amount, { memo: pendingSend.memo });
    await chain.addTransaction(tx);
    chain.sealBlock(); saveChain(); publishLatestBlock();
    status.className = 'ok';
    status.textContent = `✅ Sent ${fmt(pendingSend.amount, 6)} coin(s) to ${pendingSend.name}.`;
    pendingSend = null;
    $('send-confirm').hidden = true;
    $('send-form').reset();
    render();
  } catch (err) {
    status.className = 'err'; status.textContent = friendlyError(err);
  } finally { $('send-yes').disabled = false; }
};

// --- save / restore account file ---
$('save-account').onclick = async () => {
  const status = $('backup-status');
  if (sessionPassword) {
    download('connection-coin-account.json', await encryptWallet(wallet, sessionPassword));
    status.className = 'ok';
    status.textContent = '✅ Account file saved. It opens with your account password. Keep it somewhere private.';
  } else {
    $('backup-password-row').hidden = false;
    status.className = '';
    status.textContent = 'Choose a password for the file, then tap "Save the file".';
    $('backup-password').focus();
  }
};
$('backup-confirm').onclick = async () => {
  const status = $('backup-status');
  const password = $('backup-password').value;
  if (password.length < 8) {
    status.className = 'err';
    status.textContent = 'The password needs at least 8 characters.';
    return;
  }
  download('connection-coin-account.json', await encryptWallet(wallet, password));
  $('backup-password').value = '';
  $('backup-password-row').hidden = true;
  status.className = 'ok';
  status.textContent = '✅ Account file saved. Remember its password — without it, the file cannot be opened.';
};

async function handleRestoreFile(file, rowId, statusEl) {
  try {
    const data = JSON.parse(await file.text());
    if (data?.format === 'connection-coin-keystore-v1') {
      pendingRestore = { data, rowId };
      $(rowId).hidden = false;
      $(rowId).querySelector('input').focus();
      statusEl.className = '';
      statusEl.textContent = 'That file is protected. Type its password to open it.';
    } else if (data?.address && data?.privateKeyJwk) {
      await adoptWallet(data, null);
      statusEl.className = 'ok';
      statusEl.textContent = '✅ Account opened on this phone.';
    } else {
      throw new Error('That file is not a Connection Coin account file.');
    }
  } catch (err) {
    statusEl.className = 'err'; statusEl.textContent = friendlyError(err);
  }
}
async function adoptWallet(restored, password) {
  wallet = restored;
  sessionPassword = password;
  lockedKeystore = null;
  if (!hasPostQuantumKeys(wallet)) addPostQuantumKeys(wallet);
  await persistWallet();
  await afterAccountReady($('home-status'), '✅ Your account is open on this phone.');
}
async function confirmRestore(passwordInputId, rowId, statusEl) {
  if (!pendingRestore) return;
  try {
    const restored = await decryptWallet(pendingRestore.data, $(passwordInputId).value);
    const password = $(passwordInputId).value;
    $(passwordInputId).value = '';
    $(rowId).hidden = true;
    pendingRestore = null;
    await adoptWallet(restored, password);
    statusEl.className = 'ok';
    statusEl.textContent = '✅ Account opened on this phone.';
  } catch (err) {
    statusEl.className = 'err'; statusEl.textContent = friendlyError(err);
  }
}
$('restore-file-welcome').onchange = (e) =>
  e.target.files[0] && handleRestoreFile(e.target.files[0], 'restore-password-row', $('signup-status'));
$('restore-confirm').onclick = () =>
  confirmRestore('restore-password', 'restore-password-row', $('signup-status'));
$('restore-file').onchange = (e) =>
  e.target.files[0] && handleRestoreFile(e.target.files[0], 'restore-password-row-2', $('backup-status'));
$('restore-confirm-2').onclick = () =>
  confirmRestore('restore-password-2', 'restore-password-row-2', $('backup-status'));

$('set-password-btn').onclick = async () => {
  const status = $('set-password-status');
  const password = $('set-password').value;
  if (password.length < 8) {
    status.className = 'err';
    status.textContent = 'Your password needs at least 8 characters.';
    return;
  }
  sessionPassword = password;
  await persistWallet(); // stores encrypted, removes the plain copy
  $('set-password').value = '';
  render();
  status.className = 'ok';
  status.textContent = '🔒 Done. Next time, this phone will ask for your password. Do not forget it!';
};

// --- relay settings (Advanced) ---
$('relay-list').value = relayList().join('\n');
$('relay-save').onclick = () => {
  const list = $('relay-list').value.split('\n').map((s) => s.trim()).filter(Boolean);
  const status = $('relay-save-status');
  if (!list.length || !list.every(isRelayUrl)) {
    status.className = 'err';
    status.textContent = 'Each relay must be a wss:// address, one per line.';
    return;
  }
  save(K.relays, list);
  startRelays();
  status.className = 'ok';
  status.textContent = `Saved ✓ Connecting to ${list.length} relay(s)…`;
};
$('relay-reset').onclick = () => {
  save(K.relays, null);
  $('relay-list').value = DEFAULT_RELAYS.join('\n');
  startRelays();
  $('relay-save-status').className = 'ok';
  $('relay-save-status').textContent = 'Default relays restored ✓';
};

// --- advanced tools (unchanged behaviour, technical words allowed here) ---
$('copy-address').onclick = () => navigator.clipboard?.writeText(wallet.address);
$('export-wallet').onclick = () => download('connection-coin-wallet.json', wallet);
$('forget-wallet').onclick = () => {
  if (confirm('Remove your account from this phone? If you have not saved your account file, your coins are gone forever.')) {
    wallet = null; sessionPassword = null; lockedKeystore = null;
    save(K.wallet, null); save(K.walletEnc, null);
    render();
  }
};
$('import-wallet').onchange = async (e) => {
  if (e.target.files[0])
    await handleRestoreFile(e.target.files[0], 'restore-password-row-2', $('backup-status'));
};

$('request-form').onsubmit = async (e) => {
  e.preventDefault();
  const status = $('connect-status');
  try {
    const event = new ConnectionEvent({
      a: wallet.address, b: $('peer-address').value.trim(),
      publicKeyA: wallet.publicKey, publicKeyB: $('peer-pubkey').value.trim(),
    });
    await signConnection(event, wallet);
    download('connection-request.json', event.toJSON());
    status.className = 'ok';
    status.textContent = 'Request signed ✓ Send the file to them; they open it here to countersign.';
  } catch (err) { status.className = 'err'; status.textContent = friendlyError(err); }
};
$('request-relay-btn').onclick = async () => {
  const status = $('connect-status');
  try {
    if (!wallet) throw new Error('Create your account first');
    const peerNostr = $('peer-nostr-pubkey').value.trim();
    if (!/^[0-9a-f]{64}$/.test(peerNostr))
      throw new Error('Their transport public key (64 hex) is needed for automatic delivery — it is in their connect link/QR, or use the JSON file.');
    const peerKem = $('peer-kem-pubkey-request').value.trim();
    if (!peerKem)
      throw new Error('Their ML-KEM public key is needed so the request travels encrypted — it is in their connect link, or use the JSON file.');
    const event = new ConnectionEvent({
      a: wallet.address, b: $('peer-address').value.trim(),
      publicKeyA: wallet.publicKey, publicKeyB: $('peer-pubkey').value.trim(),
    });
    await signConnection(event, wallet);
    const sent = publishSafe(await connectionEnvelope({ wallet, type: 'connect-request',
      event, fromName: myName(), toNostrPublicKey: peerNostr,
      recipientKemPublicKey: peerKem }));
    status.className = 'ok';
    status.textContent = sent
      ? 'Encrypted request sent via relays ✓ They approve with one tap; you connect automatically.'
      : 'You are offline — the request is queued and will send when you reconnect.';
  } catch (err) { status.className = 'err'; status.textContent = friendlyError(err); }
};
$('import-request').onchange = async (e) => {
  const status = $('connect-status');
  try {
    if (!wallet) throw new Error('Create your account first');
    const event = ConnectionEvent.fromJSON(JSON.parse(await e.target.files[0].text()));
    await signConnection(event, wallet);
    await chain.addConnection(event);
    chain.sealBlock(); saveChain(); publishLatestBlock(); render();
    status.className = 'ok';
    status.textContent = 'Connection confirmed ✓';
  } catch (err) { status.className = 'err'; status.textContent = friendlyError(err); }
};

$('encrypt-form').onsubmit = async (e) => {
  e.preventDefault();
  const status = $('crypto-status');
  try {
    const payload = await encryptForRecipient(
      $('peer-kem-pubkey').value.trim(), $('encrypt-msg').value.trim());
    download('encrypted-request.json', payload);
    status.className = 'ok';
    status.textContent = 'Encrypted ✓ Only their secret key can open it.';
  } catch (err) { status.className = 'err'; status.textContent = friendlyError(err); }
};
$('decrypt-request').onchange = async (e) => {
  const status = $('crypto-status');
  try {
    if (!wallet?.kemSecretKey) throw new Error('Create your account first');
    const plain = await decryptWithKem(
      wallet.kemSecretKey, JSON.parse(await e.target.files[0].text()));
    status.className = 'ok'; status.textContent = `🔓 Decrypted: ${plain}`;
  } catch { status.className = 'err'; status.textContent = 'Decryption failed — wrong key or tampered file.'; }
};

async function practiceTier(tier) {
  const status = $('tier-note');
  try {
    if (!demoAttestor) {
      demoAttestor = await createWallet();
      save(K.demoAttestor, demoAttestor);
    }
    if (!chain.trustedAttestors.has(demoAttestor.address))
      throw new Error('Add the practice people first (that sets up practice verification), or reset in Advanced.');
    await chain.addAttestation(await createSignedAttestation(wallet, tier, demoAttestor));
    chain.sealBlock(); saveChain(); render();
    $('tier-note').className = 'ok';
    $('tier-note').textContent =
      `Practice verification recorded ✓ (in real life a verification company signs this — no documents are stored)`;
  } catch (err) { status.className = 'err'; status.textContent = friendlyError(err); }
}
$('tier1').onclick = () => practiceTier(1);
$('tier2').onclick = () => practiceTier(2);

$('seal').onclick = () => {
  try {
    const block = chain.sealBlock();
    saveChain(); publishLatestBlock(); render();
    $('seal-status').textContent = `Block #${block.index} sealed. Sealing pays nothing — connections earn.`;
  } catch (err) { $('seal-status').textContent = friendlyError(err); }
};
$('send-address-form').onsubmit = async (e) => {
  e.preventDefault();
  const status = $('send-address-status');
  try {
    const tx = await createSignedTransaction(
      wallet, $('recipient').value.trim(), Number($('amount').value),
      { memo: $('memo').value.trim() });
    await chain.addTransaction(tx);
    chain.sealBlock(); saveChain(); publishLatestBlock(); render();
    status.className = 'ok';
    status.textContent = 'Sent and confirmed ✓';
    e.target.reset();
  } catch (err) { status.className = 'err'; status.textContent = friendlyError(err); }
};

$('validate').onclick = async () => {
  const { valid, errors } = await chain.validate();
  const el = $('chain-status');
  el.className = valid ? 'ok' : 'err';
  el.textContent = valid
    ? `✓ Everything checks out — ${chain.chain.length} blocks; every agreement, coin and balance recomputed and verified.`
    : `✗ Something is wrong: ${errors.join(' · ')}`;
};
$('tamper').onclick = async () => {
  const target = chain.chain.find((b) => b.transactions.some((t) => t.type === 'connection-mint'));
  if (!target) { $('chain-status').textContent = 'Earn a coin by connecting first, then try tampering.'; return; }
  const tx = target.transactions.find((t) => t.type === 'connection-mint');
  const original = tx.amount;
  tx.amount = original * 100;
  render();
  const { valid, errors } = await chain.validate();
  $('chain-status').className = 'err';
  $('chain-status').textContent =
    `😈 Changed an earned ${original} CC to ${tx.amount} CC. Checking says: ${valid ? 'valid?!' : errors.join(' · ')} — putting it back…`;
  setTimeout(() => {
    tx.amount = original; render();
    $('chain-status').className = 'ok';
    $('chain-status').textContent = 'Put back. Earned coins are recomputed from connections, so fake coins never pass the check.';
  }, 4000);
};
$('export-chain').onclick = () => download('connection-coin-chain.json', chain.toJSON());
$('import-chain').onchange = async (e) => {
  try {
    const imported = Blockchain.fromJSON(JSON.parse(await e.target.files[0].text()));
    if (imported.founderAddress !== FOUNDER_ADDRESS)
      throw new Error('Refusing: this record belongs to a different Connection Coin (founder does not match).');
    const { valid, errors } = await imported.validate();
    if (!valid) throw new Error(`Refusing damaged record: ${errors.join(' · ')}`);
    chain = imported; saveChain(); render();
    $('chain-status').className = 'ok'; $('chain-status').textContent = 'Record imported and checked ✓';
  } catch (err) { $('chain-status').className = 'err'; $('chain-status').textContent = friendlyError(err); }
};
$('reset-chain').onclick = () => {
  if (confirm('Start completely fresh on this phone? Practice people and records here will be cleared.')) {
    chain = freshChain();
    demoPeople = []; save(K.demoPeople, null);
    saveChain(); render();
  }
};

startRelays();
render();
// Tell the watchdog in index.html the app started (hides the
// "Something didn't load" card if a slow network showed it).
window.__ccReady = true;
const appErrorCard = $('app-error');
if (appErrorCard) appErrorCard.hidden = true;
if (wallet) {
  resolvePendingAccept().then(render);
  processPendingDone();
}
