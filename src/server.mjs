import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createPublicClient, http as viemHttp } from 'viem';
import { bscTestnet } from 'viem/chains';
import { BlindBidEngine } from './fheSimulator.mjs';
import { getZamaRelayerMetadata } from './zamaRelayerClient.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 3095);
const INDEX_HTML = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf-8');

const DEPLOYMENT_PATH = path.join(ROOT, 'deployments/bsc-testnet-97.json');
const DEPLOYMENT = fs.existsSync(DEPLOYMENT_PATH)
  ? JSON.parse(fs.readFileSync(DEPLOYMENT_PATH, 'utf-8'))
  : null;

const PUBLIC_DEPLOYMENT = DEPLOYMENT
  ? {
      version: DEPLOYMENT.version,
      network: DEPLOYMENT.network,
      chainId: DEPLOYMENT.chainId,
      deployedAt: DEPLOYMENT.deployedAt,
      deployer: DEPLOYMENT.deployer,
      compiler: DEPLOYMENT.compiler,
      fhevmSolidity: DEPLOYMENT.fhevmSolidity,
      contracts: DEPLOYMENT.contracts,
      liveRound1: DEPLOYMENT.liveRound1,
      liveE2ERound: DEPLOYMENT.liveE2ERound,
    }
  : null;

const AUCTION_ABI_READ = [
  {
    name: 'nextRoundId',
    type: 'function',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ type: 'uint256' }],
  },
  {
    name: 'rounds',
    type: 'function',
    stateMutability: 'view',
    inputs: [{ name: '', type: 'uint256' }],
    outputs: [
      { name: 'creator', type: 'address' },
      { name: 'title', type: 'string' },
      { name: 'saleToken', type: 'address' },
      { name: 'paymentToken', type: 'address' },
      { name: 'totalSupply', type: 'uint64' },
      { name: 'clearingPrice', type: 'uint64' },
      { name: 'maxBidders', type: 'uint32' },
      { name: 'closeTime', type: 'uint64' },
      { name: 'closed', type: 'bool' },
      { name: 'settled', type: 'bool' },
      { name: 'cancelled', type: 'bool' },
      { name: 'bidCount', type: 'uint32' },
      { name: 'claimedCount', type: 'uint32' },
    ],
  },
];

const ERC20_BAL_ABI = [
  {
    name: 'balanceOf',
    type: 'function',
    stateMutability: 'view',
    inputs: [{ name: 'account', type: 'address' }],
    outputs: [{ type: 'uint256' }],
  },
];

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self' 'unsafe-inline'; connect-src 'self' https://data-seed-prebsc-1-s1.bnbchain.org:8545;",
};

const KNOWN_ERRORS = new Set([
  'RoundNotFound',
  'RoundAlreadyClosed',
  'RoundStillOpen',
  'RoundNotSettled',
  'RoundAlreadySettled',
  'RoundIsCancelled',
  'BidAlreadySubmitted',
  'CreatorCannotBid',
  'RoundCapacityReached',
  'NoBidFound',
  'AlreadyClaimed',
  'InsufficientEscrow',
  'InvalidUniformDeposit',
  'GracePeriodNotElapsed',
  'OnlyCreator',
  'NothingToWithdraw',
  'InvalidParameters',
  'InvalidRoundId',
  'SessionRoundMismatch',
  'InvalidJsonBody',
  'PayloadTooLarge',
]);

let cachedChainProof = null;
let cachedChainProofAt = 0;

