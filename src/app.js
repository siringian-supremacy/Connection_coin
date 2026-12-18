// Connection Coin UI wiring. All state lives in localStorage; no server, no tracking.
import { Blockchain, Transaction } from './blockchain.js';
import { createWallet, importPrivateKey, sign } from './crypto.js';
import { PeerNetwork } from './network.js';

const $ = (id) => document.getElementById(id);
const short = (a) => (a ? `${a.slice(0, 8)}…${a.slice(-4)}` : '⛏ reward');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let chain = loadChain();
let wallet = loadWallet();
const network = PeerNetwork.demo(12);

function loadChain() {
  try {
    const raw = localStorage.getItem('connection-coin-chain-v2');
    if (raw) return Blockchain.fromJSON(JSON.parse(raw));
  } catch { /* corrupted storage falls through to a fresh chain */ }
  return new Blockchain();
}
function saveChain() { localStorage.setItem('connection-coin-chain-v2', JSON.stringify(chain.toJSON())); }
function loadWallet() {
  try { return JSON.parse(localStorage.getItem('connection-coin-wallet-v2')); } catch { return null; }
}
function saveWallet() {
  if (wallet) localStorage.setItem('connection-coin-wallet-v2', JSON.stringify(wallet));
  else localStorage.removeItem('connection-coin-wallet-v2');
}
function download(name, data) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  a.download = name; a.click(); URL.revokeObjectURL(a.href);
}

function render() {
  $('stat-height').textContent = chain.height;
  $('stat-supply').textContent = chain.totalSupply;
  $('stat-pending').textContent = chain.pendingTransactions.length;
  $('stat-difficulty').textContent = chain.difficulty;
  $('difficulty-zeros').textContent = '0'.repeat(chain.difficulty);

  $('no-wallet').hidden = !!wallet;
  $('has-wallet').hidden = !wallet;
  $('mine').disabled = !wallet;
  $('send-btn').disabled = !wallet;
  if (wallet) {
    $('wallet-address').textContent = wallet.address;
    $('user-balance').textContent = chain.balanceOf(wallet.address);
    const avail = chain.availableBalance(wallet.address);
    $('available-note').textContent =
      avail !== chain.balanceOf(wallet.address) ? `(${avail} CC available, rest pending)` : '';
  }

  const txHtml = (tx) => `<div class="tx">${tx.isReward
    ? `<span class="reward">⛏ Mining reward</span> → <code>${esc(short(tx.to))}</code>`
    : `<code>${esc(short(tx.from))}</code> → <code>${esc(short(tx.to))}</code>`}
    <strong>${tx.amount} CC</strong>${tx.memo ? ` · ${esc(tx.memo)}` : ''}
    <div class="meta">${new Date(tx.timestamp).toLocaleString()}${tx.signature ? ' · signed ✓' : ''}</div></div>`;

  $('pending-list').innerHTML = chain.pendingTransactions.length
    ? `<div class="block pending"><h3>⏳ Pending pool (${chain.pendingTransactions.length}) — mine to confirm</h3>
       ${chain.pendingTransactions.map(txHtml).join('')}</div>` : '';

  $('chain').innerHTML = [...chain.chain].reverse().map((b) => `
    <div class="block">
      <h3>Block #${b.index}${b.index === 0 ? ' (genesis)' : ''}</h3>
      <div class="meta">hash <code>${b.hash}</code><br>
      prev <code>${b.previousHash}</code> · nonce ${b.nonce} · ${new Date(b.timestamp).toLocaleString()}</div>
      ${b.transactions.length ? b.transactions.map(txHtml).join('') : '<div class="tx">No transactions — every chain starts somewhere.</div>'}
    </div>`).join('');
  drawNetwork();
}

// --- peer network visualisation ---
function drawNetwork(lit = new Set()) {
  const canvas = $('network'); const ctx = canvas.getContext('2d');
  const ids = [...network.peers.keys()];
  const pos = new Map(ids.map((id, i) => {
    const a = (i / ids.length) * Math.PI * 2;
    return [id, [canvas.width / 2 + Math.cos(a) * 240, canvas.height / 2 + Math.sin(a) * 130]];
  }));
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = '#232a35'; ctx.lineWidth = 1.5;
  for (const id of ids) for (const n of network.neighbours(id)) {
    ctx.beginPath(); ctx.moveTo(...pos.get(id)); ctx.lineTo(...pos.get(n)); ctx.stroke();
  }
  for (const id of ids) {
    const [x, y] = pos.get(id);
    ctx.beginPath(); ctx.arc(x, y, lit.has(id) ? 13 : 9, 0, Math.PI * 2);
    ctx.fillStyle = lit.has(id) ? '#ffd166' : '#00c896'; ctx.fill();
    ctx.fillStyle = '#93a1b0'; ctx.font = '11px sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(id.replace('peer-', 'P'), x, y - 16);
  }
}
async function broadcast() {
  const hops = network.propagate('peer-1');
  const lit = new Set();
  for (let i = 0; i < hops.length; i++) {
    hops[i].forEach((id) => lit.add(id));
    drawNetwork(lit);
    $('propagate-status').textContent = `Hop ${i}: ${lit.size}/${network.size} peers have the block`;
    await new Promise((r) => setTimeout(r, 550));
  }
  $('propagate-status').textContent += ' — fully propagated ✓';
}

