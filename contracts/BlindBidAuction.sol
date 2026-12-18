// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import { FHE, euint64, ebool, externalEuint64 } from "@fhevm/solidity/lib/FHE.sol";
import { ZamaBscConfig } from "@fhevm/solidity/config/ZamaConfig.sol";

/**
 * @title BlindBidAuction
 * @notice Confidential Sealed-Bid Launchpad & OTC Allocation Desk built for
 *         BNB Chain Privacy Hackathon (Zama FHE Track on BSC Testnet, Chain ID 97).
 *
 *         Security invariants (v1.1.0 — hardened after Cold-Eyes Audit):
 *         1. Inherits ZamaBscConfig for BSC Testnet (97) FHE coprocessor & ACL addresses.
 *         2. Strictly 1 sealed bid per bidder per round (prevents demand double-counting & stale high).
 *         3. Creator cannot bid in their own round (prevents wash-demand spoofing).
 *         4. Homomorphic per-bid supply cap (bidAmount <= totalSupply) prevents euint64 wraparound griefing.
 *         5. closeRound() enforces block.timestamp >= closeTime and marks ONLY aggregate clearing telemetry
 *            publicly decryptable via FHE.makePubliclyDecryptable(), keeping losing bids permanently encrypted.
 */
contract BlindBidAuction is ZamaBscConfig {
    uint64 public constant MIN_DURATION_SECONDS = 60;
    uint64 public constant MAX_DURATION_SECONDS = 30 days;
    uint256 public constant MAX_TITLE_BYTES = 128;

    struct Round {
        address creator;
        string title;
        uint64 totalSupply;
        uint64 minPrice;
        uint64 closeTime;
        bool closed;
        bool settled;
        uint32 bidCount;
        euint64 encryptedHighestPrice;
        euint64 encryptedTotalDemand;
        uint64 revealedHighestPrice;
        uint64 revealedTotalDemand;
    }

    struct EncryptedBid {
        euint64 amount;
        euint64 maxPrice;
        bool exists;
        uint64 submittedAt;
    }

    uint256 public nextRoundId = 1;
    mapping(uint256 => Round) public rounds;
    mapping(uint256 => mapping(address => EncryptedBid)) private bids;

    event RoundCreated(
        uint256 indexed roundId,
        address indexed creator,
        string title,
        uint64 totalSupply,
        uint64 minPrice,
        uint64 closeTime
    );
    event EncryptedBidSubmitted(uint256 indexed roundId, address indexed bidder, uint64 timestamp);
    event RoundClosed(uint256 indexed roundId, uint32 totalBids, uint64 closedAt);
    event SettlementFinalized(uint256 indexed roundId, uint64 highestPrice, uint64 totalDemand);

    error RoundNotFound();
    error RoundAlreadyClosed();
    error RoundStillOpen();
    error RoundNotClosed();
    error RoundAlreadySettled();
    error InvalidParameters();
    error BidAlreadySubmitted();
    error CreatorCannotBid();
    error NoBidFound();

    function createRound(
        string calldata title,
        uint64 totalSupply,
        uint64 minPrice,
        uint64 durationSeconds
    ) external returns (uint256 roundId) {
        if (
            bytes(title).length == 0 ||
            bytes(title).length > MAX_TITLE_BYTES ||
            totalSupply == 0 ||
            durationSeconds < MIN_DURATION_SECONDS ||
            durationSeconds > MAX_DURATION_SECONDS
        ) {
            revert InvalidParameters();
        }

        roundId = nextRoundId++;
        euint64 zeroHighest = FHE.asEuint64(0);
        euint64 zeroDemand = FHE.asEuint64(0);
        FHE.allowThis(zeroHighest);
        FHE.allowThis(zeroDemand);

        uint64 closeTime = uint64(block.timestamp) + durationSeconds;

        rounds[roundId] = Round({
            creator: msg.sender,
            title: title,
            totalSupply: totalSupply,
            minPrice: minPrice,
            closeTime: closeTime,
            closed: false,
            settled: false,
            bidCount: 0,
            encryptedHighestPrice: zeroHighest,
            encryptedTotalDemand: zeroDemand,
            revealedHighestPrice: 0,
            revealedTotalDemand: 0
        });

        emit RoundCreated(roundId, msg.sender, title, totalSupply, minPrice, closeTime);
    }

    /**
     * @notice Submit a single confidential sealed bid per round.
     *         Encrypted client-side with Zama FHE public key + ZKPoK inputProof.
     */
    function submitEncryptedBid(
        uint256 roundId,
        externalEuint64 encryptedAmount,
        externalEuint64 encryptedMaxPrice,
        bytes calldata inputProof
    ) external {
        Round storage r = rounds[roundId];
        if (r.creator == address(0)) revert RoundNotFound();
        if (r.closed || block.timestamp >= r.closeTime) revert RoundAlreadyClosed();
        if (msg.sender == r.creator) revert CreatorCannotBid();

        EncryptedBid storage existing = bids[roundId][msg.sender];
        if (existing.exists) revert BidAlreadySubmitted();

        euint64 bidAmount = FHE.fromExternal(encryptedAmount, inputProof);
        euint64 bidPrice = FHE.fromExternal(encryptedMaxPrice, inputProof);

        // Homomorphically verify: (1) bidPrice >= minPrice AND (2) bidAmount <= totalSupply (prevents uint64 wrap griefing)
        ebool meetsFloor = FHE.ge(bidPrice, FHE.asEuint64(r.minPrice));
        ebool withinCap = FHE.le(bidAmount, FHE.asEuint64(r.totalSupply));
        ebool isQualified = FHE.and(meetsFloor, withinCap);

        euint64 qualifiedAmount = FHE.select(isQualified, bidAmount, FHE.asEuint64(0));
        euint64 qualifiedPrice = FHE.select(isQualified, bidPrice, FHE.asEuint64(0));

        // Homomorphically update highest clearing price & aggregate qualified demand
        ebool isNewHigh = FHE.gt(qualifiedPrice, r.encryptedHighestPrice);
        r.encryptedHighestPrice = FHE.select(isNewHigh, qualifiedPrice, r.encryptedHighestPrice);
        r.encryptedTotalDemand = FHE.add(r.encryptedTotalDemand, qualifiedAmount);

        FHE.allowThis(r.encryptedHighestPrice);
        FHE.allowThis(r.encryptedTotalDemand);

        r.bidCount += 1;
        existing.amount = bidAmount;
        existing.maxPrice = bidPrice;
        existing.exists = true;
        existing.submittedAt = uint64(block.timestamp);

        // Strict ACL: only contract + bidder can inspect their own ciphertext handles
        FHE.allowThis(bidAmount);
        FHE.allowThis(bidPrice);
        FHE.allow(bidAmount, msg.sender);
        FHE.allow(bidPrice, msg.sender);

        emit EncryptedBidSubmitted(roundId, msg.sender, uint64(block.timestamp));
    }

    /**
     * @notice Close round strictly after closeTime has elapsed.
     *         Marks ONLY aggregate clearing handles publicly decryptable via Zama KMS;
     *         all individual losing bids remain permanently encrypted.
     */
    function closeRound(uint256 roundId) external {
        Round storage r = rounds[roundId];
        if (r.creator == address(0)) revert RoundNotFound();
        if (r.closed) revert RoundAlreadyClosed();
        if (block.timestamp < r.closeTime) revert RoundStillOpen();

        r.closed = true;
        FHE.makePubliclyDecryptable(r.encryptedHighestPrice);
        FHE.makePubliclyDecryptable(r.encryptedTotalDemand);

        emit RoundClosed(roundId, r.bidCount, uint64(block.timestamp));
    }

    /**
     * @notice Finalize public clearing telemetry using KMS-signed decryption proof.
     */
    function finalizeSettlement(
        uint256 roundId,
        uint64 highestPrice,
        uint64 totalDemand,
        bytes calldata decryptionProof
    ) external {
        Round storage r = rounds[roundId];
        if (r.creator == address(0)) revert RoundNotFound();
        if (!r.closed) revert RoundNotClosed();
        if (r.settled) revert RoundAlreadySettled();

        bytes32[] memory handles = new bytes32[](2);
        handles[0] = FHE.toBytes32(r.encryptedHighestPrice);
        handles[1] = FHE.toBytes32(r.encryptedTotalDemand);
        FHE.checkSignatures(handles, abi.encode(highestPrice, totalDemand), decryptionProof);

        r.revealedHighestPrice = highestPrice;
        r.revealedTotalDemand = totalDemand;
        r.settled = true;

        emit SettlementFinalized(roundId, highestPrice, totalDemand);
    }

    function getMyEncryptedBid(uint256 roundId) external view returns (euint64 amount, euint64 maxPrice, uint64 submittedAt) {
        EncryptedBid storage b = bids[roundId][msg.sender];
        if (!b.exists) revert NoBidFound();
        return (b.amount, b.maxPrice, b.submittedAt);
    }
}
