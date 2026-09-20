/**
 * Funds the reward pool.
 *
 * Bonus rewards are paid from this pool and capped at its balance at
 * settlement time, so a commitment can never promise more than the contract
 * can actually pay. An unfunded pool is not a failure — it means bonuses are
 * zero and the interface shows zero, which is honest. It just means no bonus.
 *
 *   EDFIRST_STAKING_CONTRACT_ADDRESS  required
 *   EDFIRST_STAKE_TOKEN_ADDRESS       blank for the native currency
 *   EDFIRST_FUND_AMOUNT               in whole units, e.g. 1.5
 *
 * Usage:
 *   npm run fund:pool                 # uses EDFIRST_FUND_AMOUNT
 *   npm run fund:pool -- --amount 10
 */
const hre = require('hardhat');

const ZERO = '0x0000000000000000000000000000000000000000';

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const address = process.env.EDFIRST_STAKING_CONTRACT_ADDRESS;
  if (!address) {
    throw new Error('Set EDFIRST_STAKING_CONTRACT_ADDRESS to the deployed contract.');
  }

  const token = process.env.EDFIRST_STAKE_TOKEN_ADDRESS || ZERO;
  const amountText = argValue('--amount') || process.env.EDFIRST_FUND_AMOUNT;
  if (!amountText) {
    throw new Error('Pass --amount <value> or set EDFIRST_FUND_AMOUNT.');
  }

  const [signer] = await hre.ethers.getSigners();
  const contract = await hre.ethers.getContractAt('LearningCommitment', address, signer);

  // Anyone may add to the pool; only TREASURER_ROLE may withdraw from it.
  const decimals = token === ZERO
    ? 18
    : Number(await (await hre.ethers.getContractAt('IERC20Metadata', token)).decimals());
  const amount = hre.ethers.parseUnits(amountText, decimals);

  const before = await contract.rewardPool(token);
  console.log(`Funding ${address}`);
  console.log(`  token   ${token === ZERO ? 'native' : token}`);
  console.log(`  amount  ${amountText}`);
  console.log(`  pool    ${hre.ethers.formatUnits(before, decimals)} before`);

  let tx;
  if (token === ZERO) {
    tx = await contract.fundRewardPool(token, amount, { value: amount });
  } else {
    const erc20 = await hre.ethers.getContractAt('IERC20', token, signer);
    const approval = await erc20.approve(address, amount);
    await approval.wait();
    tx = await contract.fundRewardPool(token, amount);
  }

  const receipt = await tx.wait(Number(process.env.EDFIRST_CHAIN_CONFIRMATIONS || 1));
  const after = await contract.rewardPool(token);

  console.log(`\nFunded in ${receipt.hash}`);
  console.log(`  pool    ${hre.ethers.formatUnits(after, decimals)} after`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