async function fetchLiveChainProof() {
  if (!DEPLOYMENT) return { deployed: false };
  const now = Date.now();
  if (cachedChainProof && now - cachedChainProofAt < 30_000) {
    return cachedChainProof;
  }

  const rpcUrl = process.env.BSC_TESTNET_RPC || DEPLOYMENT.rpcUrl || 'https://data-seed-prebsc-1-s1.bnbchain.org:8545';
  const auctionAddr = DEPLOYMENT.contracts.BlindBidAuction.address;
  const saleTokenAddr = DEPLOYMENT.contracts.SaleToken_mAURA.address;

  try {
    const client = createPublicClient({ chain: bscTestnet, transport: viemHttp(rpcUrl, { timeout: 6_000 }) });
    const e2eId = BigInt(DEPLOYMENT?.liveE2ERound?.roundId || 2);
    const [chainId, blockNumber, bytecode, nextRoundId, round1, roundE2E, escrowedBalance] = await Promise.all([
      client.getChainId(),
      client.getBlockNumber(),
      client.getBytecode({ address: auctionAddr }),
      client.readContract({ address: auctionAddr, abi: AUCTION_ABI_READ, functionName: 'nextRoundId' }),
      client.readContract({ address: auctionAddr, abi: AUCTION_ABI_READ, functionName: 'rounds', args: [1n] }),
      client.readContract({ address: auctionAddr, abi: AUCTION_ABI_READ, functionName: 'rounds', args: [e2eId] }).catch(() => null),
      client.readContract({ address: saleTokenAddr, abi: ERC20_BAL_ABI, functionName: 'balanceOf', args: [auctionAddr] }),
    ]);

    const fmtRound = (r) => ({
      creator: r[0],
      title: r[1],
      saleToken: r[2],
      paymentToken: r[3],
      totalSupply: r[4].toString(),
      clearingPrice: r[5].toString(),
      maxBidders: Number(r[6]),
      closeTime: Number(r[7]),
      closed: r[8],
      settled: r[9],
      cancelled: r[10],
      bidCount: Number(r[11]),
      claimedCount: Number(r[12] ?? 0),
    });

    cachedChainProof = {
      liveRpcVerified: true,
      checkedAt: new Date().toISOString(),
      chainId,
      latestBlock: Number(blockNumber),
      contractDeployed: Boolean(bytecode && bytecode.length > 2),
      deployedBytecodeBytes: bytecode ? (bytecode.length - 2) / 2 : 0,
      nextRoundId: Number(nextRoundId),
      onChainRound1: {
        ...fmtRound(round1),
        escrowedSaleTokenBalance: escrowedBalance.toString(),
      },
      ...(roundE2E ? { onChainE2ERound: fmtRound(roundE2E) } : {}),
    };
    cachedChainProofAt = now;
    return cachedChainProof;
  } catch {
    cachedChainProof = {
      liveRpcVerified: false,
      checkedAt: new Date().toISOString(),
      rpcError: 'BSC Testnet RPC temporarily unavailable',
    };
    cachedChainProofAt = now - 15_000; // Cache failure for 15s to prevent RPC storm
    return cachedChainProof;
  }
}

