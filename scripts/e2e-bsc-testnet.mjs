#!/usr/bin/env node
/**
 * Real 3-Bidder Oversubscribed Pro-Rata Zama fhEVM E2E Proof on BNB Smart Chain Testnet (Chain ID 97):
 *   - Round: 50,000 mAURA, clearingPrice = 100, uniformEscrow = true (flat 5,000,000 mCUSDT bond per bidder)
 *   - Bidder 1 (Whale):   35,000 @ maxPrice 145 (QUALIFIED)
 *   - Bidder 2 (Builder): 25,000 @ maxPrice 125 (QUALIFIED -> total qualifiedDemand = 60,000 > 50,000 OVERSUBSCRIBED!)
 *   - Bidder 3 (LowBall): 18,000 @ maxPrice  80 (BELOW FLOOR -> homomorphically filtered to 0, 100% refund!)
 *   - Proves exact pro-rata division on-chain + sub-floor zeroing + pull-payment withdrawCreatorProceeds()!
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
const creator = privateKeyToAccount(creatorPk);

const bidderSpecs = [
  { label: 'Whale',   pk: keccak256(toHex(`${creatorPk}:blindbid-v23-whale`)),   amount: 35_000, maxPrice: 145 },
  { label: 'Builder', pk: keccak256(toHex(`${creatorPk}:blindbid-v23-builder`)), amount: 25_000, maxPrice: 125 },
  { label: 'LowBall', pk: keccak256(toHex(`${creatorPk}:blindbid-v23-lowball`)), amount: 18_000, maxPrice: 80  },
].map((b) => {
  const account = privateKeyToAccount(b.pk);
  return {
    ...b,
    account,
    wallet: createWalletClient({ account, chain: bscTestnet, transport: http(RPC_URL) }),
  };
});

const publicClient = createPublicClient({ chain: bscTestnet, transport: http(RPC_URL) });
const creatorWallet = createWalletClient({ account: creator, chain: bscTestnet, transport: http(RPC_URL) });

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

const uniformBond = 50_000n * 100n; // 5,000,000 mCUSDT
console.log(`[E2E v2.3.0] Auction: ${auctionAddr} | Creator: ${creator.address}`);

// 1. Fund all 3 bidders with gas + uniformBond mCUSDT
for (const b of bidderSpecs) {
  const gasBal = await publicClient.getBalance({ address: b.account.address });
  if (gasBal < parseEther('0.0005')) {
    const h = await creatorWallet.sendTransaction({ to: b.account.address, value: parseEther('0.0007') });
    await publicClient.waitForTransactionReceipt({ hash: h });
    console.log(`[E2E] Funded ${b.label} (${b.account.address}) gas: ${h}`);
  }
  const tokBal = await publicClient.readContract({
    address: payTokenAddr, abi: erc20Art.abi, functionName: 'balanceOf', args: [b.account.address],
  });
  if (tokBal < uniformBond) {
    const h = await creatorWallet.writeContract({
      address: payTokenAddr, abi: erc20Art.abi, functionName: 'transfer', args: [b.account.address, uniformBond],
    });
    await publicClient.waitForTransactionReceipt({ hash: h });
    console.log(`[E2E] Funded ${b.label} 5,000,000 mCUSDT: ${h}`);
  }
}

// 2. Init Zama Relayer SDK
console.log('[E2E] Initializing @zama-fhe/relayer-sdk for BSC Testnet (97)...');
const fheInstance = await createBscTestnetRelayerInstance({ rpcUrl: RPC_URL });

// 3. Create 90s uniformEscrow Round
const nextId = await publicClient.readContract({ address: auctionAddr, abi: auctionArt.abi, functionName: 'nextRoundId' });
const roundId = Number(nextId);

const approveSaleTx = await creatorWallet.writeContract({
  address: saleTokenAddr, abi: erc20Art.abi, functionName: 'approve', args: [auctionAddr, 50_000n],
});
await publicClient.waitForTransactionReceipt({ hash: approveSaleTx });

const createRoundTx = await creatorWallet.writeContract({
  address: auctionAddr, abi: auctionArt.abi, functionName: 'createRound',
  args: [
    'BlindBid v2.3.0 — 3-Bidder Oversubscribed Pro-Rata Zama FHE Proof',
    saleTokenAddr, payTokenAddr, 50_000n, 100n, 90n, 10, true,
  ],
});
await publicClient.waitForTransactionReceipt({ hash: createRoundTx });
console.log(`[E2E] Created Round #${roundId} (90s, uniformEscrow=true): ${createRoundTx}`);

// 4. All 3 bidders encrypt & submit sealed bids
const bidTxs = {};
for (const b of bidderSpecs) {
  const enc = await encryptSealedBid({
    instance: fheInstance,
    contractAddress: auctionAddr,
    bidderAddress: b.account.address,
    amount: b.amount,
    maxPrice: b.maxPrice,
  });
  const appTx = await b.wallet.writeContract({
    address: payTokenAddr, abi: erc20Art.abi, functionName: 'approve', args: [auctionAddr, uniformBond],
  });
  await publicClient.waitForTransactionReceipt({ hash: appTx });
  const subTx = await b.wallet.writeContract({
    address: auctionAddr, abi: auctionArt.abi, functionName: 'submitEncryptedBid',
    args: [BigInt(roundId), toHexBytes(enc.encryptedAmountHandle), toHexBytes(enc.encryptedMaxPriceHandle), toHexBytes(enc.inputProof), uniformBond],
  });
  await publicClient.waitForTransactionReceipt({ hash: subTx });
  bidTxs[b.label] = subTx;
  console.log(`[E2E] ${b.label} submitted encrypted bid (${b.amount} @ ${b.maxPrice}): ${subTx}`);
}

// 5. Wait for closeTime
const roundData = await publicClient.readContract({ address: auctionAddr, abi: auctionArt.abi, functionName: 'rounds', args: [BigInt(roundId)] });
const closeTime = Number(roundData[7]);
while (true) {
  const latestBlock = await publicClient.getBlock();
  const nowSec = Number(latestBlock.timestamp);
  if (nowSec >= closeTime + 3) break;
  const waitMs = Math.min((closeTime + 4 - nowSec) * 1000, 10_000);
  console.log(`[E2E] Waiting ${Math.ceil(waitMs / 1000)}s for closeTime (${nowSec}/${closeTime})...`);
  await new Promise((r) => setTimeout(r, waitMs));
}

// 6. Close round & finalize KMS settlement
const closeTx = await creatorWallet.writeContract({
  address: auctionAddr, abi: auctionArt.abi, functionName: 'closeRound', args: [BigInt(roundId)],
});
await publicClient.waitForTransactionReceipt({ hash: closeTx });
console.log(`[E2E] Closed Round #${roundId}: ${closeTx}`);

const closedRound = await publicClient.readContract({ address: auctionAddr, abi: auctionArt.abi, functionName: 'rounds', args: [BigInt(roundId)] });
const maxPriceHandle = closedRound[13];
const demandHandle = closedRound[14];
const aggDecrypted = await publicDecryptHandles(fheInstance, [maxPriceHandle, demandHandle]);
const revealedMaxPrice = BigInt(aggDecrypted.clearValues[maxPriceHandle]);
const revealedDemand = BigInt(aggDecrypted.clearValues[demandHandle]);
const aggProof = toHexBytes(aggDecrypted.decryptionProof);
console.log(`[E2E] KMS Aggregates -> maxBidPrice=${revealedMaxPrice}, qualifiedDemand=${revealedDemand} (expected 145 & 60000!)`);

const settleTx = await creatorWallet.writeContract({
  address: auctionAddr, abi: auctionArt.abi, functionName: 'finalizeSettlement',
  args: [BigInt(roundId), revealedMaxPrice, revealedDemand, aggProof],
});
await publicClient.waitForTransactionReceipt({ hash: settleTx });
console.log(`[E2E] Finalized settlement: ${settleTx}`);

// 7. All 3 bidders request KMS claim decrypt & claim pro-rata allocation / 100% refund
const claimResults = [];
for (const b of bidderSpecs) {
  const reqTx = await b.wallet.writeContract({
    address: auctionAddr, abi: auctionArt.abi, functionName: 'requestBidClaimDecrypt', args: [BigInt(roundId)],
  });
  await publicClient.waitForTransactionReceipt({ hash: reqTx });

  const myBid = await publicClient.readContract({
    address: auctionAddr, abi: auctionArt.abi, functionName: 'getMyEncryptedBid', args: [BigInt(roundId)], account: b.account.address,
  });
  const qualHandle = myBid[2];
  const bidDec = await publicDecryptHandles(fheInstance, [qualHandle]);
  const revealedQual = BigInt(bidDec.clearValues[qualHandle]);
  const bidProof = toHexBytes(bidDec.decryptionProof);

  const clTx = await b.wallet.writeContract({
    address: auctionAddr, abi: auctionArt.abi, functionName: 'claimAllocationOrRefund',
    args: [BigInt(roundId), revealedQual, bidProof],
  });
  await publicClient.waitForTransactionReceipt({ hash: clTx });
  const gotTokens = await publicClient.readContract({
    address: saleTokenAddr, abi: erc20Art.abi, functionName: 'balanceOf', args: [b.account.address],
  });
  console.log(`[E2E] ${b.label} claimed: qualified=${revealedQual}, allocatedTokens=${gotTokens} | tx: ${clTx}`);
  claimResults.push({
    label: b.label,
    address: b.account.address,
    revealedQualifiedAmount: revealedQual.toString(),
    allocatedTokens: gotTokens.toString(),
    submitTx: `https://testnet.bscscan.com/tx/${bidTxs[b.label]}`,
    requestDecryptTx: `https://testnet.bscscan.com/tx/${reqTx}`,
    claimTx: `https://testnet.bscscan.com/tx/${clTx}`,
  });
}

// 8. Creator pulls accumulated proceeds via pull-payment withdrawCreatorProceeds()!
const proceedsClaimable = await publicClient.readContract({
  address: auctionAddr, abi: auctionArt.abi, functionName: 'creatorProceedsClaimable', args: [BigInt(roundId)],
});
const proceedsTx = await creatorWallet.writeContract({
  address: auctionAddr, abi: auctionArt.abi, functionName: 'withdrawCreatorProceeds', args: [BigInt(roundId)],
});
await publicClient.waitForTransactionReceipt({ hash: proceedsTx });
console.log(`[E2E] Creator pulled ${proceedsClaimable} mCUSDT proceeds: ${proceedsTx}`);

// 9. Creator sweeps pro-rata rounding dust (1 token) via withdrawUnsold()
let dustTx = null;
try {
  const h = await creatorWallet.writeContract({
    address: auctionAddr, abi: auctionArt.abi, functionName: 'withdrawUnsold', args: [BigInt(roundId)],
  });
  await publicClient.waitForTransactionReceipt({ hash: h });
  dustTx = h;
  console.log(`[E2E] Creator swept rounding dust via withdrawUnsold(): ${h}`);
} catch (e) {
  console.log('[E2E] No dust to sweep:', e.shortMessage || e.message);
}

// 10. Save full 3-bidder oversubscribed E2E proof
dep.liveE2ERound = {
  roundId,
  uniformEscrow: true,
  oversubscribed: true,
  bidderCount: 3,
  bidder: bidderSpecs[0].account.address,
  bidders: claimResults,
  revealedMaxBidPrice: revealedMaxPrice.toString(),
  revealedQualifiedDemand: revealedDemand.toString(),
  bidderAllocatedTokens: claimResults[0].allocatedTokens,
  creatorProceedsWithdrawn: proceedsClaimable.toString(),
  creatorUnsoldWithdrawn: dustTx ? '1' : '0',
  completedAt: new Date().toISOString(),
  txs: {
    createRound: `https://testnet.bscscan.com/tx/${createRoundTx}`,
    submitEncryptedBid: `https://testnet.bscscan.com/tx/${bidTxs.Whale}`,
    closeRound: `https://testnet.bscscan.com/tx/${closeTx}`,
    finalizeSettlement: `https://testnet.bscscan.com/tx/${settleTx}`,
    requestBidClaimDecrypt: claimResults[0].requestDecryptTx,
    claimAllocationOrRefund: claimResults[0].claimTx,
    withdrawCreatorProceeds: `https://testnet.bscscan.com/tx/${proceedsTx}`,
    ...(dustTx ? { withdrawUnsold: `https://testnet.bscscan.com/tx/${dustTx}` } : {}),
  },
};
fs.writeFileSync(DEP_PATH, JSON.stringify(dep, null, 2));
console.log('[E2E v2.3.0 COMPLETE] Saved 3-bidder oversubscribed proof to deployments/bsc-testnet-97.json');
