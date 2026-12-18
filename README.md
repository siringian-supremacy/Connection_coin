# 🪙 Connection Coin

**Learn blockchain by building one in your browser.**

[![CI](https://github.com/siringian-supremacy/Connection_coin/actions/workflows/ci.yml/badge.svg)](https://github.com/siringian-supremacy/Connection_coin/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
![Zero dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)

Connection Coin is a complete, working blockchain that runs entirely in your
browser — real ECDSA wallets, signed transactions, proof-of-work mining, a
chain explorer, and a peer network built on the original idea: **every user
connects to 4 others**, and news gossips hop-by-hop through those connections.

▶️ **Live demo:** https://siringian-supremacy.github.io/Connection_coin/
*(enable GitHub Pages → Deploy from branch → `main` / root)*

> ⚠️ **Educational only.** Connection Coin is not real money, has no monetary
> value, and private keys live in your browser's localStorage. Never send it
> anything of value. What it *is* good for: understanding exactly how Bitcoin-
> style systems work, by using — and breaking — one.

## What you can do

- 👛 **Create a wallet** — a real ECDSA P-256 keypair generated in your browser; your address is a hash of your public key
- ⛏️ **Mine blocks** — brute-force a nonce until the block's SHA-256 hash starts with `00`, earn 50 CC
- 💸 **Send signed transactions** — change one digit after signing and the signature breaks
- 🕸️ **Watch gossip spread** through the 4-connections-per-peer network
- 🔗 **Explore the chain** — every block, hash link, nonce and transaction
- 😈 **Tamper demo** — rewrite a payment ×100 and watch validation catch it
- 📤 **Export/import** your chain and wallet as JSON; sync two browsers by hand
- 📱 **Install it** — offline-capable PWA, works with no connection after first load

## How it works

```mermaid
flowchart LR
    W[Wallet<br/>ECDSA keypair] -->|signs| TX[Transaction]
    TX --> P[Pending pool<br/>double-spend guard]
    P --> M[Miner<br/>proof of work]
    M --> B[Block<br/>hash + prev-hash link]
    B --> C[(Chain<br/>localStorage)]
    B -->|gossip, max 4 peers each| N[Peer network]
    C --> V[Validation<br/>hashes · signatures · balances]
```

**Mining** is a lottery you win by hashing: try nonce 0, 1, 2, … until
`SHA256(block contents + nonce)` starts with the required zeros. Finding it is
work; checking it is one hash. **Balances are never stored** — yours is the sum
of every transaction in the chain that mentions your address. **History is
tamper-evident** because each block embeds the previous block's hash: edit an
old payment and its block's hash, the next block's link, and the transaction's
signature all break at once.

## Run it locally

No build step, no dependencies:

```bash
git clone https://github.com/siringian-supremacy/Connection_coin.git
cd Connection_coin
npm start          # serves on http://localhost:8000 (python3)
npm test           # 13 tests, node:test, nothing to install
```

## Project layout

```
index.html            app shell (relative paths — GitHub Pages safe)
style.css             dark UI
manifest.json         PWA manifest (real 192/512 icons in icons/)
service-worker.js     offline app-shell cache
src/
  crypto.js           pure-JS SHA-256 + WebCrypto ECDSA wallets/sign/verify
  blockchain.js       Transaction · Block · Blockchain · mining · validation
  network.js          4-peers-each graph + gossip propagation model
  app.js              UI wiring, explorer, network visualisation
tests/                node:test suite (hashing, mining, tamper, double-spend…)
```

The core (`src/blockchain.js`, `src/crypto.js`, `src/network.js`) is plain ES
modules with zero dependencies and runs identically in the browser and Node —
read it, it's short on purpose. That's the point: a blockchain you can hold
in your head.

## History

Started April 2025 as a first experiment — the concept and the
4-connections model date from then, preserved in git history. The original
code never actually ran in a browser (`require()` in a web page, a broken
favicon tag, a service worker caching a missing file, a dead UI). v2.0
(December 2026) fixed all of it and rebuilt it properly; see
[CHANGELOG.md](./CHANGELOG.md) for the full list.

## Roadmap

- [ ] Difficulty adjustment (target block time, like Bitcoin's retarget)
- [ ] Merkle tree of transactions per block, with inclusion proofs
- [ ] Real peer sync over WebRTC data channels
- [ ] Halving schedule for the mining reward
- [ ] Guided lessons mode: step-by-step "now break it" challenges

## Contributing

Issues and PRs welcome — especially from other students learning this stuff.
Keep the zero-dependency rule and add a test for anything you change
(`npm test` must stay green).

## Licence

[MIT](./LICENSE) © Edward Siringi
