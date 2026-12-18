# Vendored post-quantum cryptography

Connection Coin has **no npm dependencies and no build step**, so the
post-quantum primitives are vendored here as plain ES modules (works in
browser + Node, offline PWA friendly).

| Directory | Upstream | Version | Licence | What we use |
|---|---|---|---|---|
| `noble-post-quantum/` | [@noble/post-quantum](https://github.com/paulmillr/noble-post-quantum) by Paul Miller | 0.8.0 | MIT (see `LICENSE`) | ML-KEM-768 (`ml-kem.js`, FIPS 203), ML-DSA-65 (`ml-dsa.js`, FIPS 204), `utils.js` |
| `noble-hashes/` | [@noble/hashes](https://github.com/paulmillr/noble-hashes) by Paul Miller | 2.5.0 | MIT (see `LICENSE`) | SHA3/SHAKE (`sha3.js`) + helpers required by noble-post-quantum |

Only the files needed for ML-KEM + ML-DSA are vendored (no Falcon/SLH-DSA).
The single modification from upstream is rewriting the bare import specifiers
`@noble/hashes/…` to relative paths (`../noble-hashes/…`) so the modules load
without a bundler/import map. No cryptographic code was changed.

Why noble: auditable, minimal, zero-dependency TypeScript/JS, ACVP/wycheproof
test vectors, PGP-signed releases. Honest caveat: the library is self-audited
and has not had a dedicated independent security audit, and it is not a
FIPS-validated module. That is acceptable for this educational project and is
stated in WHITEPAPER.md; a production deployment should re-evaluate.

We deliberately did **not** hand-roll ML-KEM/ML-DSA. Home-grown lattice
cryptography is how projects get broken.
