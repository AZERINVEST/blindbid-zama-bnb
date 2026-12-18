import crypto from 'node:crypto';

const MAX_UINT64 = 18446744073744073709551615n > 18446744073709551615n ? 18446744073709551615n : 18446744073709551615n;
const MAX_ROUNDS = 50;
const MAX_BIDS_PER_ROUND = 50;

function parseUint64(val, fieldName) {
  if (typeof val === 'bigint') {
    if (val < 0n || val > MAX_UINT64) throw new Error(`InvalidParameters: ${fieldName} out of uint64 range`);
    return val;
  }
  if (typeof val === 'number') {
    if (!Number.isSafeInteger(val) || val < 0) throw new Error(`InvalidParameters: ${fieldName} must be a non-negative integer`);
    return BigInt(val);
  }
  if (typeof val === 'string' && /^\d+$/.test(val.trim())) {
    const b = BigInt(val.trim());
    if (b < 0n || b > MAX_UINT64) throw new Error(`InvalidParameters: ${fieldName} out of uint64 range`);
    return b;
  }
  throw new Error(`InvalidParameters: ${fieldName} must be a non-negative integer`);
}

/**
 * Deterministic local mirror of BlindBidAuction.sol v1.1.0 invariants.
 * Enforces bounded memory (max 50 rounds, 50 bids/round), single-bid-per-bidder,
 * creator self-bid block, per-bid supply cap, strict uint64 validation, and ACL isolation.
 */
export class BlindBidEngine {
  constructor() {
    this.nextRoundId = 1;
    this.rounds = new Map();
  }

  _commitmentHandle(label, value, salt) {
    const h = crypto
      .createHash('sha256')
      .update(`${label}:${value}:${salt}`)
      .digest('hex')
      .slice(0, 40);
    return `0x${h}`;
  }

  createRound({ creator, title, totalSupply, minPrice, durationSeconds, now = Date.now() } = {}) {
    if (typeof creator !== 'string' || !creator.trim()) throw new Error('InvalidParameters');
    if (typeof title !== 'string' || !title.trim() || title.length > 128) throw new Error('InvalidParameters');
    const supply = parseUint64(totalSupply, 'totalSupply');
    const floor = parseUint64(minPrice, 'minPrice');
    const dur = parseUint64(durationSeconds, 'durationSeconds');
    if (supply === 0n || dur < 60n || dur > 2592000n) throw new Error('InvalidParameters');

    // Ring-buffer eviction to prevent OOM DoS
    if (this.rounds.size >= MAX_ROUNDS) {
      const oldestKey = this.rounds.keys().next().value;
      this.rounds.delete(oldestKey);
    }

    const roundId = this.nextRoundId++;
    const round = {
      roundId,
      creator: creator.trim(),
      title: title.trim(),
      totalSupply: supply,
      minPrice: floor,
      closeTime: now + Number(dur) * 1000,
      closed: false,
      bids: new Map(),
      highestPrice: 0n,
      totalDemand: 0n,
      highestPriceHandle: this._commitmentHandle('highest', 0, roundId),
      totalDemandHandle: this._commitmentHandle('demand', 0, roundId),
    };
    this.rounds.set(roundId, round);
    return {
      roundId,
      creator: round.creator,
      title: round.title,
      totalSupply: round.totalSupply.toString(),
      minPrice: round.minPrice.toString(),
      closeTime: round.closeTime,
      closed: false,
    };
  }

  submitEncryptedBid({ roundId, bidder, amount, maxPrice, now = Date.now() } = {}) {
    const r = this.rounds.get(roundId);
    if (!r) throw new Error('RoundNotFound');
    if (r.closed || now >= r.closeTime) throw new Error('RoundAlreadyClosed');
    if (typeof bidder !== 'string' || !bidder.trim()) throw new Error('InvalidParameters');

    const cleanBidder = bidder.trim();
    if (cleanBidder === r.creator) throw new Error('CreatorCannotBid');
    if (r.bids.has(cleanBidder)) throw new Error('BidAlreadySubmitted');
    if (r.bids.size >= MAX_BIDS_PER_ROUND) throw new Error('RoundCapacityReached');

    const bidAmount = parseUint64(amount, 'amount');
    const bidPrice = parseUint64(maxPrice, 'maxPrice');

    // Mirror BlindBidAuction.sol: floor check + per-bid supply cap (prevents uint64 wraparound griefing)
    const isQualified = bidPrice >= r.minPrice && bidAmount <= r.totalSupply;
    const qualifiedAmount = isQualified ? bidAmount : 0n;
    const qualifiedPrice = isQualified ? bidPrice : 0n;

    if (qualifiedPrice > r.highestPrice) {
      r.highestPrice = qualifiedPrice;
    }
    r.totalDemand += qualifiedAmount;

    const salt = crypto.randomBytes(8).toString('hex');
    const amountHandle = this._commitmentHandle('amt', bidAmount.toString(), salt);
    const priceHandle = this._commitmentHandle('prc', bidPrice.toString(), salt);

    r.highestPriceHandle = this._commitmentHandle('highest', r.highestPrice.toString(), salt);
    r.totalDemandHandle = this._commitmentHandle('demand', r.totalDemand.toString(), salt);

    r.bids.set(cleanBidder, {
      amount: bidAmount,
      maxPrice: bidPrice,
      amountHandle,
      priceHandle,
      acl: new Set(['contract', cleanBidder]),
      submittedAt: now,
    });

    return {
      roundId,
      bidder: cleanBidder,
      amountHandle,
      priceHandle,
      bidCount: r.bids.size,
      simulatedMode: true,
    };
  }

  inspectBid({ roundId, targetBidder, caller } = {}) {
    const r = this.rounds.get(roundId);
    if (!r) throw new Error('RoundNotFound');
    const bid = r.bids.get(String(targetBidder || '').trim());
    if (!bid) throw new Error('NoBidFound');
    if (!bid.acl.has(String(caller || '').trim())) {
      return {
        authorized: false,
        amountHandle: bid.amountHandle,
        priceHandle: bid.priceHandle,
        decryptedAmount: null,
        decryptedMaxPrice: null,
        error: 'ACL_DENIED: Only the bidder may decrypt their own sealed bid.',
      };
    }
    return {
      authorized: true,
      amountHandle: bid.amountHandle,
      priceHandle: bid.priceHandle,
      decryptedAmount: bid.amount.toString(),
      decryptedMaxPrice: bid.maxPrice.toString(),
    };
  }

  closeRound({ roundId, now = Date.now(), forceDemoClose = false } = {}) {
    const r = this.rounds.get(roundId);
    if (!r) throw new Error('RoundNotFound');
    if (r.closed) throw new Error('RoundAlreadyClosed');
    if (!forceDemoClose && now < r.closeTime) throw new Error('RoundStillOpen');

    r.closed = true;

    return {
      roundId,
      closed: true,
      bidCount: r.bids.size,
      highestPriceHandle: r.highestPriceHandle,
      totalDemandHandle: r.totalDemandHandle,
      revealedHighestPrice: r.highestPrice.toString(),
      revealedTotalDemand: r.totalDemand.toString(),
      oversubscribed: r.totalDemand > r.totalSupply,
      losingBidsRemainEncrypted: true,
      simulatedMode: true,
    };
  }
}
