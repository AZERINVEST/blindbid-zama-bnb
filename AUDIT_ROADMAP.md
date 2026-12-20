# BlindBid — Audit Remediation Log (`v1.0.0 → v2.2.0`)

> **Deadline:** January 15, 2027 · **Current Deployed Version:** `v2.2.0` (`11,436` bytes on BSC Testnet `Chain ID 97`, Sourcify `exact_match`)

## Completed Audit Fixes
- [x] **P0-1 (Live Zama FHE E2E Proof on BSC Testnet 97):** Executed full 7-tx live round (`createRound` → Zama Relayer `encrypt` + `submitEncryptedBid` → `closeRound` → KMS `publicDecrypt` + `finalizeSettlement` → `requestBidClaimDecrypt` → `claimAllocationOrRefund` → `withdrawUnsold`) via `scripts/e2e-bsc-testnet.mjs`, published in `deployments/bsc-testnet-97.json` & `/api/proof`.
- [x] **P0-2 (KMS Claim Decryption):** Added `requestBidClaimDecrypt()` calling `FHE.makePubliclyDecryptable(b.qualifiedAmount)` post-settlement while keeping raw `amount` & `maxPrice` private.
- [x] **P1-1 (Plaintext Escrow Privacy):** Added `uniformEscrow` flat-bond mode (`requiredUniformDeposit = totalSupply * clearingPrice`) so ERC-20 deposits do not leak `bidAmount`.
- [x] **P1-2 (Zero Trapped Funds if KMS Stalls):** Added permissionless `emergencyCancelStuckRound()` callable after `closeTime + 7 days`.
- [x] **P1-3 (Anti-1-Wei Escrow Griefing & Overflow Immunity):** Homomorphic `FHE.min(bidAmount, maxFundableUnits)`, `FHE.gt(fundableAmount, 0)`, and `totalSupply <= type(uint64).max / maxBidders` (`2..500`).
- [x] **P2-1 (Unforgeable Rate Limiter):** Keyed on rightmost `X-Forwarded-For` proxy IP + expired-entry eviction (never `clear()`).
- [x] **P2-2 (Exact Pro-Rata Math):** Replaced `fillBps` truncation with `(revealedQualifiedAmount * totalSupply) / revealedQualifiedDemand` and starvation-free `withdrawUnsold()`.
- [x] **P2-3 (Fee-on-Transfer & Refund Ordering):** Balance-delta ERC-20 accounting + unused payment refund transferred before `saleToken`.
- [x] **P2-4 & P2-5 (Honest Disclosure & Reproducibility):** Documented 2-bidder subtraction bound on `/proof` & `README.md`, added `"pretest": "npm run compile"` (`9/9` tests PASS on fresh clone), synced all version strings to `v2.2.0`.
