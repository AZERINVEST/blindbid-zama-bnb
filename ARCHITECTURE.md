# BlindBid v2.3.0 — System Architecture

- **Smart Contracts:** `contracts/BlindBidAuction.sol` (`ZamaBscConfig`, `@fhevm/solidity@0.14.9`, `solc 0.8.28`, `viaIR: true`) + `contracts/MockERC20.sol` — Sourcify `exact_match` verified at `0x98c7bdefd77fb543e2712388df277362dc5788d6` on BSC Testnet (`Chain ID 97`).
- **Core v2.3.0 FHE & Security Primitives:**
  - **Pull-payment creator payouts (`withdrawCreatorProceeds()`, `withdrawCancelledSupply()`):** a blacklisted or reverting creator can never DoS bidder claims or brick `emergencyCancelStuckRound()`.
  - `uniformEscrow` flat-bond mode (hides plaintext ERC-20 deposit size pre-settlement).
  - Exact pro-rata settlement division (`qualifiedAmount * totalSupply / revealedQualifiedDemand`) + balance-delta ERC-20 accounting.
  - KMS-verified claim decryption (`requestBidClaimDecrypt()` + `FHE.checkSignatures`) while `maxPrice` and losing bids stay encrypted.
  - Permissionless `emergencyCancelStuckRound()` escape hatch (`closeTime + 7 days`) + safe creator `withdrawUnsold()`.
- **Zama Relayer Client & On-Chain Proof:** `src/zamaRelayerClient.mjs` (`@zama-fhe/relayer-sdk`) + real **3-bidder oversubscribed pro-rata E2E Round #2** (`Whale 29,166` + `Builder 20,833` + `LowBall 0 / 100% refund` + `4,999,900 mCUSDT` pull-payment + `1` dust sweep) committed in `deployments/bsc-testnet-97.json`.
- **Live On-Chain Proof API:** `src/server.mjs` (`/api/proof` performs cached live `viem` RPC verification of `chainId`, `blockNumber`, deployed bytecode, `rounds(1)`, `rounds(2)`, and `mAURA` escrow balance, with per-session `#DEMO` cookie isolation).
- **Deterministic Mirror & Test Suite:** `src/fheSimulator.mjs` + `test/blindbid.test.mjs` (`9/9` tests passing).
