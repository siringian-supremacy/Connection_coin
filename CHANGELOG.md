# Changelog

## v3.4.1 — December 2026 (blank-page hotfix)

The live demo rendered only the header/footer in v3.3/v3.4: no wizard,
no connect prompt. Root cause: GitHub Pages runs Jekyll, which silently
excludes underscore-prefixed files, so
`src/vendor/noble-hashes/_md.js` (and `_u64.js`) returned 404.
`sha2.js` imports `_md.js`, so the whole `app.js` module graph failed
to load and nothing rendered. Local tests and CI never saw it — Node
serves underscore files fine.

### Fixed
- Renamed vendored `_md.js` → `md.js` and `_u64.js` → `u64.js`
  (imports updated in `sha2.js` / `md.js`); no crypto code changed.
- Added root `.nojekyll` so Pages serves the repo as-is.
- Service worker: cache bumped (`connection-coin-v3-4-1-fix`) and
  install now caches assets one by one (`Promise.allSettled`) — the
  old atomic `cache.addAll()` failed entirely on the 404s, leaving a
  stale worker in charge.
- Visible failure fallback: if the app has not started within
  3 seconds, the page now shows a plain "Something didn't load" card
  with a Try again button (clears caches + unregisters the service
  worker, then reloads) instead of a silent blank page. `app.js`
  sets `window.__ccReady` and hides the card if it arrives late.

## v3.4.0 — December 2026 (encrypted payloads + newcomer flow)

Option C, as chosen by Edward: encrypted relay payloads + link/QR
fallback. The original signed connection-request JSON remains the core
mechanism, fully automated — users never see JSON outside Advanced.
Protocol rules unchanged; no rigged founder weight.

### Changed
- **Encrypted relay envelopes** (`src/relay.js`): inner
  `{type, payload}` (canonical connection/block JSON, names, addresses,
  referral) encrypted to the recipient's **ML-KEM-768** public key with
  **AES-256-GCM**. Relays see `{v, app, enc}` + tags `t`/`d=<random>`/`p`
  only — no names, addresses, message type or graph (v3.3 `d` tags leaked
  pair addresses/block hashes; fixed). Sender transport keys are now
  ephemeral per envelope; subscriptions are `#p`-only; plaintext v1
  envelopes are rejected. Residual metadata (recipient transport key,
  timing, size) documented in WHITEPAPER §9.
- **Chain sync is peer-to-peer gossip**: sealed blocks are encrypted
  separately to each known real peer (capped), never broadcast. Practice
  blocks still never published; merge/fork/orphan handling unchanged.
- **Newcomer flow as main path** (`src/flow.js`, new): connect link/QR
  carries the inviter's ML-KEM public key, so a person with no wallet
  opens it → "Edward wants to connect with you" → one-tap account
  (optional name/password) → referral declared/sealed, connection
  half-signed, encrypted accept sent via relays or encrypted reply link,
  founding spot claimed on completion, progress/celebration in plain
  words. Returning user: Accept only. Already-connected pair: friendly
  "You're already connected" state. Referral declarations now ride
  inside the encrypted accept so the inviter's chain records them.
- **Offline two-share fallback**: encrypted reply link → inviter finishes
  → encrypted done link back, plain-language guidance each step. Legacy
  plaintext reply links from old (pre-ML-KEM) connect links still parse.
- Advanced direct relay requests now require the peer ML-KEM public key
  (new field); JSON file export/import unchanged.
- 4 new tests (57 total, `tests/flow.test.js`): newcomer end-to-end
  (link → create → encrypted accept → countersign → founding #1 + bonus +
  referral, both chains validate), offline encrypted reply/done links,
  privacy audit (published envelopes + reply/done links contain no
  plaintext address/name/key/JSON fields; minimal tags; connect link
  carries no secret material), tampered/old link handling. Relay tests
  updated for the encrypted API incl. wrong-recipient decrypt failure.
- Service-worker cache v3.4 incl. `src/flow.js`. Known limit: ML-KEM key
  makes connect links ~1.9k chars and QR codes dense — links are the
  reliable path.

## v3.3.0 — December 2026 (serverless launch transport)

No Connection Coin server: signed events travel through free public Nostr
relays, with links/QR as fallback. Protocol rules unchanged; no rigged
founder weight.

