# BlindBid v2.2.0 — System Architecture

- **Smart Contracts:** `contracts/BlindBidAuction.sol` (`ZamaBscConfig`, `@fhevm/solidity@0.14.9`, `solc 0.8.28`, `viaIR: true`) + `contracts/MockERC20.sol` — Sourcify `exact_match` verified at `0x5940425d9e953f37b0ac1197c0062e3b9826692a` on BSC Testnet (`Chain ID 97`).
- **Core v2.2.0 FHE & Security Primitives:**
  - `uniformEscrow` flat-bond mode (hides plaintext ERC-20 deposit size across all bidders).
  - Exact pro-rata settlement division (`qualifiedAmount * totalSupply / revealedQualifiedDemand`) + balance-delta ERC-20 accounting.
  - KMS-verified claim decryption (`requestBidClaimDecrypt()` + `FHE.checkSignatures`) while raw `amount`/`maxPrice` remain encrypted.
  - Permissionless `emergencyCancelStuckRound()` escape hatch (`closeTime + 7 days`) + safe creator `withdrawUnsold()`.
- **Zama Relayer Client & On-Chain Proof:** `src/zamaRelayerClient.mjs` (`@zama-fhe/relayer-sdk`) + real 7-tx BSC Testnet (97) Zama FHE E2E Round #3 committed in `deployments/bsc-testnet-97.json`.
- **Live On-Chain Proof API:** `src/server.mjs` (`/api/proof` performs cached live `viem` RPC verification of `chainId`, `blockNumber`, deployed bytecode, `rounds(1)`, `rounds(3)`, and `mAURA` escrow balance).
- **Deterministic Mirror & Test Suite:** `src/fheSimulator.mjs` + `test/blindbid.test.mjs` (`9/9` tests passing, covering ACL isolation, zero-qty poisoning, cumulative `euint64` overflow cap, uniform flat-bond escrow, exact pro-rata division, `emergencyCancelStuckRound`, `withdrawUnsold`, and HTTP endpoints).
