# Connection Coin — Whitepaper

**Proof-of-Connection: mining is forming proven human connections.**

*Edward Siringi · v3.1, December 2026 · Educational project, not real money.*

## 1. The idea

Every cryptocurrency mints new coins as a reward for some scarce, provable
action. Bitcoin chose computation. But computation is not what humans
actually find scarce or valuable — **connection** is. Who you know, who will
confirm they know you, and how embedded you are in a real human network is
genuine social capital, and it cannot be manufactured by buying more
hardware.

Connection Coin therefore makes the mining action a **proven human
connection**:

- **Baseline:** connect to **4 established people → mint 1 CC**.
- **Flexible difficulty:** 4 is only the baseline. As demand for the coin
  rises (minting runs hot), the connections required per coin rise — 6, 10,
  more. As demand cools, it eases back. This is Bitcoin's difficulty
  adjustment, translated from hashes to humans.
- **Not all connections are equal.** Being connected to a celebrity, a
  millionaire or any highly-networked person is worth more than connecting
  to a stranger — so minting credit is scaled by the counterparty's network
  weight. Value is *measured by the graph*, never self-declared: nobody can
  simply claim to be important.

## 2. What counts as a connection

A connection is an on-chain event containing both addresses, both public
keys, a timestamp, and **both ECDSA signatures** over a domain-separated
payload binding all of those fields.

- **Mutual confirmation.** Neither side can claim a connection alone. The
  scarce resource is confirmation from a real, weighted human.
- **Unique pair, ever.** Each pair of addresses can connect at most once in
  the history of the chain. Addresses are canonical (`CC` + 40 lowercase hex
  chars, derived from the public key) and pairs are order-normalised, so
  swapped-order or case/encoding duplicates are the same pair.
- **No self-connection.** An address cannot connect to itself. Connecting to
  your own second wallet is allowed as an event but mints nothing (§4).

## 3. Network weight: pricing social capital

Each person's weight is computed from the connection graph:

```
weight = PageRank(graph) × N            (average person = 1)
       × (1 − 0.9 × clustering²)        (diversity discount)
       × tier multiplier                (1 / 1.5 / 2.5, §6)
```

- **PageRank** (damping 0.85) makes weight flow from well-connected people:
  a celebrity with thousands of genuine inbound connections naturally weighs
  many times an average person. Their confirmation is scarce, so it is
  valuable — exactly as in real life.
- **Diversity discount.** The local clustering coefficient measures how
  clique-like a neighbourhood is. A bot farm that interconnects its own
  accounts forms a near-perfect clique (clustering ≈ 1), so its weight
  collapses to ~0.1 and it never becomes "established". Real social graphs
  are messy and spread out; fake ones are dense islands.
- **Component trust.** Credit is further scaled by trust in the whole
  connected component: full (×1) if it contains the founder or an
  ID-verified person, ×0.85 with a phone-verified person, ×0.4 for a purely
  anonymous island (a possible Sybil ring earns slowly, §7).

**Established** — the gate for earning anything — requires: ≥3 connections,
≥3 of those neighbours themselves having degree ≥3 (this kills bot stars:
a centre account surrounded by leaf accounts is not established), clustering
≤ 0.85, and weight ≥ 0.45. The founder is established by definition.

**Minting credit** for connecting *to* a counterparty:

```
credit = 0                                            if not established
credit = min(weight / 0.85, 4) × componentTrust       otherwise
```

An average established, verified person yields ≈1 credit; a celebrity caps
at 4. Credits accumulate; every time accumulated credit reaches the current
difficulty (connections-per-coin), whole coins mint and the remainder
carries. Credits are computed from the graph **before** the new connection,
so a connection cannot bootstrap its own counterparty into established.

## 4. Difficulty adjustment (demand)

```
baseline D₀ = 4 credits per coin, bounded D ∈ [2, 50]
every 20 minted coins:
    actual   = timespan of those 20 mints
    expected = 19 × target interval (1 minute)
    D ← clamp(D × clamp(expected / actual, 0.5, 2), 2, 50)
```

Minting faster than target (high demand) raises D; slower eases it. The
per-adjustment factor is clamped to [0.5, 2], timestamps must be monotonic
and cannot be future-dated beyond a 2-hour skew, so timing games can only
move difficulty slowly — and deliberately waiting *is* lower demand, which
the adjustment is designed to reward with easing.

## 5. Founder allocation

Genesis (18 Dec 2026) transparently seeds **1,000,000 CC** to the founder
wallet:

```
CC19c09fe83308d896ff1818d225510b531d0fefe2
```

This is the only pre-mine. It is pinned in validation: a chain whose genesis
allocates anything else, to anyone else, is invalid. Every coin after
genesis is minted by connections. The allocation exists to bootstrap
liquidity, incentives and development; it is disclosed here and in the
genesis block itself rather than hidden.

## 6. Founding Programme and referrals (v3.1)

Early people should be rewarded for taking the risk of joining first — but
**without rigging the rules**. We explicitly considered and rejected making
the founder wallet permanently the strongest by decree: a coin whose fairness
rules exempt its founder is not fair, and hidden privilege is what kills
projects when discovered. Instead:

