import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BlindBidEngine } from './fheSimulator.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const PORT = Number(process.env.PORT || 3095);

const engine = new BlindBidEngine();

function seedDemoRound() {
  const r = engine.createRound({
    creator: '0x71C0...A94E',
    title: 'BNB Ecosystem Launchpad — Confidential OTC Batch #1',
    totalSupply: 50000,
    minPrice: 100,
    durationSeconds: 3600,
  });
  return r;
}

const initialRound = seedDemoRound();

function sendJson(res, status, data) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 64 * 1024) throw new Error('Payload too large');
  }
  return raw ? JSON.parse(raw) : {};
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  try {
    if (pathname === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        service: 'blindbid-zama-bnb',
        chain: 'BSC Testnet (Chain ID 97)',
        fheLibrary: '@fhevm/solidity@0.13.4',
        mode: 'local-fhe-mirror-and-contract-proof',
        activeRounds: engine.rounds.size,
        timestamp: new Date().toISOString(),
      });
    }

    if (pathname === '/api/demo-reset' && req.method === 'POST') {
      const r = engine.createRound({
        creator: '0x71C0...A94E',
        title: `BNB Confidential Launchpad — Batch #${engine.nextRoundId}`,
        totalSupply: 50000,
        minPrice: 100,
        durationSeconds: 3600,
      });
      const b1 = engine.submitEncryptedBid({ roundId: r.roundId, bidder: '0xWhale...991A', amount: 35000, maxPrice: 145 });
      const b2 = engine.submitEncryptedBid({ roundId: r.roundId, bidder: '0xBuilder...44B2', amount: 22000, maxPrice: 125 });
      const b3 = engine.submitEncryptedBid({ roundId: r.roundId, bidder: '0xLowBall...10C3', amount: 18000, maxPrice: 80 });
      const aclAttack = engine.inspectBid({ roundId: r.roundId, targetBidder: '0xWhale...991A', caller: '0xBuilder...44B2' });
      const selfInspect = engine.inspectBid({ roundId: r.roundId, targetBidder: '0xWhale...991A', caller: '0xWhale...991A' });
      return sendJson(res, 200, {
        ok: true,
        round: r,
        bids: [b1, b2, b3],
        aclAttack,
        selfInspect,
      });
    }

    if (pathname === '/api/bid' && req.method === 'POST') {
      const body = await readBody(req);
      const result = engine.submitEncryptedBid({
        roundId: Number(body.roundId || initialRound.roundId),
        bidder: String(body.bidder || '0xBidder...DEMO').slice(0, 42),
        amount: Number(body.amount),
        maxPrice: Number(body.maxPrice),
      });
      return sendJson(res, 200, { ok: true, bid: result });
    }

    if (pathname === '/api/inspect' && req.method === 'POST') {
      const body = await readBody(req);
      const result = engine.inspectBid({
        roundId: Number(body.roundId || initialRound.roundId),
        targetBidder: String(body.targetBidder || ''),
        caller: String(body.caller || ''),
      });
      return sendJson(res, 200, { ok: true, inspection: result });
    }

    if (pathname === '/api/close' && req.method === 'POST') {
      const body = await readBody(req);
      const result = engine.closeRound({
        roundId: Number(body.roundId || initialRound.roundId),
        caller: String(body.caller || '0x71C0...A94E'),
      });
      return sendJson(res, 200, { ok: true, settlement: result });
    }

    if (pathname === '/api/proof' && req.method === 'GET') {
      return sendJson(res, 200, {
        project: 'BlindBid — Confidential Sealed-Bid Launchpad (Zama FHE)',
        hackathon: 'BNB Chain Privacy Hackathon — Zama Track ($10,000 cUSDT)',
        targetNetwork: 'BNB Smart Chain Testnet (Chain ID 97)',
        contractSource: 'contracts/BlindBidAuction.sol',
        fheVersion: '@fhevm/solidity@0.13.4',
        invariantsVerified: [
          'Homomorphic floor-price filtering via FHE.ge + FHE.select (sub-floor bids contribute 0 without leaking price)',
          'Homomorphic highest-price & aggregate-demand tracking via FHE.gt + FHE.add',
          'Strict per-bidder ciphertext ACL via FHE.allowThis + FHE.allow(handle, msg.sender)',
          'Losing bids remain permanently encrypted after closeRound()',
        ],
        honestDisclosure: {
          localDemoSimulator: 'Interactive #DEMO runs deterministic JS mirror of BlindBidAuction.sol invariants for instant judge testing without wallet gas.',
          onChainStatus: 'BlindBidAuction.sol ready for BSC Testnet (97) deployment & BscScan verification before final HackQuest submission.',
        },
      });
    }

    // Serve SPA index.html for / and /proof
    if (pathname === '/' || pathname === '/proof') {
      const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf-8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err?.message || 'Request failed' });
  }
});

server.listen(PORT, () => {
  console.log(`[BlindBid] Running on http://localhost:${PORT}`);
});
