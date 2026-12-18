// Connection Coin v3 UI — Proof-of-Connection. All state in localStorage.
import {
  Blockchain, Transaction, ConnectionEvent,
  createSignedConnection, createSignedAttestation, signConnection,
  FOUNDER_ADDRESS,
} from './blockchain.js';
import { createWallet, importPrivateKey, sign } from './crypto.js';

const $ = (id) => document.getElementById(id);
const short = (a) => (a ? `${a.slice(0, 8)}…${a.slice(-4)}` : '—');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (x, d = 2) => Number(x).toFixed(d).replace(/\.?0+$/, '') || '0';

// Demo attestor: a local wallet that signs DEMO tier attestations. In
// production this role belongs to a KYC provider; here it is labelled demo.
let demoAttestor = load('connection-coin-demo-attestor-v3');
let chain = loadChain();
let wallet = load('connection-coin-wallet-v3');
let demoPeople = load('connection-coin-demo-people-v3') ?? []; // [{name, wallet}]

function load(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
function save(key, value) {
  if (value) localStorage.setItem(key, JSON.stringify(value));
  else localStorage.removeItem(key);
}
function loadChain() {
  try {
    const raw = localStorage.getItem('connection-coin-chain-v3');
    if (raw) return Blockchain.fromJSON(JSON.parse(raw));
  } catch { /* corrupted storage falls through to a fresh chain */ }
  return freshChain();
}
function freshChain() {
  return new Blockchain({
    trustedAttestors: demoAttestor ? [demoAttestor.address] : [],
  });
}
function saveChain() { save('connection-coin-chain-v3', chain.toJSON()); }
function download(name, data) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  a.download = name; a.click(); URL.revokeObjectURL(a.href);
}
const nameOf = (address) => {
  if (wallet && address === wallet.address) return 'You';
  if (address === FOUNDER_ADDRESS) return 'Founder';
  return demoPeople.find((p) => p.wallet.address === address)?.name ?? short(address);
};
const tierBadge = (t) => ['Tier 0 · open', 'Tier 1 · phone ✓', 'Tier 2 · ID ✓'][t] ?? `Tier ${t}`;

function render() {
  $('stat-difficulty').textContent = fmt(chain.connectionsPerCoin);
  $('stat-supply').textContent = chain.totalSupply.toLocaleString();
  $('stat-minted').textContent = chain.connectionMintedSupply.toLocaleString();
  $('stat-height').textContent = chain.height;

  $('no-wallet').hidden = !!wallet;
  $('has-wallet').hidden = !wallet;
  $('send-btn').disabled = !wallet;
  $('request-btn').disabled = !wallet;
  $('tier1').disabled = !wallet || chain.tierOf(wallet.address) >= 1;
  $('tier2').disabled = !wallet || chain.tierOf(wallet.address) >= 2;
  if (wallet) {
    const balance = chain.balanceOf(wallet.address);
    $('wallet-address').textContent = wallet.address;
    $('my-pubkey').textContent = wallet.publicKey;
    $('user-balance').textContent = fmt(balance, 6);
    const avail = chain.availableBalance(wallet.address);
    $('available-note').textContent = avail !== balance ? `(${fmt(avail, 6)} CC available, rest pending)` : '';
    $('wallet-meta').textContent =
      `${tierBadge(chain.tierOf(wallet.address))} · weight ${fmt(chain.weightOf(wallet.address))} · ` +
      `${chain.connectionsOf(wallet.address).length} connections · ` +
      (chain.isEstablished(wallet.address) ? 'established ✓' : 'not established yet');
    const credit = chain.creditOf(wallet.address);
    const need = chain.connectionsPerCoin;
    $('credit-bar').style.width = `${Math.min(100, (credit / need) * 100)}%`;
    $('credit-note').textContent =
      `Minting credit ${fmt(credit)} / ${fmt(need)} — connect to established people to earn the next coin.`;
    $('tier-note').textContent = `Your tier: ${tierBadge(chain.tierOf(wallet.address))}. ` +
      'Higher tier = your connections are worth more to others, and your weight rises.';
  }

  renderDemoPeople();
  renderMints();
  renderChain();
  drawGraph();
}

