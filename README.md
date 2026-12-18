# 🪙 Connection Coin — Proof-of-Connection

**Mining is forming proven human connections.**

[![CI](https://github.com/siringian-supremacy/Connection_coin/actions/workflows/ci.yml/badge.svg)](https://github.com/siringian-supremacy/Connection_coin/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
![Zero npm dependencies](https://img.shields.io/badge/npm_dependencies-0-brightgreen)

▶️ **Live demo:** https://siringian-supremacy.github.io/Connection_coin/

Bitcoin mints coins for computation. Connection Coin mints coins for
**connection** — the thing humans actually value. Connect to **4 established
people** and you mint **1 CC**. As demand for the coin rises, the price in
connections rises with it (4 → 6 → 10 …); as demand cools, it eases. Not all
connections are equal: connecting to a highly-connected person (a celebrity,
a well-networked founder) is worth more than connecting to a stranger — and
connecting to a fresh alt account or a bot is worth **nothing**.

## How it works

1. **Connection = mining.** A connection is an event *mutually signed* (ECDSA)
   by both wallets. Nobody can claim a connection the other side didn't
   confirm. Each pair of people can only ever connect once.
2. **Established people only.** You earn minting credit only when the other
   person is embedded in the network — at least 3 connections, to people who
   are themselves connected, with real network weight and a non-clique
   neighbourhood. A second Gmail, a million bot accounts, a bot clique or a
   bot star all weigh ~0 and mint 0.
3. **Weight = social capital.** Each person's weight is PageRank-style over
   the connection graph (average person = 1), discounted for clique-like
   neighbourhoods (Sybil clusters collapse), and multiplied by verification
   tier. Credit per connection is scaled by the counterparty's weight and
   capped at 4 — one celebrity connection can mint a whole coin, but cannot
   break supply.
4. **Difficulty adjusts with demand.** Baseline **4 credits = 1 coin**.
   Every 20 minted coins, actual mint rate is compared with the target
   (1 coin / minute network-wide): minting too fast raises
   connections-per-coin, too slow eases it. Bounded between 2 and 50,
   factor clamped per adjustment — timing games move it only slowly.
5. **Tiered optional KYC.** Tier 0 open ×1 · Tier 1 phone-verified ×1.5 ·
   Tier 2 ID-verified ×2.5. Only a signed flag is recorded, never documents.
   Nobody is locked out; proven humans simply weigh more.
6. **Founder allocation.** Genesis transparently seeds **1,000,000 CC** to the
   founder wallet `CC19c09fe83308d896ff1818d225510b531d0fefe2`. Every coin
   after genesis is minted by connections. See [WHITEPAPER.md](./WHITEPAPER.md).
7. **Founding Programme (v3.1).** First 100 direct connections to the founder
   earn a numbered Founding Connector badge + **5 CC bonus paid from the
   founder allocation** (next 900: badge + 1 CC; pool 1,400 CC, never minted).
   **No rigged founder weight** — the founder is root hub by graph position
   only, same formula and cap as everyone. Invite links (`?ref=`) earn the
   inviter 0.5 credit when the invitee becomes established — inviting bots
   pays nothing. Difficulty is lowest now and only rises.
8. **Post-quantum hybrid crypto (v3.1).** New events are signed with
   **ECDSA + ML-DSA-65 (FIPS 204)** — both must verify. Requests can be
   encrypted with **ML-KEM-768 (FIPS 203) + AES-256-GCM**; wallet export can
   be password-encrypted (AES-256-GCM + PBKDF2 600k). Primitives are vendored
   [@noble/post-quantum](https://github.com/paulmillr/noble-post-quantum)
   (MIT, `src/vendor/`) — no home-rolled lattice crypto, no npm dependencies.
9. **Serverless encrypted transport (v3.4).** There is **no Connection Coin
   server**. The canonical signed connection-request JSON
   (`a`, `b`, public keys, signatures, timestamp) remains the core
   mechanism, fully automated — users tap **Yes** and never see JSON
   outside Advanced. It travels **encrypted to the recipient**
   (ML-KEM-768 + AES-256-GCM) inside kind-30721
   [Nostr](https://nostr.com) relay envelopes, or inside encrypted
   reply/done links offline. Relays see ciphertext plus minimal routing
   tags only — no names, addresses, message type or graph; sender
   transport keys are ephemeral. Connect links carry the inviter's
   ML-KEM public key, so a brand-new person's first accept is encrypted:
   open link → create account (one tap) → connected automatically,
   referral + founding spot included. Blocks gossip peer-to-peer
   encrypted, never broadcast, and merge only after full replay
   validation. Consensus is eventual consistency by replay, not global
   consensus — see [WHITEPAPER.md](./WHITEPAPER.md).

Blocks are sealed with light proof-of-work purely as tamper-evidence.
**Sealing pays nothing** — there is no mining reward. Validation replays the
entire connection graph and recomputes every mint, so forged coins, replayed
signatures and tampered history all fail.

## Try it

Open the [live demo](https://siringian-supremacy.github.io/Connection_coin/),
create a wallet, **Seed demo community** (simulated people, clearly labelled),
then connect to four established demo people to mint your first coin — or
connect to the ⭐ demo celebrity and mint one immediately.

Run locally:

```bash
git clone https://github.com/siringian-supremacy/Connection_coin.git
cd Connection_coin
npm start          # http://localhost:8000 (any static server works)
npm test           # 57 tests, node:test, zero npm dependencies
```

## Architecture

```mermaid
flowchart LR
  A[Wallet<br/>ECDSA keypair] -->|mutual signatures| C[Connection event]
  C --> G[Connection graph]
  G --> W[Network weight<br/>PageRank × diversity × tier]
  W --> CR[Minting credit<br/>established only, capped]
  CR --> D{Difficulty<br/>connections per coin}
  D --> M[Mint 1 CC]
  M --> B[Block<br/>light PoW seal]
  T[Tier attestation<br/>KYC provider signs flag] --> W
```

| File | What it does |
|---|---|
| `src/blockchain.js` | Proof-of-Connection core: connection events, graph weight, established rule, difficulty adjustment, tier attestations, mint replay validation |
| `src/crypto.js` | Pure-JS SHA-256, WebCrypto ECDSA, hybrid ML-DSA signing, ML-KEM encryption, encrypted keystore |
| `src/relay.js` | Serverless encrypted transport: Nostr relay client, ML-KEM-encrypted envelopes, replay-validated block merge, spam guards |
| `src/flow.js` | Connect-link / newcomer flow: invite links carrying ML-KEM keys, automated accept, encrypted reply/done links |
| `src/qr.js` | QR codes for connect links (vendored encoder) |
| `src/vendor/` | Vendored @noble/post-quantum + @noble/hashes + @noble/curves + qrcode-generator (all MIT) — see `src/vendor/README.md` |
| `src/network.js` | Peer gossip model (each peer connects to ≤4 others) |
| `src/app.js` | Friendly mobile UI: one-tap account, share link/QR to connect, practice people, founding spots |
| `tests/blockchain.test.js` | 41 tests incl. red-team regression suite |
| `tests/relay.test.js` | 12 encrypted-transport tests (mock WebSocket, no live network) |
| `tests/flow.test.js` | 4 newcomer-flow / offline-fallback / privacy-audit tests |
| `WHITEPAPER.md` | Concept, formulas, Sybil analysis, attacks & defences, honest limits |

## Security

We red-teamed it: Sybil cliques, bot stars, alt wallets, signature replay,
forged counterparty signatures, duplicate pairs (swapped/case tricks),
self-connection, tier-attestation forgery, difficulty timing games,
overflow amounts, forged mints, tampered genesis/chain import, double-mint
across blocks. Every attack has a defence and a regression test; residual
risks are documented honestly in
[WHITEPAPER.md](./WHITEPAPER.md#security-red-team-attacks-and-defences).

## History

- **April 2025** — v1: first experiment, "each user connects to 4 others".
- **Dec 2026** — v2: revived as a working educational blockchain (wallets,
  signed transactions, PoW mining, tests, CI, PWA).
- **Dec 2026** — v3: **Proof-of-Connection**. The original idea, implemented
  faithfully: connections are the mining action, 4 is the baseline, demand
  adjusts it, weight prices social capital, KYC is tiered and optional.
- **Dec 2026** — v3.1: **Founding Programme** (badges + bonuses from the
  founder allocation, referral credit, explicitly no rigged founder weight)
  and **post-quantum hybrid crypto** (ML-DSA-65 + ML-KEM-768, encrypted
  keystore).
- **Dec 2026** — v3.2: **friendly mobile UI** for non-technical users —
  one-tap account, share-a-link connecting, plain words, practice people.
- **Dec 2026** — v3.3: **serverless launch transport** — public Nostr relays
  carry signed requests/blocks (no Connection Coin server), QR codes,
  one-tap-each-side connecting, offline queue + sync on open.
- **Dec 2026** — v3.4: **encrypted payloads + newcomer flow** — relay
  envelopes and reply/done links are ML-KEM-encrypted (relays see
  ciphertext only), JSON core retained but automated, seamless
  link → create account → connected path.

## ⚠️ Disclaimer

Educational project. Connection Coin is **not real money** and has no
monetary value. Transport is serverless and encrypted (public Nostr relays
carry ciphertext only + encrypted link/QR fallback) with eventual
consistency by replay validation — there is no global consensus and no
push notification when the app is closed. Do not use these wallets for
anything of value. MIT licensed — contributions welcome.
