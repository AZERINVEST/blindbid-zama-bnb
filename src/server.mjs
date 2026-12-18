import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BlindBidEngine } from './fheSimulator.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const PORT = Number(process.env.PORT || 3095);
const INDEX_HTML = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf-8');

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self' 'unsafe-inline'; connect-src 'self';",
};

const KNOWN_ERRORS = new Set([
  'RoundNotFound',
  'RoundAlreadyClosed',
  'RoundStillOpen',
  'BidAlreadySubmitted',
  'CreatorCannotBid',
  'RoundCapacityReached',
  'NoBidFound',
  'InvalidParameters',
  'InvalidRoundId',
  'InvalidJsonBody',
  'PayloadTooLarge',
]);

export function createApp() {
  const engine = new BlindBidEngine();
  const rateBuckets = new Map(); // ip -> { count, resetAt }

  let activeDemoRound = engine.createRound({
    creator: '0x71C0...A94E',
    title: 'BNB Ecosystem Launchpad — Confidential OTC Batch #1',
    totalSupply: 50000,
    minPrice: 100,
    durationSeconds: 3600,
  });

  function checkRateLimit(req) {
    const ip = String(req.socket?.remoteAddress || 'unknown');
    const now = Date.now();
    const entry = rateBuckets.get(ip);
    if (!entry || now > entry.resetAt) {
      if (rateBuckets.size > 500) rateBuckets.clear();
      rateBuckets.set(ip, { count: 1, resetAt: now + 60_000 });
      return true;
    }
    entry.count += 1;
    return entry.count <= 90;
  }

  function sendJson(res, status, data) {
    res.writeHead(status, {
      ...SECURITY_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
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

  return http.createServer(async (req, res) => {
    try {
      if (!checkRateLimit(req)) {
        return sendJson(res, 429, { ok: false, error: 'RateLimitExceeded' });
      }

      // Parse URL against fixed localhost base so malformed Host headers NEVER throw uncaught exceptions
      const url = new URL(req.url || '/', 'http://localhost');
      const pathname = url.pathname;

      if (pathname === '/api/health' && req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          service: 'blindbid-zama-bnb',
          version: '1.1.0',
          chain: 'BSC Testnet (Chain ID 97)',
          fheLibrary: '@fhevm/solidity@0.14.9 (ZamaBscConfig)',
          mode: 'local-simulation-mirror',
          activeRoundId: activeDemoRound.roundId,
          activeRounds: engine.rounds.size,
          timestamp: new Date().toISOString(),
        });
      }

      if (pathname === '/api/demo-state' && req.method === 'GET') {
        const r = engine.rounds.get(activeDemoRound.roundId);
        return sendJson(res, 200, {
          ok: true,
          round: r
            ? {
                roundId: r.roundId,
                creator: r.creator,
                title: r.title,
                totalSupply: r.totalSupply.toString(),
                minPrice: r.minPrice.toString(),
                bidCount: r.bids.size,
                closed: r.closed,
              }
            : null,
        });
      }

      if (pathname === '/api/demo-reset' && req.method === 'POST') {
        activeDemoRound = engine.createRound({
          creator: '0x71C0...A94E',
          title: `BNB Confidential Launchpad — Batch #${engine.nextRoundId}`,
          totalSupply: 50000,
          minPrice: 100,
          durationSeconds: 3600,
        });
        const b1 = engine.submitEncryptedBid({ roundId: activeDemoRound.roundId, bidder: '0xWhale...991A', amount: 35000, maxPrice: 145 });
        const b2 = engine.submitEncryptedBid({ roundId: activeDemoRound.roundId, bidder: '0xBuilder...44B2', amount: 22000, maxPrice: 125 });
        const b3 = engine.submitEncryptedBid({ roundId: activeDemoRound.roundId, bidder: '0xLowBall...10C3', amount: 18000, maxPrice: 80 });
        const aclAttack = engine.inspectBid({ roundId: activeDemoRound.roundId, targetBidder: '0xWhale...991A', caller: '0xBuilder...44B2' });
        const selfInspect = engine.inspectBid({ roundId: activeDemoRound.roundId, targetBidder: '0xWhale...991A', caller: '0xWhale...991A' });
        return sendJson(res, 200, {
          ok: true,
          round: activeDemoRound,
          bids: [b1, b2, b3],
          aclAttack,
          selfInspect,
        });
      }

      if (pathname === '/api/bid' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const roundId = parseRoundId(body.roundId);
        const result = engine.submitEncryptedBid({
          roundId,
          bidder: String(body.bidder || '').slice(0, 42),
          amount: body.amount,
          maxPrice: body.maxPrice,
        });
        return sendJson(res, 200, { ok: true, bid: result });
      }

      if (pathname === '/api/inspect' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const roundId = parseRoundId(body.roundId);
        const result = engine.inspectBid({
          roundId,
          targetBidder: String(body.targetBidder || '').slice(0, 42),
          caller: String(body.caller || '').slice(0, 42),
        });
        return sendJson(res, 200, { ok: true, inspection: result });
      }

      if (pathname === '/api/close' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const roundId = parseRoundId(body.roundId);
        const result = engine.closeRound({
          roundId,
          forceDemoClose: true,
        });
        return sendJson(res, 200, { ok: true, settlement: result });
      }

      if (pathname === '/api/proof' && req.method === 'GET') {
        return sendJson(res, 200, {
          project: 'BlindBid — Confidential Sealed-Bid Launchpad (Zama FHE)',
          version: '1.1.0',
          hackathon: 'BNB Chain Privacy Hackathon — Zama Track ($10,000 cUSDT)',
          targetNetwork: 'BNB Smart Chain Testnet (Chain ID 97)',
          contractSource: 'contracts/BlindBidAuction.sol',
          fheVersion: '@fhevm/solidity@0.14.9 (inherits ZamaBscConfig)',
          invariantsVerified: [
            'Inherits ZamaBscConfig for BSC Testnet (97) FHE coprocessor & ACL configuration',
            'Single sealed bid per bidder per round (blocks demand double-counting & stale highestPrice)',
            'Creator self-bidding blocked (CreatorCannotBid)',
            'Homomorphic floor-price + supply-cap filter (FHE.ge + FHE.le + FHE.and) prevents uint64 wraparound griefing',
            'closeRound() enforces closeTime and calls FHE.makePubliclyDecryptable() ONLY on aggregate clearing handles',
            'finalizeSettlement() verifies KMS signatures via FHE.checkSignatures()',
          ],
          honestDisclosure: {
            interactiveDemoMode: 'LOCAL SIMULATION MIRROR — interactive #DEMO executes deterministic JS mirror of BlindBidAuction.sol invariants for zero-gas judge testing. Bidder addresses in #DEMO are unauthenticated mock labels.',
            onChainStatus: 'BlindBidAuction.sol v1.1.0 hardened for BSC Testnet (97); live deployment & BscScan tx proof queued prior to final HackQuest submission.',
          },
        });
      }

      if ((pathname === '/' || pathname === '/proof') && req.method === 'GET') {
        res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(INDEX_HTML);
      }

      return sendJson(res, 404, { ok: false, error: 'NotFound' });
    } catch (err) {
      const code = safeErrorCode(err);
      const status = code === 'PayloadTooLarge' ? 413 : code === 'RoundNotFound' ? 404 : 400;
      return sendJson(res, status, { ok: false, error: code });
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createApp();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[BlindBid v1.1.0] Running on http://0.0.0.0:${PORT}`);
  });
}
