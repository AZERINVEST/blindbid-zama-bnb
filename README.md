# 🔐 BlindBid v2.0.0 — Confidential Sealed-Bid Launchpad & Pro-Rata OTC Desk (Zama FHE on BSC Testnet)

**Built for BNB Chain Privacy Hackathon — Zama FHE Track (`$10,000 cUSDT`)**

- **Live Web App & Interactive `#DEMO`:** https://blindbid-zama-bnb.onrender.com
- **Live On-Chain `/proof` Page:** https://blindbid-zama-bnb.onrender.com/proof
- **Target Network:** BNB Smart Chain Testnet (`Chain ID 97`)
- **FHE Stack:** `@fhevm/solidity@0.14.9` (`ZamaBscConfig`) · `solc 0.8.28` (`viaIR: true`)

---

## ✅ Live Verified BSC Testnet (`Chain ID 97`) Contracts

| Contract | Address | BscScan Testnet |
|---|---|---|
| **`BlindBidAuction v2.0.0`** (`ZamaBscConfig`) | `0x2c4cc0e88113dbe9e9c889c495d26c028affcda8` | [View Contract](https://testnet.bscscan.com/address/0x2c4cc0e88113dbe9e9c889c495d26c028affcda8) |
| **`MockERC20 (mAURA)`** (Sale Token) | `0x5707a1dd693917a54495bf2661615cc30215442a` | [View Token](https://testnet.bscscan.com/address/0x5707a1dd693917a54495bf2661615cc30215442a) |
| **`MockERC20 (mCUSDT)`** (Payment Escrow Token) | `0x4270e03efcb3c1a8402464c1c8131277da9513db` | [View Token](https://testnet.bscscan.com/address/0x4270e03efcb3c1a8402464c1c8131277da9513db) |
| **Live Round #1 (`50,000 mAURA` Escrowed)** | Block `149415188` | [View Tx](https://testnet.bscscan.com/tx/0x11940302419615038264d94557324e4f240f2ec880553286b06951f8646aee9b) |

---

## 🛡️ Security & Economic Invariants (Hardened After External Audits)
1. **Complete Pro-Rata Economic Settlement:** Seller escrows full `totalSupply` of `saleToken` upfront at `createRound()`. Bidders escrow `paymentToken` (`mCUSDT`) upfront at `submitEncryptedBid()`. After KMS-verified `finalizeSettlement()`, winners call `claimAllocationOrRefund()` (`nonReentrant`) to receive pro-rata `saleToken` allocation and an automatic refund of all unused `paymentToken` escrow.
2. **Zero-Quantity Bid Guard:** Homomorphically enforces `FHE.gt(bidAmount, 0)` so zero-amount bids with `uint64.max` price can never poison `maxBidPrice`.
3. **Mathematically Impossible `euint64` Overflow:** Enforces `maxBidders` (`2..500`) and `totalSupply <= type(uint64).max / maxBidders`, guaranteeing cumulative `FHE.add` never wraps.
4. **Strict Ciphertext ACL & KMS Proofs:** Individual bids grant ACL strictly to contract + bidder (`FHE.allow`); `closeRound()` makes only aggregate telemetry publicly decryptable; `finalizeSettlement()` and `claimAllocationOrRefund()` verify KMS signatures via `FHE.checkSignatures()`.
5. **Cancellation Safety:** `cancelRound()` + `claimCancelledRefund()` ensure funds can never be trapped.

---

## 🚀 Reproducible Build, Test & Deploy

```bash
npm install
npm run compile            # Compiles BlindBidAuction.sol & MockERC20.sol via solc 0.8.28 -> artifacts/
npm test                   # Runs 6/6 security, pro-rata settlement & live HTTP/proof tests
npm start                  # Starts local server on http://localhost:3095
# BSC_DEPLOYER_PRIVATE_KEY=0x... npm run deploy:bsc-testnet
```

> **Honest Mode Disclosure:** The `/api/proof` endpoint reads live on-chain state directly from BSC Testnet (`Chain ID 97`) via `viem`. The interactive `#DEMO` tab executes a deterministic local JS mirror of `BlindBidAuction.sol v2.0.0` (with clearly labeled local-only forced close and mock bidder labels) so judges can test the full bid → ACL → pro-rata settle → claim/refund lifecycle with zero gas.
