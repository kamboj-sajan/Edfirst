// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";

/**
 * @title LearningCommitment
 * @notice Escrow for EdFirst learning commitments.
 *
 * @dev Trust model, stated here because it is the thing a reader most needs to
 * understand:
 *
 *  - This contract holds stakes and enforces *who* may settle them, *once*, and
 *    against *which* terms. It does not and cannot verify learning.
 *  - The EdFirst backend verifies learning outcomes from its own records and
 *    submits the result. It holds SETTLER_ROLE and nothing more: it can never
 *    move a stake to itself, only return it to the learner or send the
 *    forfeited part to the configured destination.
 *  - The terms are hashed off chain and the hash is stored here. Settlement
 *    must present the same hash, so the goal a learner staked on cannot be
 *    rewritten afterwards.
 *
 * Recovery path. If the backend ever stops settling — an outage, a lost key, a
 * decommissioned service — a learner is not left with funds locked forever.
 * After the deadline plus `reclaimGracePeriod`, the learner may call
 * `reclaim` themselves and take back their whole stake. No role is needed. That
 * is the deliberate failure mode: verification being unavailable returns money
 * to learners rather than forfeiting it.
 */
contract LearningCommitment is AccessControl, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    bytes32 public constant SETTLER_ROLE = keccak256("SETTLER_ROLE");
    bytes32 public constant TREASURER_ROLE = keccak256("TREASURER_ROLE");

    uint16 public constant BPS_DENOMINATOR = 10_000;

    enum Status {
        None,
        Active,
        Settled,
        Reclaimed
    }

    struct Commitment {
        address owner;
        address token; // address(0) means the chain's native currency
        uint256 amount;
        uint64 deadline;
        bytes32 termsHash;
        Status status;
        uint16 payoutBps;
    }

    /// @notice Commitments by id. The generated getter is the contract's read API.
    mapping(uint256 => Commitment) public commitments;

    /// @notice Id of the next commitment to be created. Ids start at 1.
    uint256 public nextGoalId = 1;

    /// @notice Where a forfeited stake is sent. Never the settler.
    address public forfeitDestination;

    /// @notice How long after the deadline a learner may self-reclaim.
    uint64 public reclaimGracePeriod;

    /// @notice Bonus paid on a fully achieved goal, in basis points of the stake.
    uint16 public rewardBps;

    /// @notice Prefunded reward balance per token. Rewards are paid only from this.
    mapping(address => uint256) public rewardPool;

    /// @notice Stake held on behalf of learners, so the pool and stakes cannot be confused.
    mapping(address => uint256) public escrowed;

    uint256 public minStake;
    uint256 public maxStake;

    event CommitmentCreated(
        uint256 indexed goalId,
        address indexed owner,
        address token,
        uint256 amount,
        uint64 deadline,
        bytes32 termsHash
    );

    event CommitmentSettled(
        uint256 indexed goalId,
        address indexed owner,
        uint16 payoutBps,
        uint256 returned,
        uint256 forfeited,
        string outcome
    );

    event CommitmentReclaimed(uint256 indexed goalId, address indexed owner, uint256 amount);
    event RewardPaid(uint256 indexed goalId, address indexed owner, address token, uint256 amount);
    event RewardPoolFunded(address indexed token, address indexed from, uint256 amount);
    event RewardPoolWithdrawn(address indexed token, address indexed to, uint256 amount);
    event ForfeitDestinationUpdated(address indexed previous, address indexed next);
    event RewardBpsUpdated(uint16 previous, uint16 next);
    event StakeLimitsUpdated(uint256 minStake, uint256 maxStake);
    event ReclaimGracePeriodUpdated(uint64 previous, uint64 next);

    error InvalidAmount();
    error InvalidDeadline();
    error InvalidTermsHash();
    error NativeValueMismatch();
    error UnexpectedNativeValue();
    error CommitmentNotActive();
    error TermsMismatch();
    error PayoutTooLarge();
    error NotCommitmentOwner();
    error TooEarlyToReclaim();
    error ZeroAddress();
    error InsufficientRewardPool();

    /**
     * @param admin Address receiving DEFAULT_ADMIN_ROLE and TREASURER_ROLE.
     * @param settler Backend address permitted to submit verified outcomes.
     * @param forfeitDestination_ Where forfeited stakes are sent.
     */
    constructor(
        address admin,
        address settler,
        address forfeitDestination_,
        uint64 reclaimGracePeriod_,
        uint256 minStake_,
        uint256 maxStake_
    ) {
        if (admin == address(0) || settler == address(0) || forfeitDestination_ == address(0)) {
            revert ZeroAddress();
        }
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(TREASURER_ROLE, admin);
        _grantRole(SETTLER_ROLE, settler);

        forfeitDestination = forfeitDestination_;
        reclaimGracePeriod = reclaimGracePeriod_;
        minStake = minStake_;
        maxStake = maxStake_;
    }

    /* --------------------------------------------------------- creating */

    /**
     * @notice Stakes on a learning goal. Called by the learner's own wallet.
     * @param termsHash keccak256 of the canonical goal terms, computed off chain.
     * @param deadline Unix seconds after which the goal can no longer be met.
     * @param token ERC-20 to stake, or address(0) for the native currency.
     * @param amount Stake amount. For native stakes this must equal msg.value.
     */
    function createCommitment(
        bytes32 termsHash,
        uint64 deadline,
        address token,
        uint256 amount
    ) external payable whenNotPaused nonReentrant returns (uint256 goalId) {
        if (amount == 0 || amount < minStake || (maxStake != 0 && amount > maxStake)) revert InvalidAmount();
        if (deadline <= block.timestamp) revert InvalidDeadline();
        if (termsHash == bytes32(0)) revert InvalidTermsHash();

        if (token == address(0)) {
            if (msg.value != amount) revert NativeValueMismatch();
        } else {
            if (msg.value != 0) revert UnexpectedNativeValue();
            // Balance is measured before and after so a fee-on-transfer token
            // escrows what actually arrived rather than what was requested.
            uint256 before = IERC20(token).balanceOf(address(this));
            IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
            amount = IERC20(token).balanceOf(address(this)) - before;
            if (amount == 0) revert InvalidAmount();
        }

        goalId = nextGoalId++;
        commitments[goalId] = Commitment({
            owner: msg.sender,
            token: token,
            amount: amount,
            deadline: deadline,
            termsHash: termsHash,
            status: Status.Active,
            payoutBps: 0
        });
        escrowed[token] += amount;

        emit CommitmentCreated(goalId, msg.sender, token, amount, deadline, termsHash);
    }

    /* ---------------------------------------------------------- settling */

    /**
     * @notice Records a verified outcome and releases the stake accordingly.
     * @dev Only SETTLER_ROLE. Status is written before any transfer, so a
     * re-entrant call finds the commitment already settled.
     *
     * @param payoutBps Share of the stake returned to the learner, in basis
     * points. 10000 returns everything; 0 forfeits everything.
     */
    function settle(
        uint256 goalId,
        bytes32 termsHash,
        uint16 payoutBps,
        string calldata outcome
    ) external onlyRole(SETTLER_ROLE) whenNotPaused nonReentrant {
        Commitment storage commitment = commitments[goalId];
        if (commitment.status != Status.Active) revert CommitmentNotActive();
        if (commitment.termsHash != termsHash) revert TermsMismatch();
        if (payoutBps > BPS_DENOMINATOR) revert PayoutTooLarge();

        uint256 amount = commitment.amount;
        address token = commitment.token;
        address owner = commitment.owner;

        uint256 returned = (amount * payoutBps) / BPS_DENOMINATOR;
        uint256 forfeited = amount - returned;

        commitment.status = Status.Settled;
        commitment.payoutBps = payoutBps;
        escrowed[token] -= amount;

        if (returned > 0) _send(token, owner, returned);
        if (forfeited > 0) _send(token, forfeitDestination, forfeited);

        emit CommitmentSettled(goalId, owner, payoutBps, returned, forfeited, outcome);

        // A reward is paid only from money already in the pool. The contract
        // never promises a reward it cannot fund.
        if (payoutBps == BPS_DENOMINATOR && rewardBps > 0) {
            uint256 reward = (amount * rewardBps) / BPS_DENOMINATOR;
            uint256 available = rewardPool[token];
            if (reward > available) reward = available;
            if (reward > 0) {
                rewardPool[token] = available - reward;
                _send(token, owner, reward);
                emit RewardPaid(goalId, owner, token, reward);
            }
        }
    }

    /**
     * @notice Recovery path. Returns the learner's whole stake when settlement
     * has not happened well after the deadline.
     * @dev Callable only by the commitment's owner, and needs no role — this is
     * what protects a learner if verification becomes unavailable.
     */
    function reclaim(uint256 goalId) external nonReentrant {
        Commitment storage commitment = commitments[goalId];
        if (commitment.status != Status.Active) revert CommitmentNotActive();
        if (commitment.owner != msg.sender) revert NotCommitmentOwner();
        if (block.timestamp < uint256(commitment.deadline) + reclaimGracePeriod) revert TooEarlyToReclaim();

        uint256 amount = commitment.amount;
        address token = commitment.token;

        commitment.status = Status.Reclaimed;
        escrowed[token] -= amount;
        _send(token, msg.sender, amount);

        emit CommitmentReclaimed(goalId, msg.sender, amount);
    }

    /* ----------------------------------------------------- reward pool */

    /// @notice Prefunds rewards. Rewards are never paid from escrowed stakes.
    function fundRewardPool(address token, uint256 amount) external payable nonReentrant {
        if (token == address(0)) {
            if (msg.value != amount || amount == 0) revert NativeValueMismatch();
            rewardPool[address(0)] += amount;
        } else {
            if (msg.value != 0) revert UnexpectedNativeValue();
            uint256 before = IERC20(token).balanceOf(address(this));
            IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
            uint256 received = IERC20(token).balanceOf(address(this)) - before;
            if (received == 0) revert InvalidAmount();
            rewardPool[token] += received;
        }
        emit RewardPoolFunded(token, msg.sender, amount);
    }

    /// @dev Withdraws only from the pool, never from escrowed stakes.
    function withdrawRewardPool(address token, address to, uint256 amount)
        external
        onlyRole(TREASURER_ROLE)
        nonReentrant
    {
        if (to == address(0)) revert ZeroAddress();
        if (amount > rewardPool[token]) revert InsufficientRewardPool();
        rewardPool[token] -= amount;
        _send(token, to, amount);
        emit RewardPoolWithdrawn(token, to, amount);
    }

    /* ----------------------------------------------------- administration */

    function setForfeitDestination(address next) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (next == address(0)) revert ZeroAddress();
        emit ForfeitDestinationUpdated(forfeitDestination, next);
        forfeitDestination = next;
    }

    /// @dev Applies to commitments settled after this call. Terms visible to a
    /// learner before staking are the ones the application displays and hashes.
    function setRewardBps(uint16 next) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (next > BPS_DENOMINATOR) revert PayoutTooLarge();
        emit RewardBpsUpdated(rewardBps, next);
        rewardBps = next;
    }

    function setStakeLimits(uint256 min, uint256 max) external onlyRole(DEFAULT_ADMIN_ROLE) {
        minStake = min;
        maxStake = max;
        emit StakeLimitsUpdated(min, max);
    }

    function setReclaimGracePeriod(uint64 next) external onlyRole(DEFAULT_ADMIN_ROLE) {
        emit ReclaimGracePeriodUpdated(reclaimGracePeriod, next);
        reclaimGracePeriod = next;
    }

    /// @dev Pausing stops new commitments and settlement. `reclaim` stays open
    /// on purpose: pausing must never trap a learner's stake.
    function pause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _pause();
    }

    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    /* ------------------------------------------------------------ views */

    function isSettled(uint256 goalId) external view returns (bool) {
        Status status = commitments[goalId].status;
        return status == Status.Settled || status == Status.Reclaimed;
    }

    function reclaimableAt(uint256 goalId) external view returns (uint64) {
        return commitments[goalId].deadline + reclaimGracePeriod;
    }

    /* --------------------------------------------------------- internal */

    function _send(address token, address to, uint256 amount) private {
        if (token == address(0)) {
            Address.sendValue(payable(to), amount);
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
    }

    /// @dev Native transfers arrive through the payable entry points above.
    receive() external payable {
        revert UnexpectedNativeValue();
    }
}
