import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { BlindBidEngine } from '../src/fheSimulator.mjs';
import { createApp } from '../src/server.mjs';

test('BlindBidEngine enforces strict ACL isolation, single-bid, and creator-bid block', () => {
  const engine = new BlindBidEngine();
  const r = engine.createRound({
    creator: '0xCreator',
    title: 'Test Batch',
    totalSupply: 50000,
    clearingPrice: 100,
    durationSeconds: 600,
    maxBidders: 100,
  });

  assert.throws(
    () => engine.submitEncryptedBid({ roundId: r.roundId, bidder: '0xCreator', amount: 1000, maxPrice: 120 }),
    /CreatorCannotBid/
  );

  engine.submitEncryptedBid({ roundId: r.roundId, bidder: '0xAlice', amount: 35000, maxPrice: 145 });
  assert.throws(
    () => engine.submitEncryptedBid({ roundId: r.roundId, bidder: '0xAlice', amount: 5000, maxPrice: 200 }),
    /BidAlreadySubmitted/
  );

  const denied = engine.inspectBid({ roundId: r.roundId, targetBidder: '0xAlice', caller: '0xBob' });
  assert.equal(denied.authorized, false);
  assert.equal(denied.decryptedAmount, null);

  const allowed = engine.inspectBid({ roundId: r.roundId, targetBidder: '0xAlice', caller: '0xAlice' });
  assert.equal(allowed.authorized, true);
  assert.equal(allowed.decryptedAmount, '35000');
});

test('Audit P0-5 regression: zero-quantity bid with uint64.max price CANNOT poison maxBidPrice', () => {
  const engine = new BlindBidEngine();
  const r = engine.createRound({
    creator: '0xCreator',
    title: 'Zero-Qty Guard',
    totalSupply: 50000,
    clearingPrice: 100,
    durationSeconds: 600,
  });

  engine.submitEncryptedBid({
    roundId: r.roundId,
    bidder: '0xAttacker',
    amount: 0,
    maxPrice: '18446744073709551615',
  });

  const settled = engine.closeRound({ roundId: r.roundId, forceDemoClose: true });
  assert.equal(settled.revealedMaxBidPrice, '0');
  assert.equal(settled.revealedQualifiedDemand, '0');
  assert.equal(settled.fillBps, 0);
});

test('Audit P1-1 regression: cumulative euint64 overflow prevented at createRound()', () => {
  const engine = new BlindBidEngine();
  assert.throws(
    () =>
      engine.createRound({
        creator: '0xCreator',
        title: 'Overflow Attempt',
        totalSupply: '18446744073709551615',
        clearingPrice: 1,
        durationSeconds: 600,
        maxBidders: 10,
      }),
    /InvalidParameters/
  );
});

test('Audit P0-2/P0-4 regression: oversubscribed pro-rata settlement, winner claim & automatic unused refund', () => {
  const engine = new BlindBidEngine();
  const r = engine.createRound({
    creator: '0xCreator',
    title: 'Pro-Rata Settlement Test',
    totalSupply: 50000,
    clearingPrice: 100,
    durationSeconds: 600,
    maxBidders: 50,
  });

  // Two qualified bids totaling 100,000 demand for 50,000 supply => fillBps = 5000 (50%)
  engine.submitEncryptedBid({ roundId: r.roundId, bidder: '0xWhale', amount: 60000 > 50000 ? 50000 : 60000, maxPrice: 150 });
  engine.submitEncryptedBid({ roundId: r.roundId, bidder: '0xBuilder', amount: 50000, maxPrice: 120 });
  // One unqualified lowball bid (price 80 < 100) => gets 0 tokens and 100% escrow refund!
  engine.submitEncryptedBid({ roundId: r.roundId, bidder: '0xLowBall', amount: 20000, maxPrice: 80 });

  const settled = engine.closeRound({ roundId: r.roundId, forceDemoClose: true });
  assert.equal(settled.revealedMaxBidPrice, '150');
  assert.equal(settled.revealedQualifiedDemand, '100000');
  assert.equal(settled.fillBps, 5000);
  assert.equal(settled.oversubscribed, true);

  const whaleClaim = engine.claimAllocationOrRefund({ roundId: r.roundId, bidder: '0xWhale' });
  assert.equal(whaleClaim.tokensAllocated, '25000');
  assert.equal(whaleClaim.paymentSpent, '2500000');
  assert.equal(whaleClaim.paymentRefunded, '2500000');

  const lowBallClaim = engine.claimAllocationOrRefund({ roundId: r.roundId, bidder: '0xLowBall' });
  assert.equal(lowBallClaim.tokensAllocated, '0');
  assert.equal(lowBallClaim.paymentSpent, '0');
  assert.equal(lowBallClaim.paymentRefunded, '2000000');

  // Double-claim blocked
  assert.throws(
    () => engine.claimAllocationOrRefund({ roundId: r.roundId, bidder: '0xWhale' }),
    /AlreadyClaimed/
  );
});

test('Compiled Solidity artifacts and BSC Testnet 97 deployment manifest exist and are valid', () => {
  const art = JSON.parse(fs.readFileSync(path.resolve('artifacts/BlindBidAuction.json'), 'utf8'));
  assert.equal(art.contractName, 'BlindBidAuction');
  assert.ok(art.deployedBytecodeSize > 1000);

  const dep = JSON.parse(fs.readFileSync(path.resolve('deployments/bsc-testnet-97.json'), 'utf8'));
  assert.equal(dep.chainId, 97);
  assert.match(dep.contracts.BlindBidAuction.address, /^0x[a-fA-F0-9]{40}$/);
  assert.match(dep.liveRound1.createRoundTxHash, /^0x[a-fA-F0-9]{64}$/);
});

test('HTTP server serves /api/health, /api/demo-reset, /api/close, /api/claim, and /api/proof cleanly', async () => {
  const server = createApp();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const health = await fetch(`${base}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.version, '2.0.0');
    assert.ok(health.deployedContract);

    const reset = await fetch(`${base}/api/demo-reset`, { method: 'POST' }).then((r) => r.json());
    assert.equal(reset.ok, true);

    const closed = await fetch(`${base}/api/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roundId: reset.round.roundId }),
    }).then((r) => r.json());
    assert.equal(closed.ok, true);
    assert.equal(closed.settlement.fillBps > 0, true);

    const claimed = await fetch(`${base}/api/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roundId: reset.round.roundId, bidder: '0xWhale...991A' }),
    }).then((r) => r.json());
    assert.equal(claimed.ok, true);
    assert.ok(BigInt(claimed.claim.tokensAllocated) > 0n);

    const proof = await fetch(`${base}/api/proof`).then((r) => r.json());
    assert.equal(proof.version, '2.0.0');
    assert.equal(proof.deployment.chainId, 97);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
