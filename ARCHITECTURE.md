# BlindBid v2.0.0 — System Architecture

- **Smart Contracts:** `contracts/BlindBidAuction.sol` (`ZamaBscConfig`, `@fhevm/solidity@0.14.9`, `solc 0.8.28`, `viaIR: true`) + `contracts/MockERC20.sol`
- **Deployed Network:** BNB Smart Chain Testnet (`Chain ID 97`), deployment manifest committed at `deployments/bsc-testnet-97.json`
- **Live On-Chain Proof API:** `src/server.mjs` (`/api/proof` performs cached live `viem` RPC verification of `chainId`, `blockNumber`, deployed bytecode, `rounds(1)`, and `mAURA` escrow balance)
- **Deterministic Mirror & Test Suite:** `src/fheSimulator.mjs` + `test/blindbid.test.mjs` (`6/6` tests passing, covering zero-qty bid guard, cumulative `euint64` overflow cap, pro-rata `fillBps` claims & unused escrow refunds, and HTTP server endpoints)
