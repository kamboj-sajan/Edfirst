/**
 * Deploys LearningCommitment.
 *
 * Every parameter comes from the environment; nothing sensitive is committed.
 * The script prints the exact lines to copy into the API's environment so the
 * backend and the contract cannot drift apart.
 *
 *   EDFIRST_DEPLOYER_PRIVATE_KEY   funded deployer key (never commit it)
 *   EDFIRST_ADMIN_ADDRESS          gets DEFAULT_ADMIN_ROLE and TREASURER_ROLE
 *   EDFIRST_SETTLER_ADDRESS        the backend's settlement address
 *   EDFIRST_FORFEIT_DESTINATION    where forfeited stakes are sent
 *   EDFIRST_RECLAIM_GRACE_SECONDS  default 7 days
 *   EDFIRST_MIN_STAKE_WEI / EDFIRST_MAX_STAKE_WEI
 */
const hre = require('hardhat');

async function main() {
  const [deployer] = await hre.ethers.getSigners();

  const admin = process.env.EDFIRST_ADMIN_ADDRESS || deployer.address;
  const settler = process.env.EDFIRST_SETTLER_ADDRESS || deployer.address;
  const forfeitDestination = process.env.EDFIRST_FORFEIT_DESTINATION || admin;
  const grace = BigInt(process.env.EDFIRST_RECLAIM_GRACE_SECONDS || 7 * 24 * 60 * 60);
  const minStake = BigInt(process.env.EDFIRST_MIN_STAKE_WEI || '1000000000000000');
  const maxStake = BigInt(process.env.EDFIRST_MAX_STAKE_WEI || '100000000000000000000');

  if (settler === deployer.address && process.env.NODE_ENV === 'production') {
    console.warn('\n  Warning: the settler is the deployer. In production these should be different keys,\n' +
      '  so the settlement key can be rotated without redeploying.\n');
  }

  const network = await hre.ethers.provider.getNetwork();
  console.log(`Deploying LearningCommitment to chain ${network.chainId} as ${deployer.address}`);
  console.log(`  admin              ${admin}`);
  console.log(`  settler            ${settler}`);
  console.log(`  forfeitDestination ${forfeitDestination}`);
  console.log(`  reclaim grace      ${grace}s`);

  const Factory = await hre.ethers.getContractFactory('LearningCommitment');
  const contract = await Factory.deploy(admin, settler, forfeitDestination, grace, minStake, maxStake);
  await contract.waitForDeployment();

  const address = await contract.getAddress();
  const tx = contract.deploymentTransaction();
  if (tx) await tx.wait(Number(process.env.EDFIRST_CHAIN_CONFIRMATIONS || 1));

  console.log(`\nDeployed at ${address}`);
  console.log('\nAdd these to the API environment:\n');
  console.log(`  EDFIRST_STAKING_CONTRACT_ADDRESS=${address}`);
  console.log(`  EDFIRST_CHAIN_ID=${network.chainId}`);
  console.log(`  EDFIRST_FORFEIT_DESTINATION=${forfeitDestination}`);
  console.log('\nAnd set EDFIRST_SETTLEMENT_PRIVATE_KEY to the settler key (server-side only).');
  console.log(`\nVerify with:\n  npx hardhat verify --network eduTestnet ${address} \\\n    ${admin} ${settler} ${forfeitDestination} ${grace} ${minStake} ${maxStake}\n`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