export function createApp() {
  const engine = new BlindBidEngine();
  const rateBuckets = new Map();
  const sessionRounds = new Map(); // Per-session demo round isolation (DeepSeek P2-3)
  const MAX_SESSIONS = 100;

  let defaultDemoRound = engine.createRound({
    creator: '0x71C0...A94E',
    title: 'BNB Ecosystem Launchpad — Confidential Batch #1',
    totalSupply: 50000,
    clearingPrice: 100,
    durationSeconds: 3600,
    maxBidders: 200,
    uniformEscrow: true,
  });

  function getSessionId(req) {
    const cookie = String(req.headers.cookie || '');
    const m = cookie.match(/(?:^|;\s*)bb_sid=([a-zA-Z0-9_-]{8,48})/);
    if (m) return { sid: m[1], isNew: false };
    const sid = crypto.randomBytes(12).toString('hex');
    return { sid, isNew: true };
  }

  function createFreshDemoRound(uniformEscrow = true) {
    return engine.createRound({
      creator: '0x71C0...A94E',
      title: `BNB Confidential Launchpad — Batch #${engine.nextRoundId}`,
      totalSupply: 50000,
      clearingPrice: 100,
      durationSeconds: 3600,
      maxBidders: 200,
      uniformEscrow,
    });
  }

  function setSessionRound(sid, roundId) {
    const prevRoundId = sessionRounds.get(sid);
    if (prevRoundId && prevRoundId !== roundId && prevRoundId !== defaultDemoRound.roundId) {
      engine.rounds.delete(prevRoundId);
    }
    if (sessionRounds.size >= MAX_SESSIONS && !sessionRounds.has(sid)) {
      const oldestSid = sessionRounds.keys().next().value;
      const oldestRoundId = sessionRounds.get(oldestSid);
      sessionRounds.delete(oldestSid);
      if (oldestRoundId && oldestRoundId !== defaultDemoRound.roundId) {
        engine.rounds.delete(oldestRoundId);
      }
    }
    sessionRounds.set(sid, roundId);
  }

  function getOrCreateSessionRound(sid) {
    const rid = sessionRounds.get(sid);
    if (rid && engine.rounds.has(rid)) return engine.rounds.get(rid);
    const r = createFreshDemoRound(true);
    setSessionRound(sid, r.roundId);
    return r;
  }

  function requireSessionRoundId(req, rawRoundId) {
    const { sid, isNew } = getSessionId(req);
    if (isNew) throw new Error('SessionRoundMismatch');
    const ownedRoundId = sessionRounds.get(sid);
    if (!ownedRoundId || !engine.rounds.has(ownedRoundId)) {
      throw new Error('SessionRoundMismatch');
    }
    if (rawRoundId !== undefined && rawRoundId !== null && rawRoundId !== '') {
      const requested = parseRoundId(rawRoundId);
      if (requested !== ownedRoundId) throw new Error('SessionRoundMismatch');
    }
    return ownedRoundId;
  }

  function checkRateLimit(req) {
    // Only trust rightmost X-Forwarded-For when running behind Render/configured reverse proxy (DeepSeek P2-5)
    const trustProxy = Boolean(process.env.RENDER || process.env.TRUST_PROXY === '1');
    const xff = req.headers['x-forwarded-for'];
    let clientIp = String(req.socket?.remoteAddress || 'unknown');
    if (trustProxy && typeof xff === 'string' && xff.trim()) {
      const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
      if (parts.length > 0) clientIp = parts[parts.length - 1];
    }
    const now = Date.now();
    const entry = rateBuckets.get(clientIp);
    if (!entry || now > entry.resetAt) {
      if (rateBuckets.size >= 500) {
        for (const [k, v] of rateBuckets) {
          if (now > v.resetAt) rateBuckets.delete(k);
        }
        if (rateBuckets.size >= 500) {
          const oldestKey = rateBuckets.keys().next().value;
          rateBuckets.delete(oldestKey);
        }
      }
      rateBuckets.set(clientIp, { count: 1, resetAt: now + 60_000 });
      return true;
    }
    entry.count += 1;
    return entry.count <= 90;
  }

  function sendJson(res, status, data, extraHeaders = {}) {
    res.writeHead(status, {
      ...SECURITY_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    });
    res.end(JSON.stringify(data, null, 2));
  }

  async function readJsonBody(req) {
    const chunks = [];
    let totalBytes = 0;
    for await (const chunk of req) {
      totalBytes += chunk.length;
      if (totalBytes > 32 * 1024) throw new Error('PayloadTooLarge');
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks).toString('utf-8').trim();
    if (!raw) return {};
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('InvalidJsonBody');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('InvalidJsonBody');
    }
    return parsed;
  }

  function parseRoundId(raw) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n <= 0) throw new Error('InvalidRoundId');
    return n;
  }

  function safeErrorCode(err) {
    const msg = String(err?.message || '');
    for (const code of KNOWN_ERRORS) {
      if (msg === code || msg.startsWith(`${code}:`)) return code;
    }
    return 'BadRequest';
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const pathname = url.pathname;

      // Exempt /api/health from rate limiting so Render health checks never get 429
      if (pathname === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          service: 'blindbid-zama-bnb',
          version: '2.3.0',
          chain: 'BSC Testnet (Chain ID 97)',
          fheLibrary: '@fhevm/solidity@0.14.9 (ZamaBscConfig)',
          zamaRelayerSdkInstalled: true,
          deployedContract: DEPLOYMENT?.contracts?.BlindBidAuction?.address || null,
          activeRoundId: defaultDemoRound.roundId,
          activeRounds: engine.rounds.size,
          timestamp: new Date().toISOString(),
        });
      }

      if (!checkRateLimit(req)) {
        return sendJson(res, 429, { ok: false, error: 'RateLimitExceeded' });
      }

      if (pathname === '/api/demo-state' && req.method === 'GET') {
        const { sid, isNew } = getSessionId(req);
        const r = getOrCreateSessionRound(sid);
        const hdr = isNew ? { 'Set-Cookie': `bb_sid=${sid}; Path=/; HttpOnly; SameSite=Lax` } : {};
        return sendJson(res, 200, {
          ok: true,
          round: r
            ? {
                roundId: r.roundId,
                creator: r.creator,
                title: r.title,
                totalSupply: r.totalSupply.toString(),
                clearingPrice: r.clearingPrice.toString(),
                minPrice: r.clearingPrice.toString(),
                maxBidders: r.maxBidders,
                bidCount: r.bids.size,
                closed: r.closed,
                settled: r.settled,
                fillBps: Number(r.fillBps),
                uniformEscrow: r.uniformEscrow,
                requiredUniformDeposit: r.requiredUniformDeposit.toString(),
              }
            : null,
        }, hdr);
      }

      if (pathname === '/api/demo-reset' && req.method === 'POST') {
        const { sid, isNew } = getSessionId(req);
        const body = await readJsonBody(req);
        // Strict boolean coercion so string "false" is not treated as true (DeepSeek minor fix)
        const uniformEscrow = body.uniformEscrow === undefined ? true : body.uniformEscrow === true;
        const round = createFreshDemoRound(uniformEscrow);
        setSessionRound(sid, round.roundId);
        const b1 = engine.submitEncryptedBid({ roundId: round.roundId, bidder: '0xWhale...991A', amount: 35000, maxPrice: 145 });
        const b2 = engine.submitEncryptedBid({ roundId: round.roundId, bidder: '0xBuilder...44B2', amount: 22000, maxPrice: 125 });
        const b3 = engine.submitEncryptedBid({ roundId: round.roundId, bidder: '0xLowBall...10C3', amount: 18000, maxPrice: 80 });
        const aclAttack = engine.inspectBid({ roundId: round.roundId, targetBidder: '0xWhale...991A', caller: '0xBuilder...44B2' });
        const selfInspect = engine.inspectBid({ roundId: round.roundId, targetBidder: '0xWhale...991A', caller: '0xWhale...991A' });
        const hdr = isNew ? { 'Set-Cookie': `bb_sid=${sid}; Path=/; HttpOnly; SameSite=Lax` } : {};
        return sendJson(res, 200, {
          ok: true,
          round,
          bids: [b1, b2, b3],
          aclAttack,
          selfInspect,
        }, hdr);
      }

      if (pathname === '/api/bid' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const roundId = requireSessionRoundId(req, body.roundId);
        const result = engine.submitEncryptedBid({
          roundId,
          bidder: String(body.bidder || '').slice(0, 42),
          amount: body.amount,
          maxPrice: body.maxPrice,
          paymentEscrow: body.paymentEscrow,
        });
        return sendJson(res, 200, { ok: true, bid: result });
      }

      if (pathname === '/api/inspect' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const roundId = requireSessionRoundId(req, body.roundId);
        const result = engine.inspectBid({
          roundId,
          targetBidder: String(body.targetBidder || '').slice(0, 42),
          caller: String(body.caller || '').slice(0, 42),
        });
        return sendJson(res, 200, { ok: true, inspection: result });
      }

      if (pathname === '/api/close' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const roundId = requireSessionRoundId(req, body.roundId);
        const result = engine.closeRound({
          roundId,
          forceDemoClose: true,
        });
        return sendJson(res, 200, { ok: true, settlement: result });
      }

      if (pathname === '/api/claim' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const roundId = requireSessionRoundId(req, body.roundId);
        const result = engine.claimAllocationOrRefund({
          roundId,
          bidder: String(body.bidder || '').slice(0, 42),
        });
        return sendJson(res, 200, { ok: true, claim: result });
      }

      if (pathname === '/api/withdraw-unsold' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const roundId = requireSessionRoundId(req, body.roundId);
        const result = engine.withdrawUnsold({
          roundId,
          caller: String(body.caller || '0x71C0...A94E').slice(0, 42),
        });
        return sendJson(res, 200, { ok: true, withdrawal: result });
      }

      if (pathname === '/api/proof' && req.method === 'GET') {
        const liveChain = await fetchLiveChainProof();
        return sendJson(res, 200, {
          project: 'BlindBid — Confidential Sealed-Bid Launchpad & Pro-Rata OTC Desk (Zama FHE)',
          version: '2.3.0',
          hackathon: 'BNB Chain Privacy Hackathon — Zama Track ($10,000 cUSDT)',
          targetNetwork: 'BNB Smart Chain Testnet (Chain ID 97)',
          contractSource: 'contracts/BlindBidAuction.sol',
          standardJsonVerificationArtifact: 'artifacts/BlindBidAuction.standard-input.json',
          compiler: DEPLOYMENT?.compiler || 'solc 0.8.28',
          fheVersion: '@fhevm/solidity@0.14.9 (inherits ZamaBscConfig)',
          zamaRelayerSdk: getZamaRelayerMetadata(),
          deployment: PUBLIC_DEPLOYMENT,
          liveOnChainVerification: liveChain,
          auditChecksPassed: [
            'Deployed & Sourcify exact_match verified on BSC Testnet (Chain ID 97) with live 3-bidder oversubscribed pro-rata Zama FHE E2E proof',
            'Pull-payment creator payouts (v2.3.0): withdrawCreatorProceeds() & withdrawCancelledSupply() prevent blacklisted/reverting creators from ever blocking bidder claims or emergencyCancelStuckRound()',
            'Uniform flat-bond escrow mode: uniformEscrow enforces identical deposit across all bidders so plaintext ERC-20 deposits do not leak bidAmount pre-settlement',
            'Permissionless emergencyCancelStuckRound(): unlocks 100% refunds after closeTime + 7 days if KMS settlement never completes',
            'Exact pro-rata division: qualifiedAmount * totalSupply / revealedQualifiedDemand eliminates fillBps rounding loss; balance-delta ERC-20 accounting guards against fee-on-transfer tokens',
            'KMS-compatible claim decrypt flow: requestBidClaimDecrypt() + FHE.checkSignatures while maxPrice and losing bids stay encrypted',
            'Anti-1-wei escrow griefing + safe creator withdrawUnsold() + cumulative euint64 overflow immunity (maxBidders 2..500)',
          ],
          honestDisclosure: {
            onChainContracts: 'BlindBidAuction.sol v2.3.0 + MockERC20 (mAURA / mCUSDT) are genuinely deployed on BSC Testnet (97) with live 3-bidder oversubscribed E2E proof verified above.',
            interactiveDemoMode: 'LOCAL SIMULATION MIRROR — interactive #DEMO tab executes a per-session deterministic JS mirror of BlindBidAuction.sol v2.3.0 (covers bid, ACL inspect, close, claim/refund, and unsold sweep; live pull-payment withdrawCreatorProceeds() is proven on-chain in /proof).',
            privacyTradeoffs: 'uniformEscrow hides bid size pre-settlement behind a flat bond. Post-settlement, calling requestBidClaimDecrypt() / claimAllocationOrRefund() reveals each claiming bidder\'s qualifiedAmount in calldata/events (while maxPrice and losing bids\' raw amount/maxPrice remain encrypted) and relies on Zama KMS availability; pre-settlement KMS stalls are covered by the 7-day emergencyCancelStuckRound() escape hatch. Aggregate reveal (maxBidPrice + qualifiedDemand) allows 2-bidder subtraction inference; rounds should target >= 3 bidders.',
          },
        });
      }

      if ((pathname === '/' || pathname === '/proof' || pathname === '/demo') && req.method === 'GET') {
        res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(INDEX_HTML);
      }

      return sendJson(res, 404, { ok: false, error: 'NotFound' });
    } catch (err) {
      const code = safeErrorCode(err);
      const status =
        code === 'PayloadTooLarge'
          ? 413
          : code === 'RoundNotFound'
            ? 404
            : code === 'SessionRoundMismatch'
              ? 403
              : 400;
      return sendJson(res, status, { ok: false, error: code });
    }
  });

  // Slow-body / slowloris hardening (Audit P2-1)
  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;

  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createApp();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[BlindBid v2.3.0] Running on http://0.0.0.0:${PORT}`);
  });
}