function renderDemoPeople() {
  const el = $('demo-people');
  if (!demoPeople.length) { el.innerHTML = ''; return; }
  const connected = wallet ? new Set(chain.connectionsOf(wallet.address)) : new Set();
  el.innerHTML = demoPeople.map((p) => {
    const addr = p.wallet.address;
    const isConn = connected.has(addr);
    return `<div class="person">
      <div><strong>${esc(p.name)}</strong> <span class="badge">demo</span><br>
      <small>${tierBadge(chain.tierOf(addr))} · weight ${fmt(chain.weightOf(addr))} · ` +
      `${chain.connectionsOf(addr).length} connections · ` +
      `${chain.isEstablished(addr) ? 'established ✓' : 'not established'} · ` +
      `credit for connecting: ${fmt(chain.state.creditFor(addr))}</small></div>
      <button data-connect="${esc(addr)}" ${!wallet || isConn ? 'disabled' : ''}>
        ${isConn ? 'Connected ✓' : 'Connect'}</button>
    </div>`;
  }).join('');
  el.querySelectorAll('[data-connect]').forEach((btn) => {
    btn.onclick = () => connectToDemo(btn.dataset.connect);
  });
}

function renderMints() {
  const mints = chain.mintHistory();
  $('mint-history').innerHTML = mints.length
    ? [...mints].reverse().slice(0, 20).map((m) =>
      `<div class="tx">🪙 <strong>${m.amount} CC</strong> minted to ${esc(nameOf(m.to))} ` +
      `<span class="meta">block #${m.block} · ${new Date(m.timestamp).toLocaleString()}</span></div>`).join('')
    : '<p class="hint">No coins minted by connections yet. Seed the demo community and connect.</p>';
}

function renderChain() {
  const txHtml = (tx) => `<div class="tx">${tx.type === 'founder-allocation'
    ? `🏦 Founder allocation → <code>${esc(short(tx.to))}</code>`
    : tx.type === 'connection-mint'
      ? `🪙 Connection mint → ${esc(nameOf(tx.to))}`
      : `<code>${esc(short(tx.from))}</code> → <code>${esc(short(tx.to))}</code>`}
    <strong>${fmt(tx.amount, 6)} CC</strong>${tx.memo ? ` · ${esc(tx.memo)}` : ''}</div>`;
  const connHtml = (c) =>
    `<div class="tx">🤝 ${esc(nameOf(c.a))} ⇄ ${esc(nameOf(c.b))} <span class="meta">mutually signed ✓</span></div>`;
  const attHtml = (a) =>
    `<div class="tx">🪪 ${esc(nameOf(a.address))} → ${tierBadge(a.tier)} <span class="meta">attested ✓</span></div>`;

  const pending = chain.pendingTransactions.length + chain.pendingConnections.length +
    chain.pendingAttestations.length;
  $('pending-list').innerHTML = pending
    ? `<div class="block pending"><h3>⏳ Pending (${pending}) — seal a block to confirm</h3>` +
      chain.pendingConnections.map(connHtml).join('') +
      chain.pendingAttestations.map(attHtml).join('') +
      chain.pendingTransactions.map(txHtml).join('') + '</div>'
    : '';

  $('chain').innerHTML = [...chain.chain].reverse().map((b) => `
    <div class="block">
      <h3>Block #${b.index}${b.index === 0 ? ' (genesis)' : ''}</h3>
      <div class="meta">hash <code>${b.hash}</code><br>
      prev <code>${b.previousHash}</code> · nonce ${b.nonce} · ${new Date(b.timestamp).toLocaleString()}</div>
      ${b.attestations.map(attHtml).join('')}
      ${b.connections.map(connHtml).join('')}
      ${b.transactions.map(txHtml).join('') || '<div class="tx">Empty block.</div>'}
    </div>`).join('');
}

// --- connection graph (centrepiece; node size = weight) ---
function drawGraph() {
  const canvas = $('network');
  const ctx = canvas.getContext('2d');
  const state = chain.state;
  const ids = [...state.adjacency.keys()];
  const weights = state.weights();
  // Layout: you in the centre (if present), others on a ring sorted by weight.
  const centre = wallet?.address;
  const others = ids.filter((id) => id !== centre)
    .sort((x, y) => (weights.get(y) ?? 0) - (weights.get(x) ?? 0));
  const pos = new Map();
  if (centre && ids.includes(centre)) pos.set(centre, [canvas.width / 2, canvas.height / 2]);
  others.forEach((id, i) => {
    const a = (i / Math.max(others.length, 1)) * Math.PI * 2 - Math.PI / 2;
    const rx = canvas.width / 2 - 70, ry = canvas.height / 2 - 45;
    pos.set(id, [canvas.width / 2 + Math.cos(a) * rx, canvas.height / 2 + Math.sin(a) * ry]);
  });
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#232a35'; ctx.lineWidth = 1.5;
  for (const id of ids) for (const nb of state.adjacency.get(id)) {
    if (!pos.has(id) || !pos.has(nb)) continue;
    ctx.beginPath(); ctx.moveTo(...pos.get(id)); ctx.lineTo(...pos.get(nb)); ctx.stroke();
  }
  for (const id of ids) {
    if (!pos.has(id)) continue;
    const [x, y] = pos.get(id);
    const w = weights.get(id) ?? 0;
    const r = 7 + Math.min(20, w * 5);
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = id === centre ? '#ffd166'
      : id === FOUNDER_ADDRESS ? '#ff9f43'
      : chain.isEstablished(id) ? '#00c896' : '#5a6a7a';
    ctx.fill();
    ctx.fillStyle = '#c8d3de'; ctx.font = '11px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(nameOf(id), x, y - r - 5);
    ctx.fillStyle = '#93a1b0';
    ctx.fillText(fmt(w, 1), x, y + 4);
  }
  $('graph-note').textContent = ids.length <= 1
    ? 'Only the founder node exists so far. Create a wallet and seed the demo community.'
    : `${ids.length} people in the graph · gold = you · orange = founder · teal = established · grey = not established. Numbers are network weight.`;
}

