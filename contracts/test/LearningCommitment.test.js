const { expect } = require('chai');
const { ethers } = require('hardhat');
const { time, loadFixture } = require('@nomicfoundation/hardhat-network-helpers');

/**
 * Tests for the guarantees the application depends on:
 * the stake is escrowed, only an authorised settler can release it, the terms
 * cannot change after staking, a commitment cannot be settled twice, rewards
 * are only paid from prefunded money, and a learner can always recover their
 * own stake if settlement never happens.
 */
describe('LearningCommitment', () => {
  const DAY = 24 * 60 * 60;
  const GRACE = 7 * DAY;
  const MIN_STAKE = ethers.parseEther('0.001');
  const MAX_STAKE = ethers.parseEther('100');
  const STAKE = ethers.parseEther('5');
  const TERMS = ethers.keccak256(ethers.toUtf8Bytes('{"course":"c1","minScorePct":70}'));

  async function deploy() {
    const [admin, settler, learner, other, treasury] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory('LearningCommitment');
    const contract = await Factory.deploy(
      admin.address, settler.address, treasury.address, GRACE, MIN_STAKE, MAX_STAKE,
    );
    const Token = await ethers.getContractFactory('TestToken');
    const token = await Token.deploy();
    await token.mint(learner.address, ethers.parseEther('1000'));
    const deadline = (await time.latest()) + 30 * DAY;
    return { contract, token, admin, settler, learner, other, treasury, deadline };
  }

  async function withCommitment() {
    const ctx = await loadFixture(deploy);
    await ctx.contract.connect(ctx.learner).createCommitment(
      TERMS, ctx.deadline, ethers.ZeroAddress, STAKE, { value: STAKE },
    );
    return { ...ctx, goalId: 1n };
  }

  describe('creating a commitment', () => {
    it('escrows the stake and records the terms', async () => {
      const { contract, learner, deadline } = await loadFixture(deploy);

      await expect(
        contract.connect(learner).createCommitment(TERMS, deadline, ethers.ZeroAddress, STAKE, { value: STAKE }),
      )
        .to.emit(contract, 'CommitmentCreated')
        .withArgs(1n, learner.address, ethers.ZeroAddress, STAKE, deadline, TERMS);

      expect(await ethers.provider.getBalance(await contract.getAddress())).to.equal(STAKE);

      const commitment = await contract.commitments(1n);
      expect(commitment.owner).to.equal(learner.address);
      expect(commitment.amount).to.equal(STAKE);
      expect(commitment.termsHash).to.equal(TERMS);
      expect(commitment.status).to.equal(1n); // Active
      expect(await contract.escrowed(ethers.ZeroAddress)).to.equal(STAKE);
    });

    it('rejects a native stake whose value does not match the amount', async () => {
      const { contract, learner, deadline } = await loadFixture(deploy);
      await expect(
        contract.connect(learner).createCommitment(TERMS, deadline, ethers.ZeroAddress, STAKE, { value: STAKE - 1n }),
      ).to.be.revertedWithCustomError(contract, 'NativeValueMismatch');
    });

    it('rejects a deadline in the past, a zero terms hash and an out-of-range stake', async () => {
      const { contract, learner, deadline } = await loadFixture(deploy);
      const past = (await time.latest()) - 1;

      await expect(contract.connect(learner).createCommitment(TERMS, past, ethers.ZeroAddress, STAKE, { value: STAKE }))
        .to.be.revertedWithCustomError(contract, 'InvalidDeadline');
      await expect(contract.connect(learner).createCommitment(ethers.ZeroHash, deadline, ethers.ZeroAddress, STAKE, { value: STAKE }))
        .to.be.revertedWithCustomError(contract, 'InvalidTermsHash');
      await expect(contract.connect(learner).createCommitment(TERMS, deadline, ethers.ZeroAddress, 1n, { value: 1n }))
        .to.be.revertedWithCustomError(contract, 'InvalidAmount');
      await expect(contract.connect(learner).createCommitment(
        TERMS, deadline, ethers.ZeroAddress, ethers.parseEther('101'), { value: ethers.parseEther('101') },
      )).to.be.revertedWithCustomError(contract, 'InvalidAmount');
    });

    it('escrows an ERC-20 stake through safeTransferFrom', async () => {
      const { contract, token, learner, deadline } = await loadFixture(deploy);
      await token.connect(learner).approve(await contract.getAddress(), STAKE);
      await contract.connect(learner).createCommitment(TERMS, deadline, await token.getAddress(), STAKE);

      expect(await token.balanceOf(await contract.getAddress())).to.equal(STAKE);
      expect(await contract.escrowed(await token.getAddress())).to.equal(STAKE);
    });

    it('rejects native value sent alongside an ERC-20 stake', async () => {
      const { contract, token, learner, deadline } = await loadFixture(deploy);
      await token.connect(learner).approve(await contract.getAddress(), STAKE);
      await expect(
        contract.connect(learner).createCommitment(TERMS, deadline, await token.getAddress(), STAKE, { value: 1n }),
      ).to.be.revertedWithCustomError(contract, 'UnexpectedNativeValue');
    });

    it('issues sequential ids', async () => {
      const { contract, learner, deadline } = await loadFixture(deploy);
      await contract.connect(learner).createCommitment(TERMS, deadline, ethers.ZeroAddress, STAKE, { value: STAKE });
      await contract.connect(learner).createCommitment(TERMS, deadline, ethers.ZeroAddress, STAKE, { value: STAKE });
      expect(await contract.nextGoalId()).to.equal(3n);
    });
  });

  describe('settlement authority', () => {
    it('refuses settlement from anyone without the settler role', async () => {
      const { contract, learner, other, admin, goalId } = await withCommitment();

      for (const signer of [learner, other, admin]) {
        await expect(contract.connect(signer).settle(goalId, TERMS, 10_000, 'achieved'))
          .to.be.revertedWithCustomError(contract, 'AccessControlUnauthorizedAccount');
      }
    });

    it('returns the whole stake on an achieved goal', async () => {
      const { contract, settler, learner, goalId } = await withCommitment();
      const before = await ethers.provider.getBalance(learner.address);

      await expect(contract.connect(settler).settle(goalId, TERMS, 10_000, 'achieved'))
        .to.emit(contract, 'CommitmentSettled')
        .withArgs(goalId, learner.address, 10_000, STAKE, 0n, 'achieved');

      expect(await ethers.provider.getBalance(learner.address)).to.equal(before + STAKE);
      expect(await contract.escrowed(ethers.ZeroAddress)).to.equal(0n);
      expect(await contract.isSettled(goalId)).to.equal(true);
    });

    it('sends a forfeited stake to the configured destination, never to the settler', async () => {
      const { contract, settler, learner, treasury, goalId } = await withCommitment();
      const treasuryBefore = await ethers.provider.getBalance(treasury.address);
      const settlerBefore = await ethers.provider.getBalance(settler.address);

      const tx = await contract.connect(settler).settle(goalId, TERMS, 0, 'missed');
      const receipt = await tx.wait();
      const gas = receipt.gasUsed * receipt.gasPrice;

      expect(await ethers.provider.getBalance(treasury.address)).to.equal(treasuryBefore + STAKE);
      // The settler only paid gas; it received none of the stake.
      expect(await ethers.provider.getBalance(settler.address)).to.equal(settlerBefore - gas);
      void learner;
    });

    it('splits the stake on a partial outcome', async () => {
      const { contract, settler, learner, treasury, goalId } = await withCommitment();
      const learnerBefore = await ethers.provider.getBalance(learner.address);
      const treasuryBefore = await ethers.provider.getBalance(treasury.address);

      await contract.connect(settler).settle(goalId, TERMS, 2_500, 'partial');

      const returned = (STAKE * 2500n) / 10000n;
      expect(await ethers.provider.getBalance(learner.address)).to.equal(learnerBefore + returned);
      expect(await ethers.provider.getBalance(treasury.address)).to.equal(treasuryBefore + (STAKE - returned));
    });

    it('rejects a payout above 100 percent', async () => {
      const { contract, settler, goalId } = await withCommitment();
      await expect(contract.connect(settler).settle(goalId, TERMS, 10_001, 'achieved'))
        .to.be.revertedWithCustomError(contract, 'PayoutTooLarge');
    });
  });

  describe('the terms cannot change after staking', () => {
    it('refuses settlement against a different terms hash', async () => {
      const { contract, settler, goalId } = await withCommitment();
      const altered = ethers.keccak256(ethers.toUtf8Bytes('{"course":"c1","minScorePct":50}'));

      await expect(contract.connect(settler).settle(goalId, altered, 10_000, 'achieved'))
        .to.be.revertedWithCustomError(contract, 'TermsMismatch');

      // The stake is untouched by the failed attempt.
      expect(await ethers.provider.getBalance(await contract.getAddress())).to.equal(STAKE);
    });
  });

  describe('duplicate settlement', () => {
    it('cannot settle the same commitment twice', async () => {
      const { contract, settler, goalId } = await withCommitment();
      await contract.connect(settler).settle(goalId, TERMS, 10_000, 'achieved');

      await expect(contract.connect(settler).settle(goalId, TERMS, 10_000, 'achieved'))
        .to.be.revertedWithCustomError(contract, 'CommitmentNotActive');
      await expect(contract.connect(settler).settle(goalId, TERMS, 0, 'missed'))
        .to.be.revertedWithCustomError(contract, 'CommitmentNotActive');
    });

    it('cannot settle a commitment that never existed', async () => {
      const { contract, settler } = await loadFixture(deploy);
      await expect(contract.connect(settler).settle(999n, TERMS, 10_000, 'achieved'))
        .to.be.revertedWithCustomError(contract, 'CommitmentNotActive');
    });

    it('cannot settle a commitment the learner already reclaimed', async () => {
      const { contract, settler, learner, goalId, deadline } = await withCommitment();
      await time.increaseTo(deadline + GRACE + 1);
      await contract.connect(learner).reclaim(goalId);

      await expect(contract.connect(settler).settle(goalId, TERMS, 0, 'missed'))
        .to.be.revertedWithCustomError(contract, 'CommitmentNotActive');
    });
  });

  describe('recovery when settlement never happens', () => {
    it('lets the learner reclaim their whole stake after the grace period', async () => {
      const { contract, learner, goalId, deadline } = await withCommitment();
      await time.increaseTo(deadline + GRACE + 1);

      await expect(contract.connect(learner).reclaim(goalId))
        .to.emit(contract, 'CommitmentReclaimed')
        .withArgs(goalId, learner.address, STAKE);

      expect(await ethers.provider.getBalance(await contract.getAddress())).to.equal(0n);
    });

    it('refuses a reclaim before the grace period has elapsed', async () => {
      const { contract, learner, goalId, deadline } = await withCommitment();
      await time.increaseTo(deadline + 1);
      await expect(contract.connect(learner).reclaim(goalId))
        .to.be.revertedWithCustomError(contract, 'TooEarlyToReclaim');
    });

    it('refuses a reclaim by anyone other than the owner', async () => {
      const { contract, other, goalId, deadline } = await withCommitment();
      await time.increaseTo(deadline + GRACE + 1);
      await expect(contract.connect(other).reclaim(goalId))
        .to.be.revertedWithCustomError(contract, 'NotCommitmentOwner');
    });

    it('still allows a reclaim while the contract is paused', async () => {
      const { contract, admin, learner, goalId, deadline } = await withCommitment();
      await contract.connect(admin).pause();
      await time.increaseTo(deadline + GRACE + 1);

      // Pausing must never trap a learner's stake.
      await expect(contract.connect(learner).reclaim(goalId)).to.emit(contract, 'CommitmentReclaimed');
    });
  });

  describe('rewards are only paid from prefunded money', () => {
    it('pays nothing when the pool is empty, and still returns the stake', async () => {
      const { contract, admin, settler, learner, goalId } = await withCommitment();
      await contract.connect(admin).setRewardBps(1_000);
      const before = await ethers.provider.getBalance(learner.address);

      const tx = await contract.connect(settler).settle(goalId, TERMS, 10_000, 'achieved');
      await expect(tx).to.not.emit(contract, 'RewardPaid');

      expect(await ethers.provider.getBalance(learner.address)).to.equal(before + STAKE);
    });

    it('pays a reward from the pool and never from another learner’s escrow', async () => {
      const { contract, admin, settler, learner, other, goalId } = await withCommitment();
      await contract.connect(admin).setRewardBps(1_000); // 10%
      const pool = ethers.parseEther('1');
      await contract.connect(other).fundRewardPool(ethers.ZeroAddress, pool, { value: pool });

      const expectedReward = (STAKE * 1000n) / 10000n; // 0.5 ETH
      const before = await ethers.provider.getBalance(learner.address);

      await expect(contract.connect(settler).settle(goalId, TERMS, 10_000, 'achieved'))
        .to.emit(contract, 'RewardPaid')
        .withArgs(goalId, learner.address, ethers.ZeroAddress, expectedReward);

      expect(await ethers.provider.getBalance(learner.address)).to.equal(before + STAKE + expectedReward);
      expect(await contract.rewardPool(ethers.ZeroAddress)).to.equal(pool - expectedReward);
      expect(await contract.escrowed(ethers.ZeroAddress)).to.equal(0n);
    });

    it('caps the reward at whatever the pool actually holds', async () => {
      const { contract, admin, settler, learner, other, goalId } = await withCommitment();
      await contract.connect(admin).setRewardBps(10_000); // would be a full extra stake
      const pool = ethers.parseEther('0.25');
      await contract.connect(other).fundRewardPool(ethers.ZeroAddress, pool, { value: pool });

      const before = await ethers.provider.getBalance(learner.address);
      await contract.connect(settler).settle(goalId, TERMS, 10_000, 'achieved');

      expect(await ethers.provider.getBalance(learner.address)).to.equal(before + STAKE + pool);
      expect(await contract.rewardPool(ethers.ZeroAddress)).to.equal(0n);
    });

    it('refuses a treasury withdrawal larger than the pool', async () => {
      const { contract, admin, other, treasury } = await loadFixture(deploy);
      const pool = ethers.parseEther('1');
      await contract.connect(other).fundRewardPool(ethers.ZeroAddress, pool, { value: pool });

      await expect(
        contract.connect(admin).withdrawRewardPool(ethers.ZeroAddress, treasury.address, pool + 1n),
      ).to.be.revertedWithCustomError(contract, 'InsufficientRewardPool');
      await expect(contract.connect(admin).withdrawRewardPool(ethers.ZeroAddress, treasury.address, pool))
        .to.emit(contract, 'RewardPoolWithdrawn');
    });

    it('refuses a treasury withdrawal from a non-treasurer', async () => {
      const { contract, other, treasury } = await loadFixture(deploy);
      await expect(
        contract.connect(other).withdrawRewardPool(ethers.ZeroAddress, treasury.address, 0n),
      ).to.be.revertedWithCustomError(contract, 'AccessControlUnauthorizedAccount');
    });
  });

  describe('administration', () => {
    it('only an admin may change the forfeit destination, and it cannot be zero', async () => {
      const { contract, admin, other } = await loadFixture(deploy);
      await expect(contract.connect(other).setForfeitDestination(other.address))
        .to.be.revertedWithCustomError(contract, 'AccessControlUnauthorizedAccount');
      await expect(contract.connect(admin).setForfeitDestination(ethers.ZeroAddress))
        .to.be.revertedWithCustomError(contract, 'ZeroAddress');
      await expect(contract.connect(admin).setForfeitDestination(other.address))
        .to.emit(contract, 'ForfeitDestinationUpdated');
    });

    it('stops new commitments and settlement while paused', async () => {
      const { contract, admin, settler, learner, deadline, goalId } = await withCommitment();
      await contract.connect(admin).pause();

      await expect(contract.connect(learner).createCommitment(TERMS, deadline, ethers.ZeroAddress, STAKE, { value: STAKE }))
        .to.be.revertedWithCustomError(contract, 'EnforcedPause');
      await expect(contract.connect(settler).settle(goalId, TERMS, 10_000, 'achieved'))
        .to.be.revertedWithCustomError(contract, 'EnforcedPause');

      await contract.connect(admin).unpause();
      await expect(contract.connect(settler).settle(goalId, TERMS, 10_000, 'achieved')).to.emit(contract, 'CommitmentSettled');
    });

    it('rejects a bare native transfer', async () => {
      const { contract, other } = await loadFixture(deploy);
      await expect(other.sendTransaction({ to: await contract.getAddress(), value: 1n })).to.be.reverted;
    });

    it('grants the settler role only what it needs', async () => {
      const { contract, settler } = await loadFixture(deploy);
      const DEFAULT_ADMIN_ROLE = await contract.DEFAULT_ADMIN_ROLE();
      expect(await contract.hasRole(await contract.SETTLER_ROLE(), settler.address)).to.equal(true);
      expect(await contract.hasRole(DEFAULT_ADMIN_ROLE, settler.address)).to.equal(false);
      expect(await contract.hasRole(await contract.TREASURER_ROLE(), settler.address)).to.equal(false);
    });
  });

  describe('ERC-20 settlement', () => {
    it('returns and forfeits ERC-20 stakes correctly', async () => {
      const { contract, token, settler, learner, treasury, deadline } = await loadFixture(deploy);
      const address = await token.getAddress();
      await token.connect(learner).approve(await contract.getAddress(), STAKE);
      await contract.connect(learner).createCommitment(TERMS, deadline, address, STAKE);

      const learnerBefore = await token.balanceOf(learner.address);
      await contract.connect(settler).settle(1n, TERMS, 6_000, 'partial');

      const returned = (STAKE * 6000n) / 10000n;
      expect(await token.balanceOf(learner.address)).to.equal(learnerBefore + returned);
      expect(await token.balanceOf(treasury.address)).to.equal(STAKE - returned);
      expect(await contract.escrowed(address)).to.equal(0n);
    });
  });
});
