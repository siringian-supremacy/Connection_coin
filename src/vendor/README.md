# Vendored libraries

Connection Coin has **no npm dependencies and no build step**, so the
cryptographic and QR primitives are vendored here as plain ES modules
(works in browser + Node, offline PWA friendly).

| Directory | Upstream | Version | Licence | What we use |
|---|---|---|---|---|
| `noble-post-quantum/` | [@noble/post-quantum](https://github.com/paulmillr/noble-post-quantum) by Paul Miller | 0.8.0 | MIT (see `LICENSE`) | ML-KEM-768 (`ml-kem.js`, FIPS 203), ML-DSA-65 (`ml-dsa.js`, FIPS 204), `utils.js` |
| `noble-hashes/` | [@noble/hashes](https://github.com/paulmillr/noble-hashes) by Paul Miller | 2.5.0 | MIT (see `LICENSE`) | SHA3/SHAKE (`sha3.js`) for ML-KEM/ML-DSA; SHA-256 (`sha2.js`) + HMAC (`hmac.js`) for Nostr event ids / secp256k1; helpers |
| `noble-curves/` | [@noble/curves](https://github.com/paulmillr/noble-curves) by Paul Miller | 2.5.0 | MIT (see `LICENSE`) | secp256k1 BIP-340 Schnorr (`secp256k1.js`) for Nostr relay transport signing (v3.3) |
| `qrcode-generator/` | [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) by Kazuhiko Arase | 2.0.4 | MIT (see `LICENSE`) | QR encoding (`qrcode.js` + UTF-8 support) for connect-link QR codes (v3.3) |

Only the files needed are vendored (no Falcon/SLH-DSA; for noble-curves,
only the secp256k1 import closure: `secp256k1.js`, `utils.js`, and
`abstract/{curve,der,fft,frost,hash-to-curve,modular,weierstrass}.js`).
The single modification from upstream is rewriting bare import specifiers
(`@noble/hashes/…`) to relative paths (`../noble-hashes/…`,
`../../noble-hashes/…` from `abstract/`) so the modules load without a
bundler/import map. No cryptographic code was changed. One file rename
(v3.4.1): upstream `noble-hashes/_md.js` and `_u64.js` are vendored as
`md.js` and `u64.js`, because GitHub Pages' Jekyll pipeline silently
drops underscore-prefixed files — that 404 broke the whole app module
graph in v3.3/v3.4 (blank page). A root `.nojekyll` is also shipped. The QR `LICENSE`
file reproduces the MIT text from the package metadata (the upstream
package declares MIT and carries the copyright header in each file, but
ships no standalone licence file).

Why noble: auditable, minimal, zero-dependency TypeScript/JS, ACVP/wycheproof
test vectors, PGP-signed releases. Honest caveat: the libraries are
self-audited and have not had a dedicated independent security audit, and
they are not FIPS-validated modules. That is acceptable for this educational
project and is stated in WHITEPAPER.md; a production deployment should
re-evaluate.

We deliberately did **not** hand-roll ML-KEM/ML-DSA, secp256k1/Schnorr, or
QR encoding. Home-grown cryptography is how projects get broken.
