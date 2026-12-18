# BlindBid — Confidential Sealed-Bid Launchpad & OTC Allocation Desk (Zama FHE on BSC Testnet)

> **Target Track:** BNB Chain Privacy Hackathon — **Zama Track (`$10,000 cUSDT`, 5 winners)**  
> **Deadline:** January 15, 2027 (23:59 UTC) · **Judges Announcement:** ~Jan 22, 2027  
> **Entry #2** alongside our submitted Entry #1 (`CloakAgent v2.0`, Nym Track `$10K`).

---

## 1. Why Confidentiality Is Essential (Core Zama Track Criterion)

On public BNB Smart Chain launchpads and OTC token sales, **every bid is plaintext in the mempool and on-chain storage**:
- Whales and MEV bots front-run retail bids by watching bid sizes and price caps in real time.
- Sellers and competing funds extract exact reservation prices, destroying fair price discovery.
- Copy-trading bots mimic top wallets before the round closes.

**BlindBid** solves this natively on **BSC Testnet (Chain ID `97`)** using **Zama Protocol (`@fhevm/solidity` v0.13.4)**:
- Every bid amount (`euint64`) and max clearing price (`euint64`) is **encrypted client-side** before hitting BSC Testnet.
- Smart contract state updates, eligibility checks, and winning allocation comparisons execute **homomorphically over encrypted ciphertexts** (`FHE.add`, `FHE.ge`, `FHE.select`) — nobody (not even the auction creator or RPC node) can read losing bids!
- Only after the round closes does the Zama KMS decrypt the **clearing outcome / winning allocation proof**, leaving losing bids permanently private.

---

## 2. Architecture & Deliverables (Winning Standard from `GEMINI.md`)

1. **Smart Contract (`contracts/BlindBidAuction.sol`):**
   - Uses `@fhevm/solidity` (`ZamaConfig` / BSC Testnet Chain ID `97`).
   - Core functions: `createRound(...)`, `submitEncryptedBid(externalEuint64 encAmount, externalEuint64 encMaxPrice, bytes inputProof)`, `closeRound()`, `requestSettlementReveal()`, `getEncryptedBidHandle(uint256 roundId, address bidder)`.
   - Strict ACL hygiene (`FHE.allowThis`, `FHE.allow(handle, msg.sender)`) so only the bidder can re-encrypt/view their own bid.
   - Deployed & verified on **BSC Testnet (`97`)** with real testnet tx hashes.
2. **Frontend & Public `/proof` App (`web/`):**
   - **Stripe-Ciro Light** default + **Linear Dark** toggle (`Plus Jakarta Sans` + `Inter`, `tabular-nums`, zero bloat).
   - **1-Click `#DEMO` Mode:** Instant interactive sealed-bid simulation (3 bidders: Whale, Builder, Retail) showing ciphertext handles (`0x...`), encrypted mempool view vs plaintext leak comparison, and final clearing allocation.
   - **Dedicated Public `/proof` Page:** Live BSC Testnet contract address, real deployment + encrypted bid tx hashes, BscScan Testnet links, ACL invariant checklist, and honest real-vs-demo disclosure.
   - Hosted publicly on **Render** (with `umi-oracle` keep-alive) or **GitHub Pages** (`0` login walls).
3. **Tests & Pre-Submission Cold-Eyes Audit:**
   - Full Hardhat/Vitest suite covering encrypted bid submission, duplicate-bid update, round-close guard, unauthorized reveal rejection, and ACL isolation.
   - Independent Cold-Eyes Audit before final submission + ≤3-min ElevenLabs voiced demo video + X announcement post.

---

## 3. Execution Plan (Next Build Sprint)
1. **Day 1:** Initialize Hardhat + `@fhevm/solidity@0.13.4` in `blindbid-zama-bnb/`, pull official BSC Testnet (`97`) Zama config, write `BlindBidAuction.sol` + unit tests.
2. **Day 2:** Deploy to BSC Testnet (`97`), execute real encrypted bid + close transactions, record BscScan Testnet hashes.
3. **Day 3:** Build UI (`#DEMO` + `/proof`), deploy publicly, run Cold-Eyes Audit, record voiced demo video, submit on HackQuest before Jan 15.
