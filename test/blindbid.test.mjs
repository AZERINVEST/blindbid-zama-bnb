import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { BlindBidEngine } from '../src/fheSimulator.mjs';
import { createApp } from '../src/server.mjs';
import { getZamaRelayerMetadata } from '../src/zamaRelayerClient.mjs';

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

test('Audit v2.1.0 regression: 1-wei escrow griefing blocked & underfunded bid homomorphically capped', () => {
  const engine = new BlindBidEngine();
  const r = engine.createRound({
    creator: '0xCreator',
    title: 'Anti-Griefing Escrow Cap',
    totalSupply: 50000,
    clearingPrice: 100,
    durationSeconds: 600,
    maxBidders: 50,
  });

  // 1-wei (or < clearingPrice) escrow MUST revert InsufficientEscrow
  assert.throws(
    () =>
      engine.submitEncryptedBid({
        roundId: r.roundId,
        bidder: '0xOneWeiGriefer',
        amount: 50000,
        maxPrice: 200,
        paymentEscrow: 1,
      }),
    /InsufficientEscrow/
  );

  // Underfunded bidder submits encrypted amount=50,000 with escrow only for 500 units (50,000 payment tokens at price 100)
  // Homomorphic fundableAmount cap MUST clamp qualifiedDemand contribution to 500, NOT 50,000!
  engine.submitEncryptedBid({
    roundId: r.roundId,
    bidder: '0xUnderfundedGriefer',
    amount: 50000,
    maxPrice: 200,
    paymentEscrow: 50000,
  });
  // Honest bidder submits 40,000 with full escrow (4,000,000 payment tokens)
  engine.submitEncryptedBid({
    roundId: r.roundId,
    bidder: '0xHonestWhale',
    amount: 40000,
    maxPrice: 150,
    paymentEscrow: 4000000,
  });

  const settled = engine.closeRound({ roundId: r.roundId, forceDemoClose: true });
  // Total demand = 500 + 40,000 = 40,500 <= 50,000 => honest bidder gets 100% fill (fillBps=10000)!
  assert.equal(settled.revealedQualifiedDemand, '40500');
  assert.equal(settled.fillBps, 10000);
});

test('Audit v2.1.0 regression: creator withdrawUnsold() safely recovers unsold supply & rounding dust', () => {
  const engine = new BlindBidEngine();
  const r = engine.createRound({
    creator: '0xCreator',
    title: 'Undersubscribed Unsold Sweep',
    totalSupply: 50000,
    clearingPrice: 100,
    durationSeconds: 600,
    maxBidders: 50,
  });

  engine.submitEncryptedBid({ roundId: r.roundId, bidder: '0xAlice', amount: 30000, maxPrice: 120 });
  engine.closeRound({ roundId: r.roundId, forceDemoClose: true });

  // Non-creator blocked
  assert.throws(
    () => engine.withdrawUnsold({ roundId: r.roundId, caller: '0xAlice' }),
    /OnlyCreator/
  );

  // Immediately after settlement, guaranteed unsold (50000 - 30000 = 20000) is withdrawable without starving Alice
  const w1 = engine.withdrawUnsold({ roundId: r.roundId, caller: '0xCreator' });
  assert.equal(w1.withdrawnAmount, '20000');

  // Double-withdraw blocked
  assert.throws(
    () => engine.withdrawUnsold({ roundId: r.roundId, caller: '0xCreator' }),
    /NothingToWithdraw/
  );

  // Alice still receives her full 30,000 allocation
  const claim = engine.claimAllocationOrRefund({ roundId: r.roundId, bidder: '0xAlice' });
  assert.equal(claim.tokensAllocated, '30000');
});

