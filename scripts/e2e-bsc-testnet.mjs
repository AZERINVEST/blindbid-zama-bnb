#!/usr/bin/env node
/**
 * Real end-to-end Zama fhEVM lifecycle on BNB Smart Chain Testnet (Chain ID 97):
 *   1. Fund bidder wallet (tBNB + mCUSDT)
 *   2. Create 60s uniform-escrow round (50,000 mAURA, clearingPrice = 100, uniformEscrow = true)
 *   3. Encrypt sealed bid (30,000 tokens @ maxPrice 145) via @zama-fhe/relayer-sdk
 *   4. Submit encrypted bid on-chain (flat uniform bond = 5,000,000 mCUSDT)
 *   5. Wait for closeTime -> closeRound()
 *   6. Request KMS publicDecrypt proof -> finalizeSettlement()
 *   7. Bidder calls requestBidClaimDecrypt() -> KMS publicDecrypt -> claimAllocationOrRefund()
 *   8. Creator calls withdrawUnsold() to recover 20,000 unsold mAURA
 *   9. Persist all live BSC Testnet tx hashes into deployments/bsc-testnet-97.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, createWalletClient, http, formatEther, parseEther, keccak256, toHex, bytesToHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { bscTestnet } from 'viem/chains';
import { createBscTestnetRelayerInstance, encryptSealedBid, publicDecryptHandles } from '../src/zamaRelayerClient.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DEP_PATH = path.join(ROOT, 'deployments/bsc-testnet-97.json');
const RPC_URL = process.env.BSC_TESTNET_RPC || 'https://data-seed-prebsc-1-s1.bnbchain.org:8545';

const rawPk = process.env.BSC_DEPLOYER_PRIVATE_KEY || process.env.CLOAKAGENT_PRIVATE_KEY;
if (!rawPk) {
  console.error('Missing BSC_DEPLOYER_PRIVATE_KEY (or CLOAKAGENT_PRIVATE_KEY)');
  process.exit(1);
}
const creatorPk = rawPk.startsWith('0x') ? rawPk : `0x${rawPk}`;
const bidderPk = keccak256(toHex(`${creatorPk}:blindbid-e2e-bidder-1`));

const creator = privateKeyToAccount(creatorPk);
const bidder = privateKeyToAccount(bidderPk);

const publicClient = createPublicClient({ chain: bscTestnet, transport: http(RPC_URL) });
const creatorWallet = createWalletClient({ account: creator, chain: bscTestnet, transport: http(RPC_URL) });
const bidderWallet = createWalletClient({ account: bidder, chain: bscTestnet, transport: http(RPC_URL) });

const dep = JSON.parse(fs.readFileSync(DEP_PATH, 'utf8'));
const auctionAddr = dep.contracts.BlindBidAuction.address;
const saleTokenAddr = dep.contracts.SaleToken_mAURA.address;
const payTokenAddr = dep.contracts.PaymentToken_mCUSDT.address;

const auctionArt = JSON.parse(fs.readFileSync(path.join(ROOT, 'artifacts/BlindBidAuction.json'), 'utf8'));
const erc20Art = JSON.parse(fs.readFileSync(path.join(ROOT, 'artifacts/MockERC20.json'), 'utf8'));

function toHexBytes(v) {
  if (typeof v === 'string') return v.startsWith('0x') ? v : `0x${v}`;
  return bytesToHex(v);
}

console.log(`[E2E] Auction: ${auctionAddr} | Creator: ${creator.address} | Bidder: ${bidder.address}`);

// 1. Ensure bidder has gas + mCUSDT
const bidderBal = await publicClient.getBalance({ address: bidder.address });
console.log(`[E2E] Bidder tBNB balance: ${formatEther(bidderBal)}`);
if (bidderBal < parseEther('0.0012')) {
  const fundHash = await creatorWallet.sendTransaction({ to: bidder.address, value: parseEther('0.0015') });
  await publicClient.waitForTransactionReceipt({ hash: fundHash });
  console.log(`[E2E] Funded bidder gas: ${fundHash}`);
}

const uniformBond = 50_000n * 100n; // 5,000,000 mCUSDT
const bidderTokenBal = await publicClient.readContract({
  address: payTokenAddr,
  abi: erc20Art.abi,
  functionName: 'balanceOf',
  args: [bidder.address],
});
if (bidderTokenBal < uniformBond) {
  const tx = await creatorWallet.writeContract({
    address: payTokenAddr,
    abi: erc20Art.abi,
    functionName: 'transfer',
    args: [bidder.address, uniformBond],
  });
  await publicClient.waitForTransactionReceipt({ hash: tx });
  console.log(`[E2E] Funded bidder 5,000,000 mCUSDT: ${tx}`);
}

// 2. Initialize Zama Relayer SDK for BSC Testnet 97
console.log('[E2E] Initializing @zama-fhe/relayer-sdk for BSC Testnet (97)...');
const fheInstance = await createBscTestnetRelayerInstance({ rpcUrl: RPC_URL });
console.log('[E2E] Zama Relayer SDK initialized!');

// 3. Approve saleToken & create 60s uniformEscrow Round
const nextId = await publicClient.readContract({ address: auctionAddr, abi: auctionArt.abi, functionName: 'nextRoundId' });
const roundId = Number(nextId);

const approveSaleTx = await creatorWallet.writeContract({
  address: saleTokenAddr,
  abi: erc20Art.abi,
  functionName: 'approve',
  args: [auctionAddr, 50_000n],
});
await publicClient.waitForTransactionReceipt({ hash: approveSaleTx });

const createRoundTx = await creatorWallet.writeContract({
  address: auctionAddr,
  abi: auctionArt.abi,
  functionName: 'createRound',
  args: [
    'BlindBid v2.2.0 — Live Zama FHE E2E Proof Round',
    saleTokenAddr,
    payTokenAddr,
    50_000n,
    100n,
    60n, // 60 seconds
    10,
    true, // uniformEscrow flat bond
  ],
});
const createReceipt = await publicClient.waitForTransactionReceipt({ hash: createRoundTx });
console.log(`[E2E] Created Round #${roundId} (60s, uniformEscrow=true): ${createRoundTx}`);

// 4. Encrypt sealed bid (30,000 tokens @ maxPrice 145) & submit on-chain
const encrypted = await encryptSealedBid({
  instance: fheInstance,
  contractAddress: auctionAddr,
  bidderAddress: bidder.address,
  amount: 30_000,
  maxPrice: 145,
});
console.log('[E2E] Encrypted bid handles generated via Zama Relayer!');

const approvePayTx = await bidderWallet.writeContract({
  address: payTokenAddr,
  abi: erc20Art.abi,
  functionName: 'approve',
  args: [auctionAddr, uniformBond],
});
await publicClient.waitForTransactionReceipt({ hash: approvePayTx });

const submitBidTx = await bidderWallet.writeContract({
  address: auctionAddr,
  abi: auctionArt.abi,
  functionName: 'submitEncryptedBid',
  args: [
    BigInt(roundId),
    toHexBytes(encrypted.encryptedAmountHandle),
    toHexBytes(encrypted.encryptedMaxPriceHandle),
    toHexBytes(encrypted.inputProof),
    uniformBond,
  ],
});
const submitReceipt = await publicClient.waitForTransactionReceipt({ hash: submitBidTx });
console.log(`[E2E] Submitted encrypted bid on BSC Testnet 97: ${submitBidTx} (block ${submitReceipt.blockNumber})`);

// 5. Wait until block.timestamp >= closeTime
const roundData = await publicClient.readContract({
  address: auctionAddr,
  abi: auctionArt.abi,
  functionName: 'rounds',
  args: [BigInt(roundId)],
});
const closeTime = Number(roundData[7]);
while (true) {
  const latestBlock = await publicClient.getBlock();
  const nowSec = Number(latestBlock.timestamp);
  if (nowSec >= closeTime + 3) break;
  const waitMs = Math.min((closeTime + 4 - nowSec) * 1000, 10_000);
  console.log(`[E2E] Waiting ${Math.ceil(waitMs / 1000)}s for round closeTime (${nowSec}/${closeTime})...`);
  await new Promise((r) => setTimeout(r, waitMs));
}

// 6. Close round (marks aggregate handles publicly decryptable)
const closeTx = await creatorWallet.writeContract({
  address: auctionAddr,
  abi: auctionArt.abi,
  functionName: 'closeRound',
  args: [BigInt(roundId)],
});
await publicClient.waitForTransactionReceipt({ hash: closeTx });
console.log(`[E2E] Closed Round #${roundId}: ${closeTx}`);

// 7. KMS publicDecrypt for aggregate telemetry -> finalizeSettlement
const closedRound = await publicClient.readContract({
  address: auctionAddr,
  abi: auctionArt.abi,
  functionName: 'rounds',
  args: [BigInt(roundId)],
});
const maxPriceHandle = closedRound[13];
const demandHandle = closedRound[14];
console.log(`[E2E] Requesting KMS publicDecrypt for handles: [${maxPriceHandle}, ${demandHandle}]`);

const aggDecrypted = await publicDecryptHandles(fheInstance, [maxPriceHandle, demandHandle]);
const revealedMaxPrice = BigInt(aggDecrypted.clearValues[maxPriceHandle]);
const revealedDemand = BigInt(aggDecrypted.clearValues[demandHandle]);
const aggProof = toHexBytes(aggDecrypted.decryptionProof);
console.log(`[E2E] KMS Decrypted aggregates -> maxBidPrice=${revealedMaxPrice}, qualifiedDemand=${revealedDemand}`);

const settleTx = await creatorWallet.writeContract({
  address: auctionAddr,
  abi: auctionArt.abi,
  functionName: 'finalizeSettlement',
  args: [BigInt(roundId), revealedMaxPrice, revealedDemand, aggProof],
});
await publicClient.waitForTransactionReceipt({ hash: settleTx });
console.log(`[E2E] Finalized settlement on-chain: ${settleTx}`);

// 8. Bidder requests KMS claim decrypt -> publicDecrypt -> claimAllocationOrRefund
const reqDecryptTx = await bidderWallet.writeContract({
  address: auctionAddr,
  abi: auctionArt.abi,
  functionName: 'requestBidClaimDecrypt',
  args: [BigInt(roundId)],
});
await publicClient.waitForTransactionReceipt({ hash: reqDecryptTx });
console.log(`[E2E] Bidder requested claim decrypt: ${reqDecryptTx}`);

const myBid = await publicClient.readContract({
  address: auctionAddr,
  abi: auctionArt.abi,
  functionName: 'getMyEncryptedBid',
  args: [BigInt(roundId)],
  account: bidder.address,
});
const qualHandle = myBid[2];
const bidDecrypted = await publicDecryptHandles(fheInstance, [qualHandle]);
const revealedQual = BigInt(bidDecrypted.clearValues[qualHandle]);
const bidProof = toHexBytes(bidDecrypted.decryptionProof);
console.log(`[E2E] KMS Decrypted bidder qualifiedAmount=${revealedQual}`);

const claimTx = await bidderWallet.writeContract({
  address: auctionAddr,
  abi: auctionArt.abi,
  functionName: 'claimAllocationOrRefund',
  args: [BigInt(roundId), revealedQual, bidProof],
});
await publicClient.waitForTransactionReceipt({ hash: claimTx });
console.log(`[E2E] Bidder claimed allocation & unused refund: ${claimTx}`);

// 9. Creator withdraws unsold 20,000 mAURA
const withdrawTx = await creatorWallet.writeContract({
  address: auctionAddr,
  abi: auctionArt.abi,
  functionName: 'withdrawUnsold',
  args: [BigInt(roundId)],
});
await publicClient.waitForTransactionReceipt({ hash: withdrawTx });
console.log(`[E2E] Creator withdrew 20,000 unsold mAURA: ${withdrawTx}`);

// 10. Save full E2E proof into deployments/bsc-testnet-97.json
dep.liveE2ERound = {
  roundId,
  uniformEscrow: true,
  bidder: bidder.address,
  revealedMaxBidPrice: revealedMaxPrice.toString(),
  revealedQualifiedDemand: revealedDemand.toString(),
  bidderAllocatedTokens: revealedQual.toString(),
  creatorUnsoldWithdrawn: '20000',
  completedAt: new Date().toISOString(),
  txs: {
    createRound: `https://testnet.bscscan.com/tx/${createRoundTx}`,
    submitEncryptedBid: `https://testnet.bscscan.com/tx/${submitBidTx}`,
    closeRound: `https://testnet.bscscan.com/tx/${closeTx}`,
    finalizeSettlement: `https://testnet.bscscan.com/tx/${settleTx}`,
    requestBidClaimDecrypt: `https://testnet.bscscan.com/tx/${reqDecryptTx}`,
    claimAllocationOrRefund: `https://testnet.bscscan.com/tx/${claimTx}`,
    withdrawUnsold: `https://testnet.bscscan.com/tx/${withdrawTx}`,
  },
};
fs.writeFileSync(DEP_PATH, JSON.stringify(dep, null, 2));
console.log('[E2E COMPLETE] Saved liveE2ERound to deployments/bsc-testnet-97.json');