### Added
- **Nostr relay transport** (`src/relay.js`): kind-30721 envelopes
  (`connect-request` / `connect-accept` / `connect-done` / `block`) over
  several well-known free relays (damus, nos.lol, primal, nostr.net,
  nostr.band — configurable in Advanced). BIP-340 Schnorr transport identity
  per wallet via vendored **@noble/curves 2.5.0** (MIT; `@noble/hashes`
  sha2/hmac added) — relays verify the envelope, protocol signatures inside
  remain the source of truth.
- **One-tap connecting**: connect link/QR carries a one-time invite code;
  accepter taps Yes, inviter's phone auto-completes. Acceptances without a
  live invite code and direct requests become one-tap prompts (founding
  spots cannot be drained by fake accepts). Spam guards: de-duplication
  across relays, rate limit, prompt cap/expiry.
- **Chain sync**: sealed blocks published to relays (practice blocks never
  published); on open, missing blocks merge only after full replay
  validation — forged blocks rejected, duplicates ignored, forks keep the
  local branch and re-queue the owner's signed items, orphans buffered.
  Eventual consistency by replay, documented honestly (no global consensus,
  no push when closed, censorship mitigated not eliminated).
- **QR codes** (`src/qr.js`, vendored qrcode-generator 2.0.4 MIT): show-my-QR
  for the connect link; camera scanning via built-in `BarcodeDetector`
  where available.
- **Offline-first**: publishing queues and flushes on reconnect; plain-words
  relay status ("Connected ✓" / "Offline — will sync later").
- 12 new tests (53 total, `tests/relay.test.js`, mock WebSocket — no live
  network): envelope sign/verify/tamper, half-signed connection checks,
  spam guard, queue/flush/dedupe/rate-limit, block merge
  merged/duplicate/fork/orphan/invalid, QR smoke.
- Service-worker cache v3.3 incl. relay/QR/vendor modules.

## v3.2.0 — December 2026 (friendly mobile UI)

### Changed
- UI redesigned for non-technical phone users: one-tap account creation
  (wallet silent, optional password in plain words), share-a-link connecting
  with automatic signing, "You need 4 connections to earn 1 coin" progress,
  founding badge/spots in plain words, practice people clearly labelled,
  send-by-picking-a-person, all jargon under How-it-works/Advanced.
  Protocol/crypto unchanged; 41/41 tests passed.

## v3.1.0 — December 2026 (Founding Programme + post-quantum hybrid crypto)