test('Audit v2.2.0 regression: uniformEscrow flat bond, exact pro-rata division, and emergencyCancelStuckRound', () => {
  const engine = new BlindBidEngine();
  const now = Date.now();
  const r = engine.createRound({
    creator: '0xCreator',
    title: 'Uniform Bond & Exact Pro-Rata',
    totalSupply: 50000,
    clearingPrice: 100,
    durationSeconds: 600,
    maxBidders: 50,
    uniformEscrow: true,
    now,
  });

  // Non-uniform deposit rejected
  assert.throws(
    () =>
      engine.submitEncryptedBid({
        roundId: r.roundId,
        bidder: '0xAlice',
        amount: 25000,
        maxPrice: 150,
        paymentEscrow: 2500000,
        now,
      }),
    /InvalidUniformDeposit/
  );

  // Supply=50,000, Demand=75,000 => exact pro-rata gives 33,333 + 16,666 = 49,999 (instead of fillBps=6666 -> 49,995)
  engine.submitEncryptedBid({ roundId: r.roundId, bidder: '0xAlice', amount: 50000, maxPrice: 150, paymentEscrow: 5000000, now });
  engine.submitEncryptedBid({ roundId: r.roundId, bidder: '0xBob', amount: 25000, maxPrice: 120, paymentEscrow: 5000000, now });
  engine.closeRound({ roundId: r.roundId, forceDemoClose: true });

  const cAlice = engine.claimAllocationOrRefund({ roundId: r.roundId, bidder: '0xAlice' });
  const cBob = engine.claimAllocationOrRefund({ roundId: r.roundId, bidder: '0xBob' });
  assert.equal(cAlice.tokensAllocated, '33333');
  assert.equal(cBob.tokensAllocated, '16666');

  // Stuck round emergency cancel after closeTime + 7 days
  const stuck = engine.createRound({
    creator: '0xCreator',
    title: 'Stuck KMS Escape Hatch',
    totalSupply: 10000,
    clearingPrice: 100,
    durationSeconds: 60,
    uniformEscrow: true,
    now,
  });
  assert.throws(
    () => engine.emergencyCancelStuckRound({ roundId: stuck.roundId, caller: '0xAnyone', now: now + 120_000 }),
    /GracePeriodNotElapsed/
  );
  const cancelled = engine.emergencyCancelStuckRound({
    roundId: stuck.roundId,
    caller: '0xAnyone',
    now: now + 60_000 + 7 * 24 * 60 * 60 * 1000 + 1000,
  });
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.supplyReturned, '10000');
});

test('Compiled Solidity artifacts, Standard JSON Input, Zama Relayer SDK, and BSC Testnet 97 manifest are valid', () => {
  const art = JSON.parse(fs.readFileSync(path.resolve('artifacts/BlindBidAuction.json'), 'utf8'));
  assert.equal(art.contractName, 'BlindBidAuction');
  assert.ok(art.deployedBytecodeSize > 1000);
  const fnNames = new Set(art.abi.filter((x) => x.type === 'function').map((x) => x.name));
  assert.ok(fnNames.has('requestBidClaimDecrypt'), 'ABI must include requestBidClaimDecrypt');
  assert.ok(fnNames.has('withdrawUnsold'), 'ABI must include withdrawUnsold');
  assert.ok(fnNames.has('emergencyCancelStuckRound'), 'ABI must include emergencyCancelStuckRound');

  const stdIn = JSON.parse(fs.readFileSync(path.resolve('artifacts/BlindBidAuction.standard-input.json'), 'utf8'));
  assert.equal(stdIn.language, 'Solidity');
  assert.ok(Object.keys(stdIn.sources).length >= 5);

  const zamaMeta = getZamaRelayerMetadata();
  assert.equal(zamaMeta.installed, true);
  assert.equal(zamaMeta.exportsVerified.createInstance, true);
  assert.equal(zamaMeta.bscTestnet97.chainId, 97);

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
    assert.equal(health.version, '2.3.0');
    assert.equal(health.zamaRelayerSdkInstalled, true);
    assert.ok(health.deployedContract);

    const resetRes = await fetch(`${base}/api/demo-reset`, { method: 'POST' });
    const cookieHeader = String(resetRes.headers.get('set-cookie') || '').split(';')[0];
    assert.match(cookieHeader, /^bb_sid=/);
    const reset = await resetRes.json();
    assert.equal(reset.ok, true);

    // Cross-session/unauthenticated mutation must be blocked (DeepSeek B3 regression)
    const hijackRes = await fetch(`${base}/api/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roundId: reset.round.roundId }),
    });
    assert.equal(hijackRes.status, 403);
    const hijackBody = await hijackRes.json();
    assert.equal(hijackBody.error, 'SessionRoundMismatch');

    const closed = await fetch(`${base}/api/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ roundId: reset.round.roundId }),
    }).then((r) => r.json());
    assert.equal(closed.ok, true);
    assert.equal(closed.settlement.fillBps > 0, true);

    const claimed = await fetch(`${base}/api/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ roundId: reset.round.roundId, bidder: '0xWhale...991A' }),
    }).then((r) => r.json());
    assert.equal(claimed.ok, true);
    assert.ok(BigInt(claimed.claim.tokensAllocated) > 0n);

    const proof = await fetch(`${base}/api/proof`).then((r) => r.json());
    assert.equal(proof.version, '2.3.0');
    assert.equal(proof.deployment.chainId, 97);
    assert.equal(proof.zamaRelayerSdk.installed, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
