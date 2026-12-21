// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import { FHE, euint64, ebool, externalEuint64 } from "@fhevm/solidity/lib/FHE.sol";
import { ZamaBscConfig } from "@fhevm/solidity/config/ZamaConfig.sol";

interface IERC20Minimal {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/**
 * @title BlindBidAuction (v2.3.0)
 * @notice Confidential Sealed-Bid Launchpad & Pro-Rata OTC Allocation Desk
 *         built for BNB Chain Privacy Hackathon (Zama FHE Track on BSC Testnet, Chain ID 97).
 *
 *         Hardened Security & Economic Invariants (v2.3.0):
 *         1. Inherits ZamaBscConfig (fhevm/solidity 0.14.9) for BSC Testnet (97) FHE coprocessor & ACL.
 *         2. Balance-delta escrow accounting protects against fee-on-transfer tokens.
 *         3. Optional `uniformEscrow` flat-bond mode requires every bidder to deposit the exact same
 *            bond (`totalSupply * clearingPrice`), eliminating plaintext escrow bid-size leakage pre-settlement.
 *         4. Anti-griefing homomorphic qualification:
 *            - Blocks 1-wei dust bids (`actualDeposit / clearingPrice >= 1` required).
 *            - Caps encrypted `bidAmount` via `FHE.min(bidAmount, maxFundableUnits)` before demand sum.
 *            - Blocks zero-quantity poisoning via `FHE.gt(fundableAmount, 0)` and overflow via `maxBidders`.
 *         5. Exact pro-rata division (`qualifiedAmount * totalSupply / revealedQualifiedDemand`) avoids
 *            basis-point rounding loss; creator proceeds & emergency-cancelled supply use strict
 *            pull-payments (`withdrawCreatorProceeds()`, `withdrawCancelledSupply()`) so a blacklisted
 *            or reverting creator can NEVER block bidder claims or the emergency escape hatch.
 *         6. Permissionless `emergencyCancelStuckRound()` after `closeTime + 7 days` guarantees zero
 *            permanently trapped funds even if KMS/relayer settlement never completes.
 */
contract BlindBidAuction is ZamaBscConfig {
    uint64 public constant MIN_DURATION_SECONDS = 60;
    uint64 public constant MAX_DURATION_SECONDS = 30 days;
    uint64 public constant SETTLEMENT_GRACE_PERIOD = 7 days;
    uint32 public constant MIN_BIDDERS_CAP = 2;
    uint32 public constant MAX_BIDDERS_CAP = 500;
    uint256 public constant MAX_TITLE_BYTES = 128;
    uint256 public constant BPS_DENOMINATOR = 10_000;

    uint256 private _lockStatus = 1;

    modifier nonReentrant() {
        if (_lockStatus == 2) revert ReentrancyBlocked();
        _lockStatus = 2;
        _;
        _lockStatus = 1;
    }

    struct Round {
        address creator;
        string title;
        address saleToken;
        address paymentToken;
        uint64 totalSupply;
        uint64 clearingPrice;
        uint32 maxBidders;
        uint64 closeTime;
        bool closed;
        bool settled;
        bool cancelled;
        uint32 bidCount;
        uint32 claimedCount;
        euint64 encryptedMaxBidPrice;
        euint64 encryptedQualifiedDemand;
        uint64 revealedMaxBidPrice;
        uint64 revealedQualifiedDemand;
        uint64 fillBps;
        uint256 totalAllocatedTokens;
        uint256 totalProceedsCollected;
        uint256 unsoldWithdrawnAmount;
        bool unsoldWithdrawn;
        bool uniformEscrow;
        uint256 requiredUniformDeposit;
    }

    struct EncryptedBid {
        euint64 amount;
        euint64 maxPrice;
        euint64 qualifiedAmount;
        uint256 paymentEscrow;
        bool exists;
        bool claimed;
        uint64 submittedAt;
    }

    uint256 public nextRoundId = 1;
    mapping(uint256 => Round) public rounds;
    mapping(uint256 => mapping(address => EncryptedBid)) private bids;
    mapping(uint256 => uint256) public creatorProceedsClaimable;
    mapping(uint256 => uint256) public cancelledSupplyClaimable;

    event RoundCreated(
        uint256 indexed roundId,
        address indexed creator,
        string title,
        address saleToken,
        address paymentToken,
        uint64 totalSupply,
        uint64 clearingPrice,
        uint32 maxBidders,
        uint64 closeTime
    );
    event EncryptedBidSubmitted(
        uint256 indexed roundId,
        address indexed bidder,
        uint256 paymentEscrow,
        uint64 timestamp
    );
    event RoundClosed(uint256 indexed roundId, uint32 totalBids, uint64 closedAt);
    event SettlementFinalized(
        uint256 indexed roundId,
        uint64 maxBidPrice,
        uint64 qualifiedDemand,
        uint64 fillBps
    );
    event AllocationClaimed(
        uint256 indexed roundId,
        address indexed bidder,
        uint256 tokensAllocated,
        uint256 paymentSpent,
        uint256 paymentRefunded
    );
    event BidClaimDecryptRequested(uint256 indexed roundId, address indexed bidder);
    event RoundCancelled(uint256 indexed roundId, address indexed creator, uint256 supplyReturned);
    event EmergencyRoundCancelled(uint256 indexed roundId, address indexed caller, uint256 supplyReturned);
    event CancelledRefundClaimed(uint256 indexed roundId, address indexed bidder, uint256 refundAmount);
    event UnsoldSupplyWithdrawn(uint256 indexed roundId, address indexed creator, uint256 amount);
    event CreatorProceedsWithdrawn(uint256 indexed roundId, address indexed creator, uint256 amount);
    event CancelledSupplyWithdrawn(uint256 indexed roundId, address indexed creator, uint256 amount);

    error RoundNotFound();
    error RoundAlreadyClosed();
    error RoundStillOpen();
    error RoundNotClosed();
    error RoundAlreadySettled();
    error RoundNotSettled();
    error RoundIsCancelled();
    error RoundNotCancelled();
    error RoundCapacityReached();
    error InvalidParameters();
    error BidAlreadySubmitted();
    error CreatorCannotBid();
    error OnlyCreator();
    error NoBidFound();
    error AlreadyClaimed();
    error InsufficientEscrow();
    error InvalidUniformDeposit();
    error GracePeriodNotElapsed();
    error NothingToWithdraw();
    error TokenTransferFailed();
    error ReentrancyBlocked();

    function _safeTransfer(address token, address to, uint256 amount) internal {
        if (amount == 0) return;
        (bool ok, bytes memory data) = token.call(
            abi.encodeWithSelector(IERC20Minimal.transfer.selector, to, amount)
        );
        if (!ok || (data.length > 0 && !abi.decode(data, (bool)))) {
            revert TokenTransferFailed();
        }
    }

    function _safeTransferFrom(address token, address from, address to, uint256 amount) internal {
        if (amount == 0) return;
        (bool ok, bytes memory data) = token.call(
            abi.encodeWithSelector(IERC20Minimal.transferFrom.selector, from, to, amount)
        );
        if (!ok || (data.length > 0 && !abi.decode(data, (bool)))) {
            revert TokenTransferFailed();
        }
    }

    function createRound(
        string calldata title,
        address saleToken,
        address paymentToken,
        uint64 totalSupply,
        uint64 clearingPrice,
        uint64 durationSeconds,
        uint32 maxBidders,
        bool uniformEscrow
    ) external nonReentrant returns (uint256 roundId) {
        if (
            bytes(title).length == 0 ||
            bytes(title).length > MAX_TITLE_BYTES ||
            saleToken == address(0) ||
            paymentToken == address(0) ||
            saleToken == paymentToken ||
            totalSupply == 0 ||
            clearingPrice == 0 ||
            durationSeconds < MIN_DURATION_SECONDS ||
            durationSeconds > MAX_DURATION_SECONDS ||
            maxBidders < MIN_BIDDERS_CAP ||
            maxBidders > MAX_BIDDERS_CAP ||
            totalSupply > type(uint64).max / uint64(maxBidders)
        ) {
            revert InvalidParameters();
        }

        // Seller escrows offered token supply upfront; balance-delta guards against fee-on-transfer tokens
        uint256 beforeSaleBal = IERC20Minimal(saleToken).balanceOf(address(this));
        _safeTransferFrom(saleToken, msg.sender, address(this), uint256(totalSupply));
        uint256 receivedSale = IERC20Minimal(saleToken).balanceOf(address(this)) - beforeSaleBal;
        if (receivedSale != uint256(totalSupply)) revert TokenTransferFailed();

        roundId = nextRoundId++;
        euint64 zeroMax = FHE.asEuint64(0);
        euint64 zeroDemand = FHE.asEuint64(0);
        FHE.allowThis(zeroMax);
        FHE.allowThis(zeroDemand);

        uint64 closeTime = uint64(block.timestamp) + durationSeconds;
        uint256 uniformBond = uniformEscrow ? uint256(totalSupply) * uint256(clearingPrice) : 0;

        rounds[roundId] = Round({
            creator: msg.sender,
            title: title,
            saleToken: saleToken,
            paymentToken: paymentToken,
            totalSupply: totalSupply,
            clearingPrice: clearingPrice,
            maxBidders: maxBidders,
            closeTime: closeTime,
            closed: false,
            settled: false,
            cancelled: false,
            bidCount: 0,
            claimedCount: 0,
            encryptedMaxBidPrice: zeroMax,
            encryptedQualifiedDemand: zeroDemand,
            revealedMaxBidPrice: 0,
            revealedQualifiedDemand: 0,
            fillBps: 0,
            totalAllocatedTokens: 0,
            totalProceedsCollected: 0,
            unsoldWithdrawnAmount: 0,
            unsoldWithdrawn: false,
            uniformEscrow: uniformEscrow,
            requiredUniformDeposit: uniformBond
        });

        emit RoundCreated(
            roundId,
            msg.sender,
            title,
            saleToken,
            paymentToken,
            totalSupply,
            clearingPrice,
            maxBidders,
            closeTime
        );
    }

    /**
     * @notice Submit a single confidential sealed bid per round with escrowed paymentToken deposit.
     *         Zero-quantity bids and below-floor bids are filtered homomorphically to 0.
     */
    function submitEncryptedBid(
        uint256 roundId,
        externalEuint64 encryptedAmount,
        externalEuint64 encryptedMaxPrice,
        bytes calldata inputProof,
        uint256 paymentEscrowDeposit
    ) external nonReentrant {
        Round storage r = rounds[roundId];
        if (r.creator == address(0)) revert RoundNotFound();
        if (r.cancelled) revert RoundIsCancelled();
        if (r.closed || block.timestamp >= r.closeTime) revert RoundAlreadyClosed();
        if (msg.sender == r.creator) revert CreatorCannotBid();
        if (r.bidCount >= r.maxBidders) revert RoundCapacityReached();
        if (r.uniformEscrow && paymentEscrowDeposit != r.requiredUniformDeposit) {
            revert InvalidUniformDeposit();
        }

        EncryptedBid storage existing = bids[roundId][msg.sender];
        if (existing.exists) revert BidAlreadySubmitted();

        // Balance-delta accounting guards against fee-on-transfer payment tokens
        uint256 beforePayBal = IERC20Minimal(r.paymentToken).balanceOf(address(this));
        _safeTransferFrom(r.paymentToken, msg.sender, address(this), paymentEscrowDeposit);
        uint256 actualDeposit = IERC20Minimal(r.paymentToken).balanceOf(address(this)) - beforePayBal;

        // Anti-1-wei escrow griefing: actual received deposit must fund at least 1 unit at clearingPrice
        uint256 maxFundableRaw = actualDeposit / uint256(r.clearingPrice);
        if (maxFundableRaw == 0) revert InsufficientEscrow();
        uint64 maxFundableUnits = maxFundableRaw > uint256(r.totalSupply)
            ? r.totalSupply
            : uint64(maxFundableRaw);

        euint64 bidAmount = FHE.fromExternal(encryptedAmount, inputProof);
        euint64 bidPrice = FHE.fromExternal(encryptedMaxPrice, inputProof);

        // Homomorphic anti-griefing cap: bidder cannot inflate qualifiedDemand beyond escrowed paymentToken
        euint64 fundableAmount = FHE.min(bidAmount, FHE.asEuint64(maxFundableUnits));

        // Homomorphic qualification: (1) fundableAmount > 0 (blocks zero-qty poisoning),
        // (2) bidPrice >= clearingPrice, (3) bidAmount <= totalSupply
        ebool hasAmount = FHE.gt(fundableAmount, FHE.asEuint64(0));
        ebool meetsFloor = FHE.ge(bidPrice, FHE.asEuint64(r.clearingPrice));
        ebool withinCap = FHE.le(bidAmount, FHE.asEuint64(r.totalSupply));
        ebool isQualified = FHE.and(FHE.and(meetsFloor, withinCap), hasAmount);

        euint64 qualifiedAmount = FHE.select(isQualified, fundableAmount, FHE.asEuint64(0));
        euint64 qualifiedPrice = FHE.select(isQualified, bidPrice, FHE.asEuint64(0));

        // Safe cumulative FHE.add: guaranteed <= maxBidders * totalSupply <= uint64.max
        ebool isNewMax = FHE.gt(qualifiedPrice, r.encryptedMaxBidPrice);
        r.encryptedMaxBidPrice = FHE.select(isNewMax, qualifiedPrice, r.encryptedMaxBidPrice);
        r.encryptedQualifiedDemand = FHE.add(r.encryptedQualifiedDemand, qualifiedAmount);

        FHE.allowThis(r.encryptedMaxBidPrice);
        FHE.allowThis(r.encryptedQualifiedDemand);

        r.bidCount += 1;
        existing.amount = bidAmount;
        existing.maxPrice = bidPrice;
        existing.qualifiedAmount = qualifiedAmount;
        existing.paymentEscrow = actualDeposit;
        existing.exists = true;
        existing.claimed = false;
        existing.submittedAt = uint64(block.timestamp);

        // Strict ACL: only contract + bidder can inspect their own ciphertext handles
        FHE.allowThis(bidAmount);
        FHE.allowThis(bidPrice);
        FHE.allowThis(qualifiedAmount);
        FHE.allow(bidAmount, msg.sender);
        FHE.allow(bidPrice, msg.sender);
        FHE.allow(qualifiedAmount, msg.sender);

        emit EncryptedBidSubmitted(roundId, msg.sender, actualDeposit, uint64(block.timestamp));
    }

    /**
     * @notice Close round strictly after closeTime has elapsed.
     *         Marks ONLY aggregate telemetry handles publicly decryptable via Zama KMS.
     */
    function closeRound(uint256 roundId) external {
        Round storage r = rounds[roundId];
        if (r.creator == address(0)) revert RoundNotFound();
        if (r.cancelled) revert RoundIsCancelled();
        if (r.closed) revert RoundAlreadyClosed();
        if (block.timestamp < r.closeTime) revert RoundStillOpen();

        r.closed = true;
        FHE.makePubliclyDecryptable(r.encryptedMaxBidPrice);
        FHE.makePubliclyDecryptable(r.encryptedQualifiedDemand);

        emit RoundClosed(roundId, r.bidCount, uint64(block.timestamp));
    }

    /**
     * @notice Finalize pro-rata allocation ratio using KMS-signed decryption proof.
     */
    function finalizeSettlement(
        uint256 roundId,
        uint64 maxBidPrice,
        uint64 qualifiedDemand,
        bytes calldata decryptionProof
    ) external {
        Round storage r = rounds[roundId];
        if (r.creator == address(0)) revert RoundNotFound();
        if (r.cancelled) revert RoundIsCancelled();
        if (!r.closed) revert RoundNotClosed();
        if (r.settled) revert RoundAlreadySettled();

        bytes32[] memory handles = new bytes32[](2);
        handles[0] = FHE.toBytes32(r.encryptedMaxBidPrice);
        handles[1] = FHE.toBytes32(r.encryptedQualifiedDemand);
        FHE.checkSignatures(handles, abi.encode(maxBidPrice, qualifiedDemand), decryptionProof);

        r.revealedMaxBidPrice = maxBidPrice;
        r.revealedQualifiedDemand = qualifiedDemand;
        if (qualifiedDemand == 0) {
            r.fillBps = 0;
        } else if (qualifiedDemand <= r.totalSupply) {
            r.fillBps = uint64(BPS_DENOMINATOR);
        } else {
            r.fillBps = uint64((uint256(r.totalSupply) * BPS_DENOMINATOR) / uint256(qualifiedDemand));
        }
        r.settled = true;

        emit SettlementFinalized(roundId, maxBidPrice, qualifiedDemand, r.fillBps);
    }

    /**
     * @notice Bidder authorizes KMS public decryption of ONLY their `qualifiedAmount` handle
     *         after settlement so Zama KMS can issue a signed decryption proof for claimAllocationOrRefund().
     *         Raw `amount` and `maxPrice` ciphertexts remain strictly private (never publicly decryptable).
     */
    function requestBidClaimDecrypt(uint256 roundId) external {
        Round storage r = rounds[roundId];
        if (r.creator == address(0)) revert RoundNotFound();
        if (r.cancelled) revert RoundIsCancelled();
        if (!r.settled) revert RoundNotSettled();

        EncryptedBid storage b = bids[roundId][msg.sender];
        if (!b.exists) revert NoBidFound();
        if (b.claimed) revert AlreadyClaimed();

        FHE.makePubliclyDecryptable(b.qualifiedAmount);
        emit BidClaimDecryptRequested(roundId, msg.sender);
    }

    /**
     * @notice Bidder proves their own KMS-decrypted qualifiedAmount, claims pro-rata saleToken
     *         allocation, settles paymentToken to creator, and receives automatic unused escrow refund.
     */
    function claimAllocationOrRefund(
        uint256 roundId,
        uint64 revealedQualifiedAmount,
        bytes calldata bidDecryptionProof
    ) external nonReentrant {
        Round storage r = rounds[roundId];
        if (r.creator == address(0)) revert RoundNotFound();
        if (r.cancelled) revert RoundIsCancelled();
        if (!r.settled) revert RoundNotSettled();

        EncryptedBid storage b = bids[roundId][msg.sender];
        if (!b.exists) revert NoBidFound();
        if (b.claimed) revert AlreadyClaimed();

        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(b.qualifiedAmount);
        FHE.checkSignatures(handles, abi.encode(revealedQualifiedAmount), bidDecryptionProof);

        b.claimed = true;
        r.claimedCount += 1;

        // Exact pro-rata division avoids basis-point truncation loss
        uint256 allocated;
        if (r.revealedQualifiedDemand == 0) {
            allocated = 0;
        } else if (r.revealedQualifiedDemand <= r.totalSupply) {
            allocated = uint256(revealedQualifiedAmount);
        } else {
            allocated = (uint256(revealedQualifiedAmount) * uint256(r.totalSupply)) / uint256(r.revealedQualifiedDemand);
        }

        uint256 remainingSupply = uint256(r.totalSupply) - r.totalAllocatedTokens - r.unsoldWithdrawnAmount;
        if (allocated > remainingSupply) {
            allocated = remainingSupply;
        }

        uint256 cost = allocated * uint256(r.clearingPrice);
        if (cost > b.paymentEscrow) {
            // Cap allocation to what the bidder's escrowed paymentToken covers
            allocated = b.paymentEscrow / uint256(r.clearingPrice);
            cost = allocated * uint256(r.clearingPrice);
        }

        uint256 refund = b.paymentEscrow - cost;
        r.totalAllocatedTokens += allocated;
        r.totalProceedsCollected += cost;
        // Pull-payment for creator proceeds: a blacklisted/reverting creator can never DoS bidder claims
        creatorProceedsClaimable[roundId] += cost;

        // Transfer unused escrow refund and allocated saleToken to bidder
        _safeTransfer(r.paymentToken, msg.sender, refund);
        _safeTransfer(r.saleToken, msg.sender, allocated);

        emit AllocationClaimed(roundId, msg.sender, allocated, cost, refund);
    }

    /**
     * @notice Creator pulls accumulated paymentToken proceeds from settled bidder claims.
     */
    function withdrawCreatorProceeds(uint256 roundId) external nonReentrant {
        Round storage r = rounds[roundId];
        if (r.creator == address(0)) revert RoundNotFound();
        if (msg.sender != r.creator) revert OnlyCreator();

        uint256 amount = creatorProceedsClaimable[roundId];
        if (amount == 0) revert NothingToWithdraw();

        creatorProceedsClaimable[roundId] = 0;
        _safeTransfer(r.paymentToken, r.creator, amount);

        emit CreatorProceedsWithdrawn(roundId, r.creator, amount);
    }

    /**
     * @notice Creator withdraws provably unsold saleToken supply after settlement.
     *         Before all bidders claim, only guaranteed unsold supply (totalSupply - min(totalSupply, revealedQualifiedDemand))
     *         is withdrawable so unclaimed winners can never be starved. Once all bidders have claimed
     *         (claimedCount == bidCount), any pro-rata rounding dust is also cleanly sweepable.
     */
    function withdrawUnsold(uint256 roundId) external nonReentrant {
        Round storage r = rounds[roundId];
        if (r.creator == address(0)) revert RoundNotFound();
        if (msg.sender != r.creator) revert OnlyCreator();
        if (r.cancelled) revert RoundIsCancelled();
        if (!r.settled) revert RoundNotSettled();

        uint256 withdrawable;
        if (r.claimedCount == r.bidCount) {
            uint256 unaccounted = uint256(r.totalSupply) - r.totalAllocatedTokens;
            withdrawable = unaccounted > r.unsoldWithdrawnAmount ? unaccounted - r.unsoldWithdrawnAmount : 0;
            r.unsoldWithdrawn = true;
        } else {
            uint256 maxClaimable = r.revealedQualifiedDemand < r.totalSupply
                ? uint256(r.revealedQualifiedDemand)
                : uint256(r.totalSupply);
            uint256 guaranteedUnsold = uint256(r.totalSupply) - maxClaimable;
            withdrawable = guaranteedUnsold > r.unsoldWithdrawnAmount
                ? guaranteedUnsold - r.unsoldWithdrawnAmount
                : 0;
        }

        if (withdrawable == 0) revert NothingToWithdraw();

        r.unsoldWithdrawnAmount += withdrawable;
        _safeTransfer(r.saleToken, r.creator, withdrawable);

        emit UnsoldSupplyWithdrawn(roundId, r.creator, withdrawable);
    }

    /**
     * @notice Creator can cancel an unclosed round to return saleToken supply and unlock bidder refunds.
     */
    function cancelRound(uint256 roundId) external nonReentrant {
        Round storage r = rounds[roundId];
        if (r.creator == address(0)) revert RoundNotFound();
        if (msg.sender != r.creator) revert OnlyCreator();
        if (r.closed || r.cancelled || block.timestamp >= r.closeTime) revert RoundAlreadyClosed();

        r.cancelled = true;
        r.unsoldWithdrawn = true;
        r.unsoldWithdrawnAmount = uint256(r.totalSupply);
        _safeTransfer(r.saleToken, r.creator, uint256(r.totalSupply));

        emit RoundCancelled(roundId, r.creator, uint256(r.totalSupply));
    }

    /**
     * @notice Permissionless escape hatch if KMS/relayer settlement never completes within
     *         SETTLEMENT_GRACE_PERIOD (7 days) after closeTime. Returns saleToken to creator
     *         and unlocks 100% bidder escrow refunds via claimCancelledRefund().
     */
    function emergencyCancelStuckRound(uint256 roundId) external nonReentrant {
        Round storage r = rounds[roundId];
        if (r.creator == address(0)) revert RoundNotFound();
        if (r.cancelled) revert RoundIsCancelled();
        if (r.settled) revert RoundAlreadySettled();
        if (block.timestamp <= uint256(r.closeTime) + uint256(SETTLEMENT_GRACE_PERIOD)) {
            revert GracePeriodNotElapsed();
        }

        r.cancelled = true;
        r.unsoldWithdrawn = true;
        r.unsoldWithdrawnAmount = uint256(r.totalSupply);
        // Pull-payment for cancelled supply: blacklisted/reverting creator can never brick escape hatch
        cancelledSupplyClaimable[roundId] += uint256(r.totalSupply);

        emit EmergencyRoundCancelled(roundId, msg.sender, uint256(r.totalSupply));
    }

    /**
     * @notice Creator pulls escrowed saleToken supply after an emergency-cancelled round.
     */
    function withdrawCancelledSupply(uint256 roundId) external nonReentrant {
        Round storage r = rounds[roundId];
        if (r.creator == address(0)) revert RoundNotFound();
        if (msg.sender != r.creator) revert OnlyCreator();

        uint256 amount = cancelledSupplyClaimable[roundId];
        if (amount == 0) revert NothingToWithdraw();

        cancelledSupplyClaimable[roundId] = 0;
        _safeTransfer(r.saleToken, r.creator, amount);

        emit CancelledSupplyWithdrawn(roundId, r.creator, amount);
    }

    function claimCancelledRefund(uint256 roundId) external nonReentrant {
        Round storage r = rounds[roundId];
        if (r.creator == address(0)) revert RoundNotFound();
        if (!r.cancelled) revert RoundNotCancelled();

        EncryptedBid storage b = bids[roundId][msg.sender];
        if (!b.exists) revert NoBidFound();
        if (b.claimed) revert AlreadyClaimed();

        b.claimed = true;
        _safeTransfer(r.paymentToken, msg.sender, b.paymentEscrow);

        emit CancelledRefundClaimed(roundId, msg.sender, b.paymentEscrow);
    }

    function getMyEncryptedBid(uint256 roundId)
        external
        view
        returns (euint64 amount, euint64 maxPrice, euint64 qualifiedAmount, uint256 paymentEscrow, uint64 submittedAt)
    {
        EncryptedBid storage b = bids[roundId][msg.sender];
        if (!b.exists) revert NoBidFound();
        return (b.amount, b.maxPrice, b.qualifiedAmount, b.paymentEscrow, b.submittedAt);
    }
}
