# 🔐 BlindBid v2.1.1 — Confidential Sealed-Bid Launchpad & Pro-Rata OTC Desk (Zama FHE on BSC Testnet)

**Built for BNB Chain Privacy Hackathon — Zama FHE Track (`$10,000 cUSDT`)**

- **Live Web App & Interactive `#DEMO` (`Stripe-Ciro Light`):** https://blindbid-zama-bnb.onrender.com
- **Live On-Chain `/proof` Page:** https://blindbid-zama-bnb.onrender.com/proof
- **Target Network:** BNB Smart Chain Testnet (`Chain ID 97`)
- **FHE Stack:** `@fhevm/solidity@0.14.9` (`ZamaBscConfig`) · `@zama-fhe/relayer-sdk@0.4.5` · `solc 0.8.28` (`viaIR: true`)

---

## ✅ Live Verified BSC Testnet (`Chain ID 97`) Contracts (`v2.1.1`)

| Contract | Address | Explorer / Verification |
|---|---|---|
| **`BlindBidAuction v2.1.1`** (`ZamaBscConfig`) | `0x14aa5fafd5ba3dfda938b2168b80e69a1e7f58e8` | [BscScan](https://testnet.bscscan.com/address/0x14aa5fafd5ba3dfda938b2168b80e69a1e7f58e8) · [Sourcify Exact Match](https://repo.sourcify.dev/97/0x14aa5fafd5ba3dfda938b2168b80e69a1e7f58e8) |
| **`MockERC20 (mAURA)`** (Sale Token) | `0x8ec52c4c3ef0e92be29fae966a943cb5f38a8e5c` | [BscScan](https://testnet.bscscan.com/address/0x8ec52c4c3ef0e92be29fae966a943cb5f38a8e5c) |
| **`MockERC20 (mCUSDT)`** (Payment Escrow Token) | `0x1ef8ee58506b39f09b1f58ad21b20c19fd60c36f` | [BscScan](https://testnet.bscscan.com/address/0x1ef8ee58506b39f09b1f58ad21b20c19fd60c36f) |
| **Live Round #1 (`50,000 mAURA` Escrowed)** | Block `149593118` | [View Tx](https://testnet.bscscan.com/tx/0xb12995365aba36b4a90841c32e1c1bc7c6e068d2e767952223c97a15b1a4e2dc) |

---

## 🛡️ Security & Economic Invariants (Hardened Across 3 Independent Audits)
1. **Anti-1-Wei Escrow Griefing (`FHE.min` Homomorphic Cap):** `submitEncryptedBid()` reverts `InsufficientEscrow` if `paymentEscrowDeposit < clearingPrice`, and homomorphically caps `fundableAmount = FHE.min(bidAmount, FHE.asEuint64(maxFundableUnits))` before accumulating `encryptedQualifiedDemand` — making demand-inflation griefing mathematically impossible.
2. **KMS-Compatible Claim Decryption (`requestBidClaimDecrypt`):** Post-settlement, bidders call `requestBidClaimDecrypt(roundId)` to call `FHE.makePubliclyDecryptable(b.qualifiedAmount)` so Zama KMS can issue a signed `bidDecryptionProof` for `claimAllocationOrRefund()` (`FHE.checkSignatures()`), while raw `amount` and `maxPrice` ciphertexts remain strictly private.
3. **Complete Pro-Rata Economic Settlement & Starvation-Free `withdrawUnsold()`:** Seller escrows full `totalSupply` upfront; bidders escrow `paymentToken` upfront; winners claim pro-rata `saleToken` and receive automatic refund of unused escrow (`nonReentrant`). Creator `withdrawUnsold()` recovers guaranteed unsold supply immediately post-settlement and sweeps pro-rata rounding dust once `claimedCount == bidCount` without ever starving unclaimed winners.
4. **Zero-Quantity Bid Guard & Overflow Immunity:** Homomorphically enforces `FHE.gt(fundableAmount, 0)` and `totalSupply <= type(uint64).max / maxBidders` (`maxBidders` in `2..500`), preventing zero-quantity `maxBidPrice` poisoning and cumulative `euint64` wraparound.
5. **Cancellation Safety:** `cancelRound()` (strictly before `closeTime` and `closed`) + `claimCancelledRefund()` guarantee zero trapped funds.

---

## 🚀 Reproducible Build, Test & Deploy

```bash
npm install
npm run compile            # Compiles contracts + generates Standard JSON Input -> artifacts/
npm test                   # Runs 8/8 security, anti-griefing, withdrawUnsold & HTTP/proof tests
npm start                  # Starts local server on http://localhost:3095
# BSC_DEPLOYER_PRIVATE_KEY=0x... npm run deploy:bsc-testnet
```

> **Honest Mode Disclosure:** The `/api/proof` endpoint reads live on-chain state directly from BSC Testnet (`Chain ID 97`) via `viem` and exposes `@zama-fhe/relayer-sdk` BSC Testnet (97) coprocessor wiring (`src/zamaRelayerClient.mjs`). The interactive `#DEMO` tab executes a deterministic local JS mirror of `BlindBidAuction.sol v2.1.1` (with clearly labeled local-only forced close and mock bidder labels) so judges can test the full bid → ACL → pro-rata settle → claim/refund → withdrawUnsold lifecycle with zero gas.