- **The founder is the network root hub.** Their weight is natural graph
  position (everyone initially connects through them) plus the transparent
  genesis allocation. The same weight formula and the same 4-credit cap apply
  to the founder as to any celebrity. A regression test asserts this.
- **Founding Connector badges.** The first **100** people to connect directly
  to the founder receive a permanent, numbered on-chain badge (#1–100) and a
  **5 CC bonus**. The next 900 (to #1000) receive a tier-2 badge and **1 CC**.
  Order is chain order, recomputed during replay validation.
- **Bonuses are paid, not minted.** They are protocol-enforced transfers
  *from* the founder allocation (total pool 100×5 + 900×1 = **1,400 CC**).
  Supply does not inflate; the founder is spending their own allocation to
  grow the network, in the open. A forged, duplicated, inflated, or
  out-of-order bonus fails validation exactly like a forged mint — nobody,
  including the founder, can pay a bonus the rules don't allow, and the
  101st person cannot be paid the tier-1 amount.
- **Difficulty is the early-adopter advantage.** 4 connections mint a coin
  now; demand only raises that. Joining early is literally cheaper, and
  early nodes accumulate weight that latecomers must connect *to*.
- **Referral credit.** An invitee may sign a one-time declaration of who
  invited them (via `?ref=<address>` invite links), before becoming
  established. The inviter earns **0.5 minting credit** only when the invitee
  actually becomes established — never on signup. Inviting bots or alts pays
  nothing, self-referral and duplicate/late declarations are rejected, and
  payout is recomputed during replay.

## 7. Post-quantum hybrid cryptography (v3.1)

A connection graph is a long-lived asset: signatures made today should still
be trustworthy if a cryptographically relevant quantum computer arrives.
Classical ECDSA would fall to Shor's algorithm, so v3.1 is **hybrid**:

- **Signatures: ECDSA P-256 AND ML-DSA-65 (FIPS 204).** New (v2) connection
  events, transfers and referral declarations carry both signatures over the
  same payload, with both ML-DSA public keys bound into the signed payload.
  **Both must verify** — security holds if either scheme holds. Tampering
  with either half fails (regression-tested).
- **Encryption: ML-KEM-768 (FIPS 203) + AES-256-GCM.** Connection requests /
  private payloads can be encrypted to a recipient's ML-KEM public key;
  only their secret key can decapsulate the shared secret that keys the
  AES-GCM cipher. Wrong key or tampered ciphertext fails authentication.
- **Keystore: AES-256-GCM + PBKDF2-HMAC-SHA256 (600,000 iterations).**
  Wallet export can be password-encrypted; wrong password fails cleanly.
  Argon2id would be preferable for password derivation but requires a heavy
  pure-JS implementation; PBKDF2 at OWASP-recommended iteration counts is
  the documented trade-off for a zero-build browser app.
- **Hashing: SHA-256 retained.** A 256-bit hash retains ~128-bit security
  against Grover's algorithm; chain hashing and address derivation are
  unchanged, so addresses and the founder allocation are untouched.
- **No home-rolled lattice crypto.** Primitives are vendored
  [@noble/post-quantum](https://github.com/paulmillr/noble-post-quantum)
  0.8.0 + @noble/hashes 2.5.0 (MIT, see `src/vendor/README.md`), auditable
  and ACVP/wycheproof-tested. Honest caveat: self-audited, no dedicated
  independent audit yet, not a FIPS-validated module.
- **Backward compatibility.** v1 (ECDSA-only) events from v3 chains remain
  valid; new wallets produce v2 hybrid events. A production network should
  announce a sunset height after which v1 is rejected.

## 8. Tiered optional KYC

Identity proof is the strongest Sybil defence, but hard KYC would exclude
exactly the people a connection coin should empower (many people lack
passports; ID records contain errors; storing documents creates breach and
data-protection liability). So verification is **tiered and optional**:

| Tier | Proof | Weight multiplier |
|---|---|---|
| 0 | none — open to anyone | ×1 |
| 1 | phone number (OTP; e.g. M-Pesa-registered numbers are identity-linked) | ×1.5 |
| 2 | government ID via a KYC provider | ×2.5 |

Only a **signed flag** is recorded on-chain (`address, tier, attestor,
timestamp`), signed by a trusted attestor (in production, the KYC provider;
the provider holds any documents, never the chain). Self-attestation is
invalid, tiers only upgrade, and attestations cannot be replayed. In this
educational build the demo attestor is a local wallet, clearly labelled.

The principle: **the more provably real the human, the more their connection
is worth** — without locking anyone out.

## 9. Security: red-team attacks and defences

We attacked the system ourselves. Each attack below has a defence in code
and a regression test in `tests/blockchain.test.js`.

| Attack | Defence | Result |
|---|---|---|
| **Millions of bot accounts connecting to me** | New accounts are unestablished (weight ~0); credit only from established counterparties | Mints 0 |
| **Bot clique** (bots interconnect to look established) | Diversity discount: clustering ≈1 collapses weight to ~0.1, below established threshold | Mints 0 |
| **Bot star** (centre + leaf accounts to fake a celebrity) | Established requires ≥3 neighbours with degree ≥3; leaves don't count | Centre not established, mints 0 |
| **Anonymous Sybil ring** (bots in a ring+chords, mimicking a community) | Component trust ×0.4 with no verified member; credit heavily discounted | Earns slowly; residual risk below |
| **Alt wallet** (two Gmails, mutual confirmation with myself) | Alt is unestablished; mutual signature proves consent, not value | Mints 0 |
| **Forged counterparty signature** (claim a celebrity connected to me) | Both ECDSA signatures verified against keys bound to addresses | Rejected |
| **One-sided connection** (only I sign) | Both signatures required | Rejected |
| **Signature replay** (reuse captured signatures for another pair/moment) | Signed payload binds both addresses, both keys, timestamp, protocol domain | Rejected |
| **Duplicate pair** (swapped order, case tricks, pending pool, second block) | Canonical addresses + order-normalised pair key; uniqueness checked against confirmed + pending; replay validation | Rejected |
| **Self-connection** | `a ≠ b` enforced | Rejected |
| **Tier attestation forgery / self-attestation** | Only trusted attestors' signatures count; attestor ≠ subject; upgrades only; replay rejected | Rejected |
| **Difficulty timing games** (future/back-dated events) | Monotonic timestamps, 2-hour future skew limit, clamped adjustment factor, bounded difficulty | Can only move slowly |
| **Negative / overflow / dust amounts** | Finite, >0, ≤1e9, max 6 decimal places; mints are whole coins, credit capped per connection | Rejected |
| **Forged mint transaction** (insert coins into a block, re-seal PoW) | Validation replays the graph and recomputes exact expected mints per block | Caught |
| **Tampered genesis** (bigger founder allocation) | Genesis allocation pinned to founder address + exact amount | Caught |
| **Tampered chain import / fork** | Full replay validation; founder pinning; optional genesis-hash pinning | Rejected / detected |
| **Double-mint same connection in two blocks** | Pair uniqueness in pending pool and in replay | Rejected |
| **Double-spend / overspend** | Available-balance guard incl. pending pool; replay balance check | Rejected |
| **Weight via wealth** (buy coins to look important) | Weight comes only from graph + tier, never balance | No effect |
| **Forged / double founding bonus** (pay myself 5 CC, or pay #101 the tier-1 amount) | Bonuses recomputed exactly in replay: person, amount, founding connection, from founder, once ever; manual submission refused | Caught |
| **Referral farming** (invite bots/alts, self-refer, claim established people) | Credit only when invitee becomes established; self/duplicate/late declarations rejected; bots never establish | Pays 0 |
| **Quantum forgery of signatures** (future Shor attack on ECDSA) | Hybrid ECDSA + ML-DSA-65, both must verify; ML-DSA keys bound into signed payload | Holds if either scheme holds |
| **Stripping the PQ signature** (downgrade a v2 event to ECDSA-only) | v2 shape requires ML-DSA keys + signatures from both parties | Rejected |

### Residual risks (honest limits)

- **A patient Sybil ring** that mimics a real community's shape and slowly
  earns connections from real people can earn at the discounted anonymous
  rate. No purely digital system fully proves humanity without identity
  checks (Worldcoin scans eyeballs for this reason). Our defence is
  economic: make faking a valuable human more expensive than being one,
  and let verified tiers out-weigh anonymous clusters.
- **One person, two genuine social lives.** If real people connect to both
  of someone's identities, both can earn. Tier 2 KYC caps this (one verified
  identity, one multiplier); Tier 0 cannot.
- **Privacy.** The connection graph is public. A production version should
  support private connections that mint without revealing the counterparty
  (e.g. zero-knowledge proofs of established status).
- **No live consensus yet.** This build is a single-device simulation with
  export/import. A production network needs peer-to-peer propagation,
  fork-choice rules and genesis-hash pinning by clients; without pinning, an
  attacker can always fabricate an alternative chain that validates on its
  own terms.
- **Attestor trust.** Tier flags are only as honest as the attestor. A
  production deployment needs a reputable KYC provider and attestor-key
  governance.

## 10. Roadmap

1. Peer-to-peer sync (the gossip model in `src/network.js` is the seed).
2. Private connections (ZK proofs), connection requests over QR/NFC for
   in-person proving — the strongest "real human" signal of all.
3. Real KYC provider integration for Tier 1/2 attestations.
4. Anti-Sybil refinements: account ageing, interaction-over-time maturity,
   vouching stakes that are slashed if a vouched cluster is flagged.
5. Mobile wallet; M-Pesa on/off-ramp exploration for Kenyan users.

## 11. Disclaimer

Educational project. Connection Coin is not real money, has no monetary
value, and nothing here is financial advice. The founder allocation and all
rules above are implemented in open-source code (MIT) and can be audited in
`src/blockchain.js` and `tests/blockchain.test.js`.
