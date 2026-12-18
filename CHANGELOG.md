# Changelog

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
