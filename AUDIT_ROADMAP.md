# BlindBid — Top-5 Zama Track Upgrade Roadmap (From External Audit 2026-12-18)

> **Deadline:** January 15, 2027 (28 days left — plenty of time to ship a complete Top-5 winner!)

## Immediate Pre-BSC-Deploy Fixes
1. **P0-1 (Reproducible BSC Testnet `97` project):** Add Hardhat + `@fhevm/hardhat-plugin` targeting Chain ID `97`, lockfile, compile & deploy scripts, BscScan verification, and scripted end-to-end encrypted bid → close → KMS `finalizeSettlement` proof.
2. **P0-2 & P1-2 (Complete economic settlement):** Upgrade `BlindBidAuction.sol` from telemetry-only to a **complete confidential fixed-price / uniform-clearing sealed allocation** with seller token deposit, cUSDT/ERC-20 bid escrow, deterministic allocation/tie-break, winner claim, and loser refund (with ReentrancyGuard + SafeERC20).
3. **P1-1 (Cumulative `euint64` overflow guard):** Enforce `MAX_BIDS_PER_ROUND` + `totalSupply <= type(uint64).max / MAX_BIDS_PER_ROUND` (so cumulative `FHE.add` is mathematically guaranteed NEVER to overflow `euint64`!).
4. **P1-5 (Docs sync):** Align `README.md` & `ARCHITECTURE.md` to `@fhevm/solidity@0.14.9` (`ZamaBscConfig`).
5. **P2-1 (Server timeouts & health check):** Add `requestTimeout` / `headersTimeout` / `keepAliveTimeout` to `src/server.mjs`, exempt `/api/health` from rate limiter, and connect real wallet FHE encryption (`@zama-fhe/relayer-sdk`) on `#LIVE TESTNET` tab alongside `#DEMO`.
6. **Audit #2 P0-5 (Zero-quantity bid poisoning):** Add `FHE.gt(bidAmount, FHE.asEuint64(0))` in `BlindBidAuction.sol` + `bidAmount > 0n` in `fheSimulator.mjs` so `amount=0, maxPrice=uint64.max` cannot poison `highestPrice`.
7. **Audit #2 P1-2 (Small-round demand subtraction leak):** Reveal only `oversubscribed` / clearing price (or explicitly disclose exact pro-rata demand inference in `/proof`).
8. **Verified compilation:** Confirmed `BlindBidAuction.sol` compiles cleanly with `solc 0.8.28` + `@fhevm/solidity@0.14.9` (`7,239` bytes deployed bytecode!).
