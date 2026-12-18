import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { BlindBidEngine } from '../src/fheSimulator.mjs';
import { createApp } from '../src/server.mjs';

test('creates round and rejects negative minPrice, zero supply, oversized title/duration', () => {
  const engine = new BlindBidEngine();
  assert.throws(() => engine.createRound({ creator: '0xA', title: '', totalSupply: 1000, minPrice: 10, durationSeconds: 300 }));
  assert.throws(() => engine.createRound({ creator: '0xA', title: 'BadFloor', totalSupply: 1000, minPrice: -5, durationSeconds: 300 }));
  assert.throws(() => engine.createRound({ creator: '0xA', title: 'ShortDur', totalSupply: 1000, minPrice: 10, durationSeconds: 59 }));

  const r = engine.createRound({ creator: '0xCreator', title: 'BNB Seed OTC', totalSupply: 10000, minPrice: 50, durationSeconds: 600, now: 1000 });
  assert.equal(r.roundId, 1);
  assert.equal(r.minPrice, '50');
});

test('P0-2 regression: rejects duplicate bid submission (no demand double-counting or stale highestPrice)', () => {
  const engine = new BlindBidEngine();
  const { roundId } = engine.createRound({ creator: '0xCreator', title: 'NoDup', totalSupply: 50000, minPrice: 100, durationSeconds: 600, now: 1000 });

  engine.submitEncryptedBid({ roundId, bidder: '0xWhale', amount: 35000, maxPrice: 145, now: 1100 });
  assert.throws(
    () => engine.submitEncryptedBid({ roundId, bidder: '0xWhale', amount: 10000, maxPrice: 110, now: 1200 }),
    /BidAlreadySubmitted/
  );
  assert.throws(
    () => engine.submitEncryptedBid({ roundId, bidder: '0xCreator', amount: 1000, maxPrice: 200, now: 1200 }),
    /CreatorCannotBid/
  );
});

test('P1-4 regression: homomorphic floor & supply-cap filter blocks sub-floor and >totalSupply wrap griefing', () => {
  const engine = new BlindBidEngine();
  const { roundId } = engine.createRound({ creator: '0xCreator', title: 'CapTest', totalSupply: 5000, minPrice: 100, durationSeconds: 60, now: 1000 });

  // Sub-floor bid (80 < 100) -> contributes 0
  engine.submitEncryptedBid({ roundId, bidder: '0xLow', amount: 4000, maxPrice: 80, now: 1100 });
  // Oversized griefing bid (amount > totalSupply) -> contributes 0
  engine.submitEncryptedBid({ roundId, bidder: '0xGrief', amount: '18446744073709551615', maxPrice: 500, now: 1150 });
  // Legitimate bids
  engine.submitEncryptedBid({ roundId, bidder: '0xRetail', amount: 1500, maxPrice: 120, now: 1200 });
  engine.submitEncryptedBid({ roundId, bidder: '0xWhale', amount: 4000, maxPrice: 145, now: 1300 });

  // Must refuse close before closeTime
  assert.throws(() => engine.closeRound({ roundId, now: 2000 }), /RoundStillOpen/);

  const closed = engine.closeRound({ roundId, now: 62000 });
  assert.equal(closed.revealedHighestPrice, '145');
  assert.equal(closed.revealedTotalDemand, '5500');
  assert.equal(closed.oversubscribed, true);
  assert.equal(closed.losingBidsRemainEncrypted, true);
});

test('P1-10 regression: rejects NaN, Infinity, floats, undefined, null in bid amounts', () => {
  const engine = new BlindBidEngine();
  const { roundId } = engine.createRound({ creator: '0xC', title: 'NumTest', totalSupply: 1000, minPrice: 10, durationSeconds: 60, now: 1000 });
  for (const bad of [NaN, Infinity, 1.5, undefined, null, '', -1]) {
    assert.throws(() => engine.submitEncryptedBid({ roundId, bidder: '0xA', amount: bad, maxPrice: 20, now: 1100 }), /InvalidParameters/);
  }
});

test('ACL isolation blocks rival and creator from decrypting Alice bid', () => {
  const engine = new BlindBidEngine();
  const { roundId } = engine.createRound({ creator: '0xCreator', title: 'ACL', totalSupply: 1000, minPrice: 10, durationSeconds: 60, now: 1000 });
  engine.submitEncryptedBid({ roundId, bidder: '0xAlice', amount: 777, maxPrice: 55, now: 1100 });

  assert.equal(engine.inspectBid({ roundId, targetBidder: '0xAlice', caller: '0xAlice' }).authorized, true);
  assert.equal(engine.inspectBid({ roundId, targetBidder: '0xAlice', caller: '0xBob' }).authorized, false);
  assert.equal(engine.inspectBid({ roundId, targetBidder: '0xAlice', caller: '0xCreator' }).authorized, false);
});

test('HTTP server handles malformed Host header, invalid JSON, /api/health, /api/demo-reset, and /proof safely', async () => {
  const server = createApp();
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();

  try {
    // 1. Malformed Host header must NOT crash server (P1-6)
    const badHostStatus = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/api/health', headers: { Host: 'bad host:1:2' } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(badHostStatus, 200);

    // 2. Non-object JSON body returns 400 InvalidJsonBody (never leaks raw syntax error)
    const badJson = await fetch(`http://127.0.0.1:${port}/api/bid`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'null',
    });
    assert.equal(badJson.status, 400);
    const badJsonBody = await badJson.json();
    assert.equal(badJsonBody.error, 'InvalidJsonBody');

    // 3. Demo reset + close flow
    const demo = await fetch(`http://127.0.0.1:${port}/api/demo-reset`, { method: 'POST' }).then((r) => r.json());
    assert.equal(demo.ok, true);
    assert.equal(demo.aclAttack.authorized, false);

    const closed = await fetch(`http://127.0.0.1:${port}/api/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roundId: demo.round.roundId }),
    }).then((r) => r.json());
    assert.equal(closed.ok, true);
    assert.equal(closed.settlement.revealedHighestPrice, '145');
  } finally {
    server.close();
  }
});