// --- actions ---
$('create-wallet').onclick = async () => { wallet = await createWallet(); saveWallet(); render(); };
$('copy-address').onclick = () => navigator.clipboard?.writeText(wallet.address);
$('export-wallet').onclick = () => download('connection-coin-wallet.json', wallet);
$('forget-wallet').onclick = () => {
  if (confirm('Forget this wallet? Export it first or its coins are lost forever.')) {
    wallet = null; saveWallet(); render();
  }
};
$('import-wallet').onchange = async (e) => {
  try {
    const data = JSON.parse(await e.target.files[0].text());
    if (!data.address || !data.privateKeyJwk) throw new Error('Not a Connection Coin wallet file');
    wallet = data; saveWallet(); render();
  } catch (err) { alert(err.message); }
};

$('mine').onclick = () => {
  $('mine-status').textContent = 'Mining…';
  setTimeout(() => { // let the status paint before the synchronous PoW loop
    const t0 = performance.now();
    const block = chain.minePendingTransactions(wallet.address);
    saveChain(); render(); broadcast();
    $('mine-status').textContent =
      `Block #${block.index} mined in ${Math.round(performance.now() - t0)}ms (nonce ${block.nonce}) +50 CC ✓`;
  }, 30);
};

$('send-form').onsubmit = async (e) => {
  e.preventDefault();
  const status = $('send-status');
  try {
    const tx = new Transaction({
      from: wallet.address,
      to: $('recipient').value.trim(),
      amount: Number($('amount').value),
      memo: $('memo').value.trim(),
      publicKey: wallet.publicKey,
    });
    tx.signature = await sign(await importPrivateKey(wallet.privateKeyJwk), tx.hash());
    await chain.addTransaction(tx);
    saveChain(); render(); broadcast();
    status.className = 'ok';
    status.textContent = `Signed & queued ✓ Mine a block to confirm it.`;
    e.target.reset();
  } catch (err) {
    status.className = 'err'; status.textContent = err.message;
  }
};

$('propagate').onclick = broadcast;
$('validate').onclick = async () => {
  const { valid, errors } = await chain.validate();
  const el = $('chain-status');
  el.className = valid ? 'ok' : 'err';
  el.textContent = valid
    ? `✓ Chain is valid — ${chain.chain.length} blocks, every hash, signature and balance checks out.`
    : `✗ Invalid chain: ${errors.join(' · ')}`;
};
$('tamper').onclick = async () => {
  const target = chain.chain.find((b) => b.transactions.some((t) => !t.isReward));
  if (!target) { $('chain-status').textContent = 'Mine a block with a real transaction first, then tamper with it.'; return; }
  const tx = target.transactions.find((t) => !t.isReward);
  const original = tx.amount;
  tx.amount = original * 100;
  render();
  const { valid, errors } = await chain.validate();
  $('chain-status').className = 'err';
  $('chain-status').textContent =
    `😈 Changed a ${original} CC payment to ${tx.amount} CC in block #${target.index}. Validation says: ${valid ? 'valid?!' : errors.join(' · ')} — restoring…`;
  setTimeout(async () => {
    tx.amount = original; render();
    $('chain-status').className = 'ok';
    $('chain-status').textContent = 'Restored. That is why rewriting history does not work.';
  }, 4000);
};
$('export-chain').onclick = () => download('connection-coin-chain.json', chain.toJSON());
$('import-chain').onchange = async (e) => {
  try {
    const imported = Blockchain.fromJSON(JSON.parse(await e.target.files[0].text()));
    const { valid, errors } = await imported.validate();
    if (!valid) throw new Error(`Refusing invalid chain: ${errors.join(' · ')}`);
    chain = imported; saveChain(); render();
    $('chain-status').className = 'ok'; $('chain-status').textContent = 'Chain imported & validated ✓';
  } catch (err) { $('chain-status').className = 'err'; $('chain-status').textContent = err.message; }
};
$('reset-chain').onclick = () => {
  if (confirm('Reset to a fresh genesis block? Export first if you want to keep this chain.')) {
    chain = new Blockchain(); saveChain(); render();
  }
};

render();
