import crypto from 'node:crypto';

const MAX_UINT64 = (1n << 64n) - 1n;
const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_ROUNDS = 120;
const MIN_BIDDERS_CAP = 2;
const MAX_BIDDERS_CAP = 500;
const BPS_DENOMINATOR = 10_000n;
const SETTLEMENT_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

function parseUint256(val, fieldName) {
  if (typeof val === 'bigint') {
    if (val < 0n || val > MAX_UINT256) throw new Error(`InvalidParameters: ${fieldName} out of uint256 range`);
    return val;
  }
  if (typeof val === 'number') {
    if (!Number.isSafeInteger(val) || val < 0) throw new Error(`InvalidParameters: ${fieldName} must be a non-negative integer`);
    return BigInt(val);
  }
  if (typeof val === 'string' && /^\d+$/.test(val.trim())) {
    const b = BigInt(val.trim());
    if (b < 0n || b > MAX_UINT256) throw new Error(`InvalidParameters: ${fieldName} out of uint256 range`);
    return b;
  }
  throw new Error(`InvalidParameters: ${fieldName} must be a non-negative integer`);
}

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
 * Deterministic local mirror of BlindBidAuction.sol v2.2.0 invariants.
 * Mirrors: uniformEscrow flat-bond mode, anti-1-wei escrow griefing (homomorphic fundableAmount cap),
 * zero-quantity bid rejection (fundableAmount > 0), cumulative euint64 overflow guard,
 * exact pro-rata division settlement, winner allocation claims, automatic unused escrow refunds,
 * emergencyCancelStuckRound(), safe creator withdrawUnsold(), and strict bidder ACL.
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

  createRound({
    creator,
    title,
    totalSupply,
    minPrice,
    clearingPrice,
    durationSeconds,
    maxBidders = 200,
    uniformEscrow = false,
    now = Date.now(),
  } = {}) {
    if (typeof creator !== 'string' || !creator.trim()) throw new Error('InvalidParameters');
    if (typeof title !== 'string' || !title.trim() || title.length > 128) throw new Error('InvalidParameters');
    const supply = parseUint64(totalSupply, 'totalSupply');
    const price = parseUint64(clearingPrice ?? minPrice, 'clearingPrice');
    const dur = parseUint64(durationSeconds, 'durationSeconds');
    const cap = Number(maxBidders);
    if (
      supply === 0n ||
      price === 0n ||
      dur < 60n ||
      dur > 2592000n ||
      !Number.isInteger(cap) ||
      cap < MIN_BIDDERS_CAP ||
      cap > MAX_BIDDERS_CAP ||
      supply > MAX_UINT64 / BigInt(cap)
    ) {
      throw new Error('InvalidParameters');
    }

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
      clearingPrice: price,
      minPrice: price,
      maxBidders: cap,
      closeTime: now + Number(dur) * 1000,
      closed: false,
      settled: false,
      cancelled: false,
      bids: new Map(),
      claimedCount: 0,
      maxBidPrice: 0n,
      qualifiedDemand: 0n,
      fillBps: 0n,
      totalAllocatedTokens: 0n,
      totalProceedsCollected: 0n,
      unsoldWithdrawnAmount: 0n,
      unsoldWithdrawn: false,
      uniformEscrow: Boolean(uniformEscrow),
      requiredUniformDeposit: uniformEscrow ? supply * price : 0n,
      maxBidPriceHandle: this._commitmentHandle('maxprice', 0, roundId),
      qualifiedDemandHandle: this._commitmentHandle('demand', 0, roundId),
    };
    this.rounds.set(roundId, round);
    return {
      roundId,
      creator: round.creator,
      title: round.title,
      totalSupply: round.totalSupply.toString(),
      clearingPrice: round.clearingPrice.toString(),
      minPrice: round.clearingPrice.toString(),
      maxBidders: round.maxBidders,
      closeTime: round.closeTime,
      closed: false,
      uniformEscrow: round.uniformEscrow,
      requiredUniformDeposit: round.requiredUniformDeposit.toString(),
    };
  }

  submitEncryptedBid({ roundId, bidder, amount, maxPrice, paymentEscrow, now = Date.now() } = {}) {
    const r = this.rounds.get(roundId);
    if (!r) throw new Error('RoundNotFound');
    if (r.cancelled) throw new Error('RoundIsCancelled');
    if (r.closed || now >= r.closeTime) throw new Error('RoundAlreadyClosed');
    if (typeof bidder !== 'string' || !bidder.trim()) throw new Error('InvalidParameters');

    const cleanBidder = bidder.trim();
    if (cleanBidder === r.creator) throw new Error('CreatorCannotBid');
    if (r.bids.has(cleanBidder)) throw new Error('BidAlreadySubmitted');
    if (r.bids.size >= r.maxBidders) throw new Error('RoundCapacityReached');

    const bidAmount = parseUint64(amount, 'amount');
    const bidPrice = parseUint64(maxPrice, 'maxPrice');
    const defaultEscrow = r.uniformEscrow
      ? r.requiredUniformDeposit
      : (bidAmount > 0n ? bidAmount * r.clearingPrice : r.clearingPrice);
    const escrowDeposit = paymentEscrow !== undefined ? parseUint256(paymentEscrow, 'paymentEscrow') : defaultEscrow;
    if (r.uniformEscrow && escrowDeposit !== r.requiredUniformDeposit) {
      throw new Error('InvalidUniformDeposit');
    }

    // Mirror BlindBidAuction.sol v2.2.0 anti-1-wei escrow griefing:
    // Deposit must cover at least 1 unit at clearingPrice, and bidAmount is capped homomorphically
    // to maxFundableUnits = min(totalSupply, paymentEscrow / clearingPrice).
    const maxFundableRaw = escrowDeposit / r.clearingPrice;
    if (maxFundableRaw === 0n) throw new Error('InsufficientEscrow');
    const maxFundableUnits = maxFundableRaw > r.totalSupply ? r.totalSupply : maxFundableRaw;
    const fundableAmount = bidAmount < maxFundableUnits ? bidAmount : maxFundableUnits;

    // (1) fundableAmount > 0 (blocks zero-quantity highestPrice poisoning),
    // (2) bidPrice >= clearingPrice, (3) bidAmount <= totalSupply
    const isQualified = fundableAmount > 0n && bidPrice >= r.clearingPrice && bidAmount <= r.totalSupply;
    const qualifiedAmount = isQualified ? fundableAmount : 0n;
    const qualifiedPrice = isQualified ? bidPrice : 0n;

    if (qualifiedPrice > r.maxBidPrice) {
      r.maxBidPrice = qualifiedPrice;
    }
    r.qualifiedDemand += qualifiedAmount;

    const salt = crypto.randomBytes(8).toString('hex');
    const amountHandle = this._commitmentHandle('amt', bidAmount.toString(), salt);
    const priceHandle = this._commitmentHandle('prc', bidPrice.toString(), salt);
    const qualifiedHandle = this._commitmentHandle('qual', qualifiedAmount.toString(), salt);

    r.maxBidPriceHandle = this._commitmentHandle('maxprice', r.maxBidPrice.toString(), salt);
    r.qualifiedDemandHandle = this._commitmentHandle('demand', r.qualifiedDemand.toString(), salt);

    r.bids.set(cleanBidder, {
      amount: bidAmount,
      maxPrice: bidPrice,
      qualifiedAmount,
      paymentEscrow: escrowDeposit,
      amountHandle,
      priceHandle,
      qualifiedHandle,
      claimed: false,
      acl: new Set(['contract', cleanBidder]),
      submittedAt: now,
    });

    return {
      roundId,
      bidder: cleanBidder,
      amountHandle,
      priceHandle,
      qualifiedHandle,
      paymentEscrow: escrowDeposit.toString(),
      maxFundableUnits: maxFundableUnits.toString(),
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
        error: 'ACL_DENIED: Simulated ciphertext ACL model — only the bidder may decrypt their own sealed bid.',
      };
    }
    return {
      authorized: true,
      amountHandle: bid.amountHandle,
      priceHandle: bid.priceHandle,
      decryptedAmount: bid.amount.toString(),
      decryptedMaxPrice: bid.maxPrice.toString(),
      paymentEscrow: bid.paymentEscrow.toString(),
    };
  }

  closeRound({ roundId, now = Date.now(), forceDemoClose = false } = {}) {
    const r = this.rounds.get(roundId);
    if (!r) throw new Error('RoundNotFound');
    if (r.cancelled) throw new Error('RoundIsCancelled');
    if (r.closed) throw new Error('RoundAlreadyClosed');
    if (!forceDemoClose && now < r.closeTime) throw new Error('RoundStillOpen');

    r.closed = true;
    r.settled = true;

    if (r.qualifiedDemand === 0n) {
      r.fillBps = 0n;
    } else if (r.qualifiedDemand <= r.totalSupply) {
      r.fillBps = BPS_DENOMINATOR;
    } else {
      r.fillBps = (r.totalSupply * BPS_DENOMINATOR) / r.qualifiedDemand;
    }

    return {
      roundId,
      closed: true,
      settled: true,
      bidCount: r.bids.size,
      maxBidPriceHandle: r.maxBidPriceHandle,
      qualifiedDemandHandle: r.qualifiedDemandHandle,
      revealedMaxBidPrice: r.maxBidPrice.toString(),
      revealedQualifiedDemand: r.qualifiedDemand.toString(),
      // Backwards-compatible aliases
      revealedHighestPrice: r.maxBidPrice.toString(),
      revealedTotalDemand: r.qualifiedDemand.toString(),
      fillBps: Number(r.fillBps),
      oversubscribed: r.qualifiedDemand > r.totalSupply,
      losingBidsRemainEncrypted: true,
      forcedDemoClose: Boolean(forceDemoClose),
      simulatedMode: true,
    };
  }

  claimAllocationOrRefund({ roundId, bidder } = {}) {
    const r = this.rounds.get(roundId);
    if (!r) throw new Error('RoundNotFound');
    if (r.cancelled) throw new Error('RoundIsCancelled');
    if (!r.settled) throw new Error('RoundNotSettled');

    const cleanBidder = String(bidder || '').trim();
    const b = r.bids.get(cleanBidder);
    if (!b) throw new Error('NoBidFound');
    if (b.claimed) throw new Error('AlreadyClaimed');

    b.claimed = true;
    r.claimedCount += 1;

    // Mirror v2.2.0 exact pro-rata division (no fillBps truncation loss)
    let allocated = 0n;
    if (r.qualifiedDemand === 0n) {
      allocated = 0n;
    } else if (r.qualifiedDemand <= r.totalSupply) {
      allocated = b.qualifiedAmount;
    } else {
      allocated = (b.qualifiedAmount * r.totalSupply) / r.qualifiedDemand;
    }
    const remaining = r.totalSupply - r.totalAllocatedTokens - r.unsoldWithdrawnAmount;
    if (allocated > remaining) allocated = remaining;

    let cost = allocated * r.clearingPrice;
    if (cost > b.paymentEscrow) {
      allocated = b.paymentEscrow / r.clearingPrice;
      cost = allocated * r.clearingPrice;
    }
    const refund = b.paymentEscrow - cost;

    r.totalAllocatedTokens += allocated;
    r.totalProceedsCollected += cost;

    return {
      roundId,
      bidder: cleanBidder,
      tokensAllocated: allocated.toString(),
      paymentSpent: cost.toString(),
      paymentRefunded: refund.toString(),
      fillBps: Number(r.fillBps),
      claimedCount: r.claimedCount,
      bidCount: r.bids.size,
      simulatedMode: true,
    };
  }

  withdrawUnsold({ roundId, caller } = {}) {
    const r = this.rounds.get(roundId);
    if (!r) throw new Error('RoundNotFound');
    if (String(caller || '').trim() !== r.creator) throw new Error('OnlyCreator');
    if (r.cancelled) throw new Error('RoundIsCancelled');
    if (!r.settled) throw new Error('RoundNotSettled');

    let withdrawable = 0n;
    if (r.claimedCount === r.bids.size) {
      const unaccounted = r.totalSupply - r.totalAllocatedTokens;
      withdrawable = unaccounted > r.unsoldWithdrawnAmount ? unaccounted - r.unsoldWithdrawnAmount : 0n;
      r.unsoldWithdrawn = true;
    } else {
      const maxClaimable = r.qualifiedDemand < r.totalSupply ? r.qualifiedDemand : r.totalSupply;
      const guaranteedUnsold = r.totalSupply - maxClaimable;
      withdrawable = guaranteedUnsold > r.unsoldWithdrawnAmount ? guaranteedUnsold - r.unsoldWithdrawnAmount : 0n;
    }

    if (withdrawable === 0n) throw new Error('NothingToWithdraw');

    r.unsoldWithdrawnAmount += withdrawable;
    return {
      roundId,
      creator: r.creator,
      withdrawnAmount: withdrawable.toString(),
      totalUnsoldWithdrawn: r.unsoldWithdrawnAmount.toString(),
      allBiddersClaimed: r.claimedCount === r.bids.size,
      simulatedMode: true,
    };
  }

  emergencyCancelStuckRound({ roundId, caller, now = Date.now() } = {}) {
    const r = this.rounds.get(roundId);
    if (!r) throw new Error('RoundNotFound');
    if (r.cancelled) throw new Error('RoundIsCancelled');
    if (r.settled) throw new Error('RoundAlreadySettled');
    if (now <= r.closeTime + SETTLEMENT_GRACE_MS) throw new Error('GracePeriodNotElapsed');

    r.cancelled = true;
    r.unsoldWithdrawn = true;
    r.unsoldWithdrawnAmount = r.totalSupply;
    return {
      roundId,
      caller: String(caller || 'anyone').trim(),
      supplyReturned: r.totalSupply.toString(),
      cancelled: true,
      simulatedMode: true,
    };
  }
}
