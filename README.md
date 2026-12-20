# 🔐 BlindBid v2.2.0 — Confidential Sealed-Bid Launchpad & Pro-Rata OTC Desk (Zama FHE on BSC Testnet)

**Built for BNB Chain Privacy Hackathon — Zama FHE Track (`$10,000 cUSDT`)**

- **Live Web App & Interactive `#DEMO` (`Stripe-Ciro Light`):** https://blindbid-zama-bnb.onrender.com
- **Live On-Chain `/proof` Page:** https://blindbid-zama-bnb.onrender.com/proof
- **Target Network:** BNB Smart Chain Testnet (`Chain ID 97`)
- **FHE Stack:** `@fhevm/solidity@0.14.9` (`ZamaBscConfig`) · `@zama-fhe/relayer-sdk@0.4.5` · `solc 0.8.28` (`viaIR: true`, `11,436` bytes)

---

## ✅ Live Verified BSC Testnet (`Chain ID 97`) Contracts (`v2.2.0`)

| Contract | Address | Explorer / Verification |
|---|---|---|
| **`BlindBidAuction v2.2.0`** (`ZamaBscConfig`) | `0x5940425d9e953f37b0ac1197c0062e3b9826692a` | [BscScan](https://testnet.bscscan.com/address/0x5940425d9e953f37b0ac1197c0062e3b9826692a) · [Sourcify Exact Match](https://repo.sourcify.dev/97/0x5940425d9e953f37b0ac1197c0062e3b9826692a) |
| **`MockERC20 (mAURA)`** (Sale Token) | `0xcc961d06757d52e4afcf7c540e678e387e5c14e6` | [BscScan](https://testnet.bscscan.com/address/0xcc961d06757d52e4afcf7c540e678e387e5c14e6) |
| **`MockERC20 (mCUSDT)`** (Payment Escrow Token) | `0x896bb3f7553431e1268bed71af17b25114a0d749` | [BscScan](https://testnet.bscscan.com/address/0x896bb3f7553431e1268bed71af17b25114a0d749) |

### 🔗 Real End-to-End On-Chain Zama FHE Proof (Round #3 — `uniformEscrow = true`)
Executed live via `npm run e2e:bsc-testnet` (`scripts/e2e-bsc-testnet.mjs`) with real `@zama-fhe/relayer-sdk` encryption and Zama KMS `publicDecrypt` proofs (`maxBidPrice = 145`, `qualifiedDemand = 30,000`, `allocated = 30,000 mAURA`, `unsold = 20,000 mAURA`):

| Step | Live BSC Testnet (97) Transaction |
|---|---|
| 1. `createRound` (`60s`, `50,000 mAURA`, `uniformEscrow = true`) | [0x55a3c5e4...8723d](https://testnet.bscscan.com/tx/0x55a3c5e45a11cae65826a8cbc723962e5c9bec4e18843cdfa6a5ddc74868723d) |
| 2. `submitEncryptedBid` (Zama FHE `30,000 @ 145`, flat `5,000,000 mCUSDT` bond) | [0x3a0ad21b...7dfca](https://testnet.bscscan.com/tx/0x3a0ad21b249bc3baa276a18ba4fb295a066e1d61a5daa9bee4476209e297dfca) |
| 3. `closeRound` (marks aggregate handles publicly decryptable) | [0x2fece2fd...b1f6](https://testnet.bscscan.com/tx/0x2fece2fde49e2910d432cc19129d64f2528c8857982bb009c987961780bcb1f6) |
| 4. `finalizeSettlement` (verified Zama KMS `FHE.checkSignatures` proof) | [0xa9949441...00c6](https://testnet.bscscan.com/tx/0xa9949441c5c96d02721aac16615074fae0b48c30f0e847e1a382f8797f2700c6) |
| 5. `requestBidClaimDecrypt` (bidder authorizes `qualifiedAmount` KMS proof) | [0x2ed79b67...8ada](https://testnet.bscscan.com/tx/0x2ed79b678b8568ed2f4841e30bfa590431c426bcaa4135d2698d8743673c8ada) |
| 6. `claimAllocationOrRefund` (`30,000 mAURA` + `2,000,000 mCUSDT` refund) | [0x34a3ba67...b775](https://testnet.bscscan.com/tx/0x34a3ba67afa2202668d823139a063a9c40a7943e579fcedecff2b83bf5ecb775) |
| 7. `withdrawUnsold` (`20,000` unsold `mAURA` recovered by creator) | [0x2b60800f...0cbd](https://testnet.bscscan.com/tx/0x2b60800f195474af3977b27a7333a5b37cc9741ab67111d9ab658d51431d0cbd) |

---

## 🛡️ Security & Economic Invariants (`v2.2.0`)
1. **Uniform Flat-Bond Escrow (`uniformEscrow`):** When enabled, every bidder deposits the identical flat bond (`totalSupply * clearingPrice`), eliminating plaintext ERC-20 escrow bid-size leakage. Unused bond is refunded automatically on claim.
2. **Permissionless Stuck-Round Escape Hatch (`emergencyCancelStuckRound`):** If KMS/relayer settlement never completes within `closeTime + 7 days`, anyone can cancel the round, returning `saleToken` to the creator and unlocking 100% bidder escrow refunds.
3. **Anti-1-Wei Escrow Griefing & Overflow Immunity:** `submitEncryptedBid()` uses balance-delta ERC-20 accounting (safe against fee-on-transfer tokens), reverts if `actualDeposit < clearingPrice`, homomorphically caps `fundableAmount = FHE.min(bidAmount, maxFundableUnits)`, enforces `FHE.gt(fundableAmount, 0)`, and caps `totalSupply <= type(uint64).max / maxBidders` (`maxBidders` in `2..500`).
4. **Exact Pro-Rata Allocation & KMS-Verified Claiming:** `claimAllocationOrRefund()` computes `(revealedQualifiedAmount * totalSupply) / revealedQualifiedDemand` directly (no `fillBps` rounding loss), refunds unused `paymentToken` before sending `saleToken`, and pairs with `requestBidClaimDecrypt()` so raw `amount` and `maxPrice` remain strictly private.
5. **Starvation-Free `withdrawUnsold()`:** Creator recovers guaranteed unsold supply immediately post-settlement and sweeps remaining rounding dust once `claimedCount == bidCount`.

---

## 🚀 Reproducible Build, Test & Live E2E

```bash
npm install
npm test                   # Auto-runs pretest (compile) + 9/9 security, pro-rata & HTTP/proof tests
npm start                  # Starts local server on http://localhost:3095
# BSC_DEPLOYER_PRIVATE_KEY=0x... npm run deploy:bsc-testnet
# BSC_DEPLOYER_PRIVATE_KEY=0x... npm run e2e:bsc-testnet
```

> **Honest Mode & Privacy Disclosure:** `/api/proof` reads live on-chain state from BSC Testnet (`97`) via `viem` and publishes the complete 7-tx live Zama FHE E2E proof above. The interactive `#DEMO` tab executes a deterministic local JS mirror of `BlindBidAuction.sol v2.2.0` for zero-gas judge testing. Aggregate reveal (`maxBidPrice` + `qualifiedDemand`) allows 2-bidder subtraction inference; production rounds should target `>= 3` bidders for anonymity-set privacy.
