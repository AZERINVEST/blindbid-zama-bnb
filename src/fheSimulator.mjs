import crypto from 'node:crypto';

/**
 * Deterministic mirror of BlindBidAuction.sol homomorphic clearing & ACL invariants.
 * Used for:
 *  1. Unit-testing all sealed-bid invariants (floor price filter, highest-price selection,
 *     aggregate demand accumulation, ACL isolation, close-time guard).
 *  2. Powering the 1-click #DEMO simulator (clearly labeled as local simulation vs BSC Testnet tx proof).
 */
export class BlindBidEngine {
  constructor() {
    this.nextRoundId = 1;
    this.rounds = new Map();
  }

  _encryptHandle(label, value, salt) {
    const h = crypto
      .createHash('sha256')
      .update(`${label}:${value}:${salt}`)
      .digest('hex')
      .slice(0, 40);
    return `0x${h}`;
  }

  createRound({ creator, title, totalSupply, minPrice, durationSeconds, now = Date.now() }) {
    if (!creator || !title || totalSupply <= 0 || durationSeconds < 60) {
      throw new Error('InvalidParameters');
    }
    const roundId = this.nextRoundId++;
    const round = {
      roundId,
      creator,
      title,
      totalSupply: BigInt(totalSupply),
      minPrice: BigInt(minPrice),
      closeTime: now + durationSeconds * 1000,
      closed: false,
      bids: new Map(), // bidder -> { amount, maxPrice, amountHandle, priceHandle, acl: Set, submittedAt }
      highestPrice: 0n,
      totalDemand: 0n,
      highestPriceHandle: this._encryptHandle('highest', 0, roundId),
      totalDemandHandle: this._encryptHandle('demand', 0, roundId),
      clearingAcl: new Set(['contract']),
    };
    this.rounds.set(roundId, round);
    return {
      roundId,
      creator,
      title,
      totalSupply: round.totalSupply.toString(),
      minPrice: round.minPrice.toString(),
      closeTime: round.closeTime,
    };
  }

  submitEncryptedBid({ roundId, bidder, amount, maxPrice, now = Date.now() }) {
    const r = this.rounds.get(roundId);
    if (!r) throw new Error('RoundNotFound');
    if (r.closed || now >= r.closeTime) throw new Error('RoundAlreadyClosed');
    if (!bidder || amount < 0 || maxPrice < 0) throw new Error('InvalidParameters');

    const bidAmount = BigInt(amount);
    const bidPrice = BigInt(maxPrice);

    // Homomorphic floor check: FHE.ge(bidPrice, minPrice)
    const meetsFloor = bidPrice >= r.minPrice;
    const qualifiedAmount = meetsFloor ? bidAmount : 0n;
    const qualifiedPrice = meetsFloor ? bidPrice : 0n;

    // Update encrypted highest price & demand (mirroring BlindBidAuction.sol)
    if (qualifiedPrice > r.highestPrice) {
      r.highestPrice = qualifiedPrice;
    }
    r.totalDemand += qualifiedAmount;

    const salt = `${roundId}:${bidder}:${now}`;
    const amountHandle = this._encryptHandle('amt', bidAmount.toString(), salt);
    const priceHandle = this._encryptHandle('prc', bidPrice.toString(), salt);

    r.highestPriceHandle = this._encryptHandle('highest', r.highestPrice.toString(), salt);
    r.totalDemandHandle = this._encryptHandle('demand', r.totalDemand.toString(), salt);

    // Strict ACL: only contract + bidder can view their own ciphertext handles
    r.bids.set(bidder, {
      amount: bidAmount,
      maxPrice: bidPrice,
      amountHandle,
      priceHandle,
      acl: new Set(['contract', bidder]),
      submittedAt: now,
    });

    return {
      roundId,
      bidder,
      amountHandle,
      priceHandle,
      bidCount: r.bids.size,
      plaintextLeaked: false,
    };
  }

  inspectBid({ roundId, targetBidder, caller }) {
    const r = this.rounds.get(roundId);
    if (!r) throw new Error('RoundNotFound');
    const bid = r.bids.get(targetBidder);
    if (!bid) throw new Error('NoBidFound');
    if (!bid.acl.has(caller)) {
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

  closeRound({ roundId, caller, now = Date.now() }) {
    const r = this.rounds.get(roundId);
    if (!r) throw new Error('RoundNotFound');
    if (r.closed) throw new Error('RoundAlreadyClosed');
    if (caller !== r.creator && now < r.closeTime) throw new Error('RoundStillOpen');

    r.closed = true;
    r.clearingAcl.add(r.creator);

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
    };
  }
}
