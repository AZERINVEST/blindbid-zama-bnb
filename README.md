# 🔐 BlindBid v2.3.0 — Confidential Sealed-Bid Launchpad & Pro-Rata OTC Desk (Zama FHE on BSC Testnet)

**Built for BNB Chain Privacy Hackathon — Zama FHE Track (`$10,000 cUSDT`)**

- **Live Web App & Interactive `#DEMO` (`Stripe-Ciro Light`):** https://blindbid-zama-bnb.onrender.com
- **Live On-Chain `/proof` Page:** https://blindbid-zama-bnb.onrender.com/proof
- **Target Network:** BNB Smart Chain Testnet (`Chain ID 97`)
- **FHE Stack:** `@fhevm/solidity@0.14.9` (`ZamaBscConfig`) · `@zama-fhe/relayer-sdk@0.4.5` · `solc 0.8.28` (`viaIR: true`, `11,893` bytes)

---

## ✅ Live Verified BSC Testnet (`Chain ID 97`) Contracts (`v2.3.0`)

| Contract | Address | Explorer / Verification |
|---|---|---|
| **`BlindBidAuction v2.3.0`** (`ZamaBscConfig`) | `0x98c7bdefd77fb543e2712388df277362dc5788d6` | [BscScan](https://testnet.bscscan.com/address/0x98c7bdefd77fb543e2712388df277362dc5788d6) · [Sourcify Exact Match](https://repo.sourcify.dev/97/0x98c7bdefd77fb543e2712388df277362dc5788d6) |
| **`MockERC20 (mAURA)`** (Sale Token) | `0xd7a4ea486760a18e308324b821908fa011969b05` | [BscScan](https://testnet.bscscan.com/address/0xd7a4ea486760a18e308324b821908fa011969b05) |
| **`MockERC20 (mCUSDT)`** (Payment Escrow Token) | `0xe63c0d43ed5b2a629969eec8ec765ebc1a1c87c7` | [BscScan](https://testnet.bscscan.com/address/0xe63c0d43ed5b2a629969eec8ec765ebc1a1c87c7) |

### 🔗 Real End-to-End On-Chain Zama FHE Proof (Round #2 — 3-Bidder Oversubscribed Pro-Rata, `uniformEscrow = true`)
Executed live via `npm run e2e:bsc-testnet` (`scripts/e2e-bsc-testnet.mjs`) with real `@zama-fhe/relayer-sdk` encryption and Zama KMS `publicDecrypt` proofs across 3 distinct bidders (`50,000 mAURA` supply @ `100` clearing price, `maxBidPrice = 145`, `qualifiedDemand = 60,000` → `1.20x` oversubscribed):

- **Whale** (`35,000 @ 145`) → `29,166 mAURA` + `2,083,400 mCUSDT` refund ([claim tx](https://testnet.bscscan.com/tx/0xa75a032acba353a6abc1572f67a40c4a1edf6235e16da430ab70abcf5bc336b5))
- **Builder** (`25,000 @ 125`) → `20,833 mAURA` + `2,916,700 mCUSDT` refund ([claim tx](https://testnet.bscscan.com/tx/0x607f82dc25b0793b5279dca2e6cefbee010acbdbc5dd12df35689a03b9624b86))
- **LowBall** (`18,000 @ 80`, below clearing floor) → `0 mAURA` + `5,000,000 mCUSDT` 100% refund ([claim tx](https://testnet.bscscan.com/tx/0x36ef397e127ed9397db31e83c940623d71db267f1c4193984ce47ec840c91e21))

| Step | Live BSC Testnet (97) Transaction |
|---|---|
| 1. `createRound` (`60s`, `50,000 mAURA`, `uniformEscrow = true`) | [0x9258f937...f7bc](https://testnet.bscscan.com/tx/0x9258f93744abc9ba0a7bbc06527c62b325023ec492d67bdfd0f0477332e7f7bc) |
| 2. `submitEncryptedBid` (Whale `35k@145`, Builder `25k@125`, LowBall `18k@80`) | [Whale](https://testnet.bscscan.com/tx/0x81a43e2ba96564170136000c274e3060dc4e95751931ea980ee1134d0a1a38fe) · [Builder](https://testnet.bscscan.com/tx/0xe857dce9b8eac41bd7751bbf421dc8d856071b8ed8d173ab33eb75a4b79f79c8) · [LowBall](https://testnet.bscscan.com/tx/0x4362e6b88ea800511ed557b0f60c9a392b9a18bace3974d1cdcfbb3fb3e8dbc5) |
| 3. `closeRound` (marks aggregate handles publicly decryptable) | [0xe06f6788...4f62](https://testnet.bscscan.com/tx/0xe06f6788845ff1f042fc2aa283ac834ee8fa85e429419afb8aa13c3a5bd54f62) |
| 4. `finalizeSettlement` (verified Zama KMS `FHE.checkSignatures` proof) | [0x3c896f40...cd9a](https://testnet.bscscan.com/tx/0x3c896f40b609da8ebef7b34dab68b1b4e0687072566216b846529f5cdb3bcd9a) |
| 5. `requestBidClaimDecrypt` (per-bidder `qualifiedAmount` KMS proof) | [Whale](https://testnet.bscscan.com/tx/0xaaea2289ee95ab344e06c9a9fb575865a15c9468f0f2aa22ac1742ac6256cc85) · [Builder](https://testnet.bscscan.com/tx/0x5d24bb145ae459ce6c07185c65ba01966ef9b6b3e0dce9866c660731012e9fe1) · [LowBall](https://testnet.bscscan.com/tx/0xea43494db3fa90e5a156fc996d2a5cc049e1a45832871c5f6faefbad2c18573b) |
| 6. `claimAllocationOrRefund` (pro-rata allocations + automatic refunds) | [Whale](https://testnet.bscscan.com/tx/0xa75a032acba353a6abc1572f67a40c4a1edf6235e16da430ab70abcf5bc336b5) · [Builder](https://testnet.bscscan.com/tx/0x607f82dc25b0793b5279dca2e6cefbee010acbdbc5dd12df35689a03b9624b86) · [LowBall](https://testnet.bscscan.com/tx/0x36ef397e127ed9397db31e83c940623d71db267f1c4193984ce47ec840c91e21) |
| 7. `withdrawCreatorProceeds` (pull-payment: `4,999,900 mCUSDT`) | [0xd874f266...ab61](https://testnet.bscscan.com/tx/0xd874f26686c2a567bf0bcd0291203f9b40ed671dcbf13d788031e2c6b8f4ab61) |
| 8. `withdrawUnsold` (rounding dust sweep: `1 mAURA`) | [0xa8e46074...9d77](https://testnet.bscscan.com/tx/0xa8e46074c5b1a8707264ee6f9c0d6868c6d3ebd5915eabde4595dad2820d9d77) |

---

## 🛡️ Security & Economic Invariants (`v2.3.0`)
1. **Pull-Payment Creator Settlement (`withdrawCreatorProceeds` & `withdrawCancelledSupply`):** Creator proceeds and cancelled round supply are credited to pull-payment balances rather than pushed inside bidder claims or emergency cancel — preventing a blacklisted or reverting creator address from ever DoS-locking bidder refunds or allocations.
2. **Uniform Flat-Bond Escrow (`uniformEscrow`):** When enabled, every bidder deposits the identical flat bond (`totalSupply * clearingPrice`), eliminating plaintext ERC-20 escrow bid-size leakage throughout the bidding and settlement window. Unused bond is refunded automatically on claim.
3. **Permissionless Stuck-Round Escape Hatch (`emergencyCancelStuckRound`):** If KMS/relayer settlement never completes within `closeTime + 7 days`, anyone can cancel the round, crediting `saleToken` to `cancelledSupplyClaimable` and unlocking 100% bidder escrow refunds.
4. **Anti-1-Wei Escrow Griefing & Overflow Immunity:** `submitEncryptedBid()` uses balance-delta ERC-20 accounting (safe against fee-on-transfer tokens), reverts if `actualDeposit < clearingPrice`, homomorphically caps `fundableAmount = FHE.min(bidAmount, maxFundableUnits)`, enforces `FHE.gt(fundableAmount, 0)`, and caps `totalSupply <= type(uint64).max / maxBidders` (`maxBidders` in `2..500`).
5. **Exact Pro-Rata Allocation & KMS-Verified Claiming:** `claimAllocationOrRefund()` computes `(revealedQualifiedAmount * totalSupply) / revealedQualifiedDemand` directly (no `fillBps` rounding loss) and refunds unused `paymentToken` before sending `saleToken`.
6. **Starvation-Free `withdrawUnsold()`:** Creator recovers guaranteed unsold supply immediately post-settlement and sweeps remaining rounding dust once `claimedCount == bidCount`.

---

## 🚀 Reproducible Build, Test & Live E2E

```bash
npm install
npm test                   # Auto-runs pretest (compile) + 9/9 security, pro-rata & HTTP/proof tests
npm start                  # Starts local server on http://localhost:3095
# BSC_DEPLOYER_PRIVATE_KEY=0x... npm run deploy:bsc-testnet
# BSC_DEPLOYER_PRIVATE_KEY=0x... npm run e2e:bsc-testnet
```

> **Honest Mode & Privacy Disclosure:** `/api/proof` reads live on-chain state from BSC Testnet (`97`) via `viem` and publishes the complete 3-bidder live Zama FHE E2E proof above. The interactive `#DEMO` tab executes a deterministic per-session local JS mirror of `BlindBidAuction.sol v2.3.0` for zero-gas judge testing. `uniformEscrow` hides bid size pre-settlement; on `requestBidClaimDecrypt()` + `claimAllocationOrRefund()`, each bidder's `qualifiedAmount` becomes public on-chain for verifiable ERC-20 payout (while raw `maxPrice` remains strictly private). Aggregate reveal (`maxBidPrice` + `qualifiedDemand`) allows 2-bidder subtraction inference; production rounds should target `>= 3` bidders for anonymity-set privacy.