// --- demo community (simulated, labelled) ---
async function seedDemo() {
  const status = $('demo-status');
  status.textContent = 'Seeding demo community…';
  if (!demoAttestor) {
    demoAttestor = await createWallet();
    save('connection-coin-demo-attestor-v3', demoAttestor);
    if (chain.height === 0 && !chain.trustedAttestors.has(demoAttestor.address)) {
      chain = freshChain(); saveChain();
    }
  }
  if (!chain.trustedAttestors.has(demoAttestor.address)) {
    status.textContent = 'This chain predates the demo attestor — Reset the chain, then seed again.';
    return;
  }
  const names = ['Amina', 'Brian', 'Chao', 'Diana', 'Eli', 'Fatima', 'George', 'Hana'];
  const community = [];
  for (const name of names) community.push({ name, wallet: await createWallet() });
  const celeb = { name: '⭐ Demo Celebrity', wallet: await createWallet() };
  const fans = [];
  for (let i = 0; i < 12; i++) fans.push({ name: `Fan ${i + 1}`, wallet: await createWallet() });
  demoPeople = [...community, celeb, ...fans];
  save('connection-coin-demo-people-v3', demoPeople);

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
  chain.sealBlock();
  saveChain(); render();
  status.textContent = 'Demo community seeded ✓ Now connect to people below to mint.';
}

async function connectToDemo(address) {
  const person = demoPeople.find((p) => p.wallet.address === address);
  const status = $('connect-status');
  try {
    const event = await createSignedConnection(wallet, person.wallet);
    const preview = await chain.addConnection(event);
    chain.sealBlock();
    saveChain(); render();
    const credit = Math.max(preview.creditA, preview.creditB);
    status.className = 'ok';
    status.textContent = `Connected to ${person.name} (demo countersignature) ✓ Earned ${fmt(credit)} minting credit. Balance: ${fmt(chain.balanceOf(wallet.address), 6)} CC.`;
  } catch (err) {
    status.className = 'err'; status.textContent = err.message;
  }
}

// --- actions ---
$('create-wallet').onclick = async () => {
  wallet = await createWallet();
  save('connection-coin-wallet-v3', wallet); render();
};
$('copy-address').onclick = () => navigator.clipboard?.writeText(wallet.address);
$('export-wallet').onclick = () => download('connection-coin-wallet.json', wallet);
$('forget-wallet').onclick = () => {
  if (confirm('Forget this wallet? Export it first or its coins are lost forever.')) {
    wallet = null; save('connection-coin-wallet-v3', null); render();
  }
};
$('import-wallet').onchange = async (e) => {
  try {
    const data = JSON.parse(await e.target.files[0].text());
    if (!data.address || !data.privateKeyJwk) throw new Error('Not a Connection Coin wallet file');
    wallet = data; save('connection-coin-wallet-v3', wallet); render();
  } catch (err) { alert(err.message); }
};
$('seed-demo').onclick = () => seedDemo().catch((err) => { $('demo-status').textContent = err.message; });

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
    status.textContent = 'Request signed ✓ Send the JSON to them; they import & countersign to complete the connection.';
  } catch (err) { status.className = 'err'; status.textContent = err.message; }
};
$('import-request').onchange = async (e) => {
  const status = $('connect-status');
  try {
    if (!wallet) throw new Error('Create a wallet first');
    const event = ConnectionEvent.fromJSON(JSON.parse(await e.target.files[0].text()));
    await signConnection(event, wallet); // countersign (throws if not a party)
    const preview = await chain.addConnection(event);
    chain.sealBlock(); saveChain(); render();
    status.className = 'ok';
    status.textContent = `Connection confirmed & sealed ✓ Credit earned: ${fmt(Math.max(preview.creditA, preview.creditB))}.`;
  } catch (err) { status.className = 'err'; status.textContent = err.message; }
};

