#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, createWalletClient, http, formatEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { bscTestnet } from 'viem/chains';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const RPC_URL = process.env.BSC_TESTNET_RPC || 'https://data-seed-prebsc-1-s1.bnbchain.org:8545';

const rawPk = process.env.BSC_DEPLOYER_PRIVATE_KEY || process.env.CLOAKAGENT_PRIVATE_KEY;
if (!rawPk) {
  console.error('Missing BSC_DEPLOYER_PRIVATE_KEY (or CLOAKAGENT_PRIVATE_KEY) in environment.');
  process.exit(1);
}
const pk = rawPk.startsWith('0x') ? rawPk : `0x${rawPk}`;

const account = privateKeyToAccount(pk);
const publicClient = createPublicClient({ chain: bscTestnet, transport: http(RPC_URL) });
const walletClient = createWalletClient({ account, chain: bscTestnet, transport: http(RPC_URL) });

const chainId = await publicClient.getChainId();
if (chainId !== 97) {
  console.error(`Expected BSC Testnet Chain ID 97, got ${chainId}`);
  process.exit(1);
}

const balance = await publicClient.getBalance({ address: account.address });
console.log(`[DEPLOY] Network: BSC Testnet (chainId=${chainId}) | Deployer: ${account.address} | Balance: ${formatEther(balance)} tBNB`);

const mockErc20Art = JSON.parse(fs.readFileSync(path.join(ROOT, 'artifacts/MockERC20.json'), 'utf8'));
const auctionArt = JSON.parse(fs.readFileSync(path.join(ROOT, 'artifacts/BlindBidAuction.json'), 'utf8'));

async function deployContract(label, artifact, args = []) {
  const hash = await walletClient.deployContract({
    abi: artifact.abi,
    bytecode: artifact.bytecode,
    args,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  console.log(`[DEPLOYED] ${label}: ${receipt.contractAddress} (tx: ${hash}, block: ${receipt.blockNumber})`);
  return { address: receipt.contractAddress, txHash: hash, blockNumber: Number(receipt.blockNumber) };
}

// 1. Deploy Testnet Launchpad Sale Token (mAURA) & Payment Token (mCUSDT)
const saleToken = await deployContract('MockERC20 (mAURA)', mockErc20Art, ['BlindBid Demo Launch Token', 'mAURA', 0, 1_000_000n]);
const paymentToken = await deployContract('MockERC20 (mCUSDT)', mockErc20Art, ['Mock Confidential USDT', 'mCUSDT', 0, 100_000_000n]);

// 2. Deploy BlindBidAuction v2.3.0 (inherits ZamaBscConfig for Chain ID 97)
const auction = await deployContract('BlindBidAuction v2.3.0', auctionArt, []);

// 3. Approve saleToken & create live Round #1 (50,000 mAURA escrowed on-chain!)
const approveHash = await walletClient.writeContract({
  address: saleToken.address,
  abi: mockErc20Art.abi,
  functionName: 'approve',
  args: [auction.address, 50_000n],
});
await publicClient.waitForTransactionReceipt({ hash: approveHash });
console.log(`[TX] Approved 50,000 mAURA for BlindBidAuction (tx: ${approveHash})`);

const createRoundHash = await walletClient.writeContract({
  address: auction.address,
  abi: auctionArt.abi,
  functionName: 'createRound',
  args: [
    'BNB Ecosystem Launchpad — Confidential Batch #1',
    saleToken.address,
    paymentToken.address,
    50_000n,
    100n,
    2_592_000n, // 30 days open window for judge verification
    200,
    true, // uniformEscrow flat-bond mode (hides bidAmount on ERC-20)
  ],
});
const createReceipt = await publicClient.waitForTransactionReceipt({ hash: createRoundHash });
console.log(`[TX] Created live Round #1 with 50,000 mAURA escrowed (tx: ${createRoundHash}, block: ${createReceipt.blockNumber})`);

const deployment = {
  version: '2.3.0',
  network: 'BNB Smart Chain Testnet',
  chainId: 97,
  rpcUrl: RPC_URL,
  deployedAt: new Date().toISOString(),
  deployer: account.address,
  compiler: auctionArt.compiler,
  fhevmSolidity: '0.14.9',
  contracts: {
    BlindBidAuction: {
      ...auction,
      bscscanUrl: `https://testnet.bscscan.com/address/${auction.address}`,
      sourcifyUrl: `https://repo.sourcify.dev/contracts/full_match/97/${auction.address}/`,
      txUrl: `https://testnet.bscscan.com/tx/${auction.txHash}`,
    },
    SaleToken_mAURA: {
      ...saleToken,
      bscscanUrl: `https://testnet.bscscan.com/address/${saleToken.address}`,
    },
    PaymentToken_mCUSDT: {
      ...paymentToken,
      bscscanUrl: `https://testnet.bscscan.com/address/${paymentToken.address}`,
    },
  },
  liveRound1: {
    roundId: 1,
    approveTxHash: approveHash,
    createRoundTxHash: createRoundHash,
    createRoundTxUrl: `https://testnet.bscscan.com/tx/${createRoundHash}`,
    blockNumber: Number(createReceipt.blockNumber),
    escrowedSaleTokens: '50000',
    clearingPrice: '100',
    maxBidders: 200,
  },
};

fs.mkdirSync(path.join(ROOT, 'deployments'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'deployments/bsc-testnet-97.json'), JSON.stringify(deployment, null, 2));
console.log('[SAVED] deployments/bsc-testnet-97.json');
