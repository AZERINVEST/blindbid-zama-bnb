// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import { FHE, euint64, ebool, externalEuint64 } from "@fhevm/solidity/lib/FHE.sol";

/**
 * @title BlindBidAuction
 * @notice Confidential Sealed-Bid Launchpad & OTC Allocation Desk built for
 *         BNB Chain Privacy Hackathon (Zama FHE Track on BSC Testnet, Chain ID 97).
 *
 *         Every bid amount and max clearing price stays encrypted on-chain (euint64).
 *         Winning comparisons execute homomorphically over ciphertexts via FHE.gt / FHE.select,
 *         so losing bids and whale reservation prices are NEVER leaked to the mempool,
 *         RPC operators, or competing bidders.
 */
contract BlindBidAuction {
    struct Round {
        address creator;
        string title;
        uint64 totalSupply;
        uint64 minPrice;
        uint64 closeTime;
        bool closed;
        uint32 bidCount;
        euint64 encryptedHighestPrice;
        euint64 encryptedTotalDemand;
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
    mapping(uint256 => address[]) private roundBidders;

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

    error RoundNotFound();
    error RoundAlreadyClosed();
    error RoundStillOpen();
    error OnlyCreator();
    error InvalidParameters();
    error NoBidFound();

    function createRound(
        string calldata title,
        uint64 totalSupply,
        uint64 minPrice,
        uint64 durationSeconds
    ) external returns (uint256 roundId) {
        if (bytes(title).length == 0 || totalSupply == 0 || durationSeconds < 60) {
            revert InvalidParameters();
        }

        roundId = nextRoundId++;
        euint64 zeroHighest = FHE.asEuint64(0);
        euint64 zeroDemand = FHE.asEuint64(0);
        FHE.allowThis(zeroHighest);
        FHE.allowThis(zeroDemand);

        rounds[roundId] = Round({
            creator: msg.sender,
            title: title,
            totalSupply: totalSupply,
            minPrice: minPrice,
            closeTime: uint64(block.timestamp) + durationSeconds,
            closed: false,
            bidCount: 0,
            encryptedHighestPrice: zeroHighest,
            encryptedTotalDemand: zeroDemand
        });

        emit RoundCreated(roundId, msg.sender, title, totalSupply, minPrice, uint64(block.timestamp) + durationSeconds);
    }

    /**
     * @notice Submit or update a confidential sealed bid.
     *         Inputs are encrypted client-side with Zama FHE public key + ZKPoK inputProof.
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

        euint64 bidAmount = FHE.fromExternal(encryptedAmount, inputProof);
        euint64 bidPrice = FHE.fromExternal(encryptedMaxPrice, inputProof);

        // Homomorphically verify bidPrice >= minPrice without revealing bidPrice
        ebool meetsFloor = FHE.ge(bidPrice, FHE.asEuint64(r.minPrice));
        euint64 qualifiedAmount = FHE.select(meetsFloor, bidAmount, FHE.asEuint64(0));
        euint64 qualifiedPrice = FHE.select(meetsFloor, bidPrice, FHE.asEuint64(0));

        // Update encrypted highest price & aggregate demand homomorphically
        ebool isNewHigh = FHE.gt(qualifiedPrice, r.encryptedHighestPrice);
        r.encryptedHighestPrice = FHE.select(isNewHigh, qualifiedPrice, r.encryptedHighestPrice);
        r.encryptedTotalDemand = FHE.add(r.encryptedTotalDemand, qualifiedAmount);

        FHE.allowThis(r.encryptedHighestPrice);
        FHE.allowThis(r.encryptedTotalDemand);

        EncryptedBid storage existing = bids[roundId][msg.sender];
        if (!existing.exists) {
            roundBidders[roundId].push(msg.sender);
            r.bidCount += 1;
        }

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
     * @notice Close the sealed-bid round once closeTime has elapsed (or by creator).
     *         Grants the creator ACL permission to request Zama KMS decryption of ONLY
     *         the aggregate clearing telemetry (highestPrice & totalDemand), while individual
     *         losing bids remain permanently private.
     */
    function closeRound(uint256 roundId) external {
        Round storage r = rounds[roundId];
        if (r.creator == address(0)) revert RoundNotFound();
        if (r.closed) revert RoundAlreadyClosed();
        if (msg.sender != r.creator && block.timestamp < r.closeTime) revert RoundStillOpen();

        r.closed = true;
        FHE.allow(r.encryptedHighestPrice, r.creator);
        FHE.allow(r.encryptedTotalDemand, r.creator);

        emit RoundClosed(roundId, r.bidCount, uint64(block.timestamp));
    }

    function getMyEncryptedBid(uint256 roundId) external view returns (euint64 amount, euint64 maxPrice, uint64 submittedAt) {
        EncryptedBid storage b = bids[roundId][msg.sender];
        if (!b.exists) revert NoBidFound();
        return (b.amount, b.maxPrice, b.submittedAt);
    }

    function getBidderCount(uint256 roundId) external view returns (uint256) {
        return roundBidders[roundId].length;
    }
}