### Added
- **Founding Programme**: first 100 direct connections to the founder earn a
  permanent numbered Founding Connector badge (#1–100) + 5 CC bonus; next 900
  earn tier-2 badge + 1 CC. Bonuses are protocol-enforced transfers **from**
  the founder allocation (pool 1,400 CC), never minted, recomputed exactly in
  replay validation — forged/double/out-of-order bonuses fail. **No rigged
  founder weight**: founder is root hub by graph position only, same weight
  formula and credit cap as everyone (regression-tested).
- **Referral credit**: invite links (`?ref=<address>`); invitee signs a
  one-time declaration before becoming established; inviter earns 0.5 credit
  only when the invitee actually establishes. Self/duplicate/late referrals
  rejected; inviting bots pays nothing.
- **Post-quantum hybrid signatures**: new (v2) connections, transfers and
  referrals are signed ECDSA P-256 **and** ML-DSA-65 (FIPS 204); both must
  verify. v1 ECDSA-only events from v3 chains remain valid.
- **ML-KEM-768 encryption** (FIPS 203) + AES-256-GCM for connection
  requests/private payloads, with UI encrypt/decrypt demo.
- **Encrypted keystore**: AES-256-GCM + PBKDF2-HMAC-SHA256 (600k iterations)
  wallet export/import; wrong password fails cleanly.
- **Vendored crypto**: @noble/post-quantum 0.8.0 + @noble/hashes 2.5.0 (MIT)
  in `src/vendor/` with attribution — no home-rolled lattice crypto, still
  zero npm dependencies and no build step.
- **UI**: founding spots counter + launch banner, badge display, invite-link
  copy/declare, ML-KEM public key + encrypted request tools, keystore
  export/import. Service-worker cache v3.1 incl. vendor modules.
- 11 new tests (41 total): hybrid tamper either-half, ML-KEM round-trip,
  keystore wrong-password, founding badge/bonus/101st/forged-double,
  founder-weight-not-rigged, referral payout timing and abuse cases.

## v3.0.0 — December 2026 (Proof-of-Connection)

The original idea, implemented faithfully: **mining is forming proven human
connections.** The v2 proof-of-work mining reward is gone; sealing a block
pays nothing. New coins are minted only by connections (plus the transparent
genesis founder allocation).

### Added
- **Connection events**: mutually ECDSA-signed, unique pair ever, canonical
  addresses (swapped/case duplicate tricks rejected), replay-proof payloads.
- **Established rule**: credit only from embedded people (≥3 connections to
  connected neighbours, real weight, non-clique neighbourhood). Alt wallets,
  bot cliques and bot stars mint 0.
- **Network weight**: PageRank × diversity discount (clustering²) × tier
  multiplier; component-trust scaling for anonymous islands. Celebrity
  connections mint more, capped at 4 credit.
- **Difficulty adjustment**: baseline 4 credits = 1 CC; every 20 mints the
  connections-per-coin adjusts toward the target mint rate, bounded [2, 50].
- **Tiered optional KYC**: Tier 0 ×1, Tier 1 phone ×1.5, Tier 2 ID ×2.5 —
  signed attestation flags only, trusted attestors only, no documents stored.
- **Founder wallet + genesis allocation**: 1,000,000 CC seeded transparently
  to `CC19c09fe83308d896ff1818d225510b531d0fefe2`, pinned in validation.
- **UI**: connection-graph centrepiece (node size = weight), demo community
  with a high-weight demo celebrity (labelled simulated), real connect-request
  flow (sign → send JSON → countersign), tier badges, difficulty indicator,
  mint history, credit progress.
- **WHITEPAPER.md**: concept, formulas, founder transparency, Sybil analysis,
  red-team attacks/defences table and honest residual risks.
- **Red-team regression tests**: Sybil clique/star/ring, alt wallet, forged
  and replayed signatures, duplicate pairs, self-connection, attestation
  forgery/replay, timing games, overflow amounts, forged mints, tampered
  genesis/chain import, double-mint across blocks. 30 tests total.

### Changed
- Validation now replays the full connection graph and recomputes every mint
  exactly; forged mints fail even if the block is re-sealed.
- README rewritten around Proof-of-Connection.

## v2.0.0 — December 2026 (the revival)

Connection Coin started in April 2025 as a first blockchain experiment. It never
actually ran in a browser. v2 fixes every known bug and turns it into a working,
tested, educational app — same idea, same name, now real.

### Fixed
- `blockchain.js` called Node's `require('crypto-js/sha256')` in the browser
  (crash) and referenced `SHA256` before its definition. Replaced with a
  zero-dependency pure-JS SHA-256 + WebCrypto ECDSA.
- Unclosed quote in the favicon `<link>` broke HTML parsing.
- Absolute paths (`/style.css`, `/manifest.json`, …) broke GitHub Pages
  project subpaths — everything is relative (`./…`) now.
- Service worker cached a non-existent icon, so `cache.addAll` rejected and
  the SW never installed. Manifest also referenced the missing 512px icon and
  claimed wrong icon sizes. Real 192/512 icons now ship in `icons/`.
- Dead UI: Connect Wallet, Send form and balances had no JavaScript behind
  them. Fully wired now.
- No validation at all: negative amounts, self-sends, overspending and forged
  transactions were all accepted. All rejected with readable errors now.

### Added
- Real wallets (ECDSA P-256 keypairs), signed transactions, address derivation.
- Proof-of-work mining with adjustable difficulty + 50 CC mining reward.
- Pending transaction pool with double-spend protection.
- Balance / total-supply accounting computed from the chain.
- Full chain validation with human-readable failure reasons, plus a
  one-click **tamper demo** that rewrites history and shows validation catch it.
- Peer-network model + visualisation: every peer connects to at most 4 others,
  blocks gossip hop-by-hop.
- Chain explorer, localStorage persistence, export/import chain & wallet JSON.
- Installable offline PWA (fixed manifest + service worker).
- 13-test suite (`node:test`, zero dependencies) and GitHub Actions CI.
- README, MIT licence, `.gitignore`, issue templates.

## v1 — April 2025
Original experiment: `Block`/`Transaction`/`Blockchain` classes, the
"each user connects to 4 others" concept, PWA shell. Preserved in git history.