async function demoTier(tier) {
  const status = $('connect-status');
  try {
    if (!demoAttestor) {
      demoAttestor = await createWallet();
      save('connection-coin-demo-attestor-v3', demoAttestor);
    }
    if (!chain.trustedAttestors.has(demoAttestor.address))
      throw new Error('Seed the demo community first (it sets up the demo attestor), or reset the chain.');
    await chain.addAttestation(await createSignedAttestation(wallet, tier, demoAttestor));
    chain.sealBlock(); saveChain(); render();
    status.className = 'ok';
    status.textContent = `Demo Tier ${tier} attestation recorded ✓ (production: signed by a KYC provider, no documents stored)`;
  } catch (err) { status.className = 'err'; status.textContent = err.message; }
}
$('tier1').onclick = () => demoTier(1);
$('tier2').onclick = () => demoTier(2);

$('seal').onclick = () => {
  try {
    const block = chain.sealBlock();
    saveChain(); render();
    $('seal-status').textContent = `Block #${block.index} sealed (nonce ${block.nonce}). Sealing pays nothing — connections mint.`;
  } catch (err) { $('seal-status').textContent = err.message; }
};
$('send-form').onsubmit = async (e) => {
  e.preventDefault();
  const status = $('send-status');
  try {
    const tx = new Transaction({
      from: wallet.address, to: $('recipient').value.trim(),
      amount: Number($('amount').value), memo: $('memo').value.trim(),
      publicKey: wallet.publicKey,
    });
    tx.signature = await sign(await importPrivateKey(wallet.privateKeyJwk), tx.hash());
    await chain.addTransaction(tx);
    saveChain(); render();
    status.className = 'ok';
    status.textContent = 'Signed & queued ✓ Seal a block to confirm it.';
    e.target.reset();
  } catch (err) { status.className = 'err'; status.textContent = err.message; }
};

$('validate').onclick = async () => {
  const { valid, errors } = await chain.validate();
  const el = $('chain-status');
  el.className = valid ? 'ok' : 'err';
  el.textContent = valid
    ? `✓ Chain valid — ${chain.chain.length} blocks; every signature, connection, mint and balance recomputed and checked.`
    : `✗ Invalid chain: ${errors.join(' · ')}`;
};
$('tamper').onclick = async () => {
  const target = chain.chain.find((b) => b.transactions.some((t) => t.type === 'connection-mint'));
  if (!target) { $('chain-status').textContent = 'Mint a coin by connecting first, then tamper with it.'; return; }
  const tx = target.transactions.find((t) => t.type === 'connection-mint');
  const original = tx.amount;
  tx.amount = original * 100;
  render();
  const { valid, errors } = await chain.validate();
  $('chain-status').className = 'err';
  $('chain-status').textContent =
    `😈 Changed a ${original} CC connection mint to ${tx.amount} CC in block #${target.index}. Validation says: ${valid ? 'valid?!' : errors.join(' · ')} — restoring…`;
  setTimeout(() => {
    tx.amount = original; render();
    $('chain-status').className = 'ok';
    $('chain-status').textContent = 'Restored. Mints are recomputed from connections, so forged coins do not validate.';
  }, 4000);
};
$('export-chain').onclick = () => download('connection-coin-chain.json', chain.toJSON());
$('import-chain').onchange = async (e) => {
  try {
    const imported = Blockchain.fromJSON(JSON.parse(await e.target.files[0].text()));
    if (imported.founderAddress !== FOUNDER_ADDRESS)
      throw new Error('Refusing chain: founder address does not match the pinned founder (different chain/fork).');
    const { valid, errors } = await imported.validate();
    if (!valid) throw new Error(`Refusing invalid chain: ${errors.join(' · ')}`);
    chain = imported; saveChain(); render();
    $('chain-status').className = 'ok'; $('chain-status').textContent = 'Chain imported & validated ✓';
  } catch (err) { $('chain-status').className = 'err'; $('chain-status').textContent = err.message; }
};
$('reset-chain').onclick = () => {
  if (confirm('Reset to a fresh genesis block? Export first if you want to keep this chain.')) {
    chain = freshChain();
    demoPeople = []; save('connection-coin-demo-people-v3', null);
    saveChain(); render();
  }
};

render();
