import test from 'node:test';
import assert from 'node:assert/strict';
import { BlindBidEngine } from '../src/fheSimulator.mjs';

test('creates round and rejects invalid parameters', () => {
  const engine = new BlindBidEngine();
  assert.throws(() => engine.createRound({ creator: '0xA', title: '', totalSupply: 1000, minPrice: 10, durationSeconds: 300 }));
  assert.throws(() => engine.createRound({ creator: '0xA', title: 'Test', totalSupply: 0, minPrice: 10, durationSeconds: 300 }));

  const r = engine.createRound({ creator: '0xCreator', title: 'BNB Seed OTC', totalSupply: 10000, minPrice: 50, durationSeconds: 600, now: 1000 });
  assert.equal(r.roundId, 1);
  assert.equal(r.minPrice, '50');
});

test('homomorphic floor filter ignores sub-floor bids without leaking them', () => {
  const engine = new BlindBidEngine();
  const { roundId } = engine.createRound({ creator: '0xCreator', title: 'Round 1', totalSupply: 5000, minPrice: 100, durationSeconds: 600, now: 1000 });

  // Sub-floor bid (price 80 < 100) must contribute 0 to demand and highestPrice
  const b1 = engine.submitEncryptedBid({ roundId, bidder: '0xLow', amount: 4000, maxPrice: 80, now: 1100 });
  assert.equal(b1.plaintextLeaked, false);

  // Qualifying bids
  engine.submitEncryptedBid({ roundId, bidder: '0xRetail', amount: 1500, maxPrice: 120, now: 1200 });
  engine.submitEncryptedBid({ roundId, bidder: '0xWhale', amount: 4000, maxPrice: 145, now: 1300 });

  const closed = engine.closeRound({ roundId, caller: '0xCreator', now: 1400 });
  assert.equal(closed.revealedHighestPrice, '145');
  assert.equal(closed.revealedTotalDemand, '5500');
  assert.equal(closed.oversubscribed, true);
  assert.equal(closed.losingBidsRemainEncrypted, true);
});

test('enforces strict ACL isolation — creator and rival bidders cannot read someone else bid', () => {
  const engine = new BlindBidEngine();
  const { roundId } = engine.createRound({ creator: '0xCreator', title: 'ACL Test', totalSupply: 1000, minPrice: 10, durationSeconds: 600, now: 1000 });
  engine.submitEncryptedBid({ roundId, bidder: '0xAlice', amount: 777, maxPrice: 55, now: 1100 });

  // Alice can inspect her own bid
  const selfView = engine.inspectBid({ roundId, targetBidder: '0xAlice', caller: '0xAlice' });
  assert.equal(selfView.authorized, true);
  assert.equal(selfView.decryptedAmount, '777');

  // Rival bidder and even creator are blocked by ACL
  const rivalView = engine.inspectBid({ roundId, targetBidder: '0xAlice', caller: '0xBob' });
  assert.equal(rivalView.authorized, false);
  assert.equal(rivalView.decryptedAmount, null);

  const creatorView = engine.inspectBid({ roundId, targetBidder: '0xAlice', caller: '0xCreator' });
  assert.equal(creatorView.authorized, false);
  assert.equal(creatorView.decryptedMaxPrice, null);
});

test('rejects bids after closeTime and unauthorized early close', () => {
  const engine = new BlindBidEngine();
  const { roundId } = engine.createRound({ creator: '0xCreator', title: 'Guard Test', totalSupply: 1000, minPrice: 10, durationSeconds: 60, now: 1000 });

  assert.throws(() => engine.closeRound({ roundId, caller: '0xRandom', now: 2000 }), /RoundStillOpen/);
  assert.throws(() => engine.submitEncryptedBid({ roundId, bidder: '0xLate', amount: 100, maxPrice: 20, now: 70000 }), /RoundAlreadyClosed/);
});
