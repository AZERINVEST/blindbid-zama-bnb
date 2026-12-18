# 🛡️ BlindBid — Confidential Sealed-Bid Launchpad & OTC Desk (Zama FHE on BSC Testnet)

**Built for BNB Chain Privacy Hackathon — Zama Track (`$10,000 cUSDT`, 5 winners)**

## 🎯 Why Confidentiality Is Essential
On public BNB Smart Chain launchpads and OTC sales, plaintext bids leak whale reservation prices and invite MEV front-running before the round closes.

**BlindBid** keeps every bid amount and max clearing price encrypted on-chain as Zama `euint64` ciphertexts (`contracts/BlindBidAuction.sol`, `@fhevm/solidity@0.13.4`):
- **Homomorphic floor-price filtering:** `FHE.ge` + `FHE.select` ignores sub-floor bids without revealing them.
- **Homomorphic clearing telemetry:** `FHE.gt` + `FHE.add` tracks encrypted highest price and aggregate demand.
- **Strict per-bidder ACL:** `FHE.allowThis` + `FHE.allow(handle, msg.sender)` ensures neither rival bidders nor the auction creator can decrypt individual losing bids.

## 🚀 Quickstart
```bash
npm test    # 4/4 homomorphic clearing & ACL isolation tests
node src/server.mjs
# Open http://localhost:3095 (#DEMO) and http://localhost:3095/proof
```
