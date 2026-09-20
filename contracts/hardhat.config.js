require('@nomicfoundation/hardhat-toolbox');
const path = require('node:path');
const fs = require('node:fs');

// Load `.env` if there is one, without taking a dependency for it. Values
// already in the environment win, so CI and shell exports are not overridden.
if (typeof process.loadEnvFile === 'function' && fs.existsSync(path.join(__dirname, '.env'))) {
  process.loadEnvFile(path.join(__dirname, '.env'));
}
const { subtask } = require('hardhat/config');
const { TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD } = require('hardhat/builtin-tasks/task-names');

const SOLC_VERSION = '0.8.28';

/**
 * Compile with the `solc` package pinned in devDependencies instead of
 * downloading a compiler binary at build time.
 *
 * This keeps builds reproducible and lets the contract compile on machines and
 * CI runners with no egress to the Solidity binary host. Set
 * EDFIRST_HARDHAT_DOWNLOAD_SOLC=1 to use Hardhat's own download instead, which
 * is faster because it fetches a native binary rather than the wasm build.
 */
subtask(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD, async (args, hre, runSuper) => {
  if (process.env.EDFIRST_HARDHAT_DOWNLOAD_SOLC === '1') return runSuper(args);
  try {
    const compilerPath = require.resolve('solc/soljson.js');
    return {
      compilerPath,
      isSolcJs: true,
      version: args.solcVersion,
      longVersion: `${args.solcVersion}-local-${path.basename(compilerPath)}`,
    };
  } catch {
    return runSuper(args);
  }
});

/**
 * Hardhat configuration for the EdFirst staking contract.
 *
 * Network settings come from the environment so no key or endpoint is
 * committed. The EDU Chain testnet values below match the Open Campus
 * developer documentation (chain id 656476); override them if the published
 * endpoints change.
 */
const {
  EDFIRST_CHAIN_RPC_URL = 'https://rpc.open-campus-codex.gelato.digital',
  EDFIRST_CHAIN_ID = '656476',
  EDFIRST_DEPLOYER_PRIVATE_KEY = '',
  EDFIRST_EXPLORER_API_URL = 'https://edu-chain-testnet.blockscout.com/api',
  EDFIRST_EXPLORER_URL = 'https://edu-chain-testnet.blockscout.com',
} = process.env;

const accounts = EDFIRST_DEPLOYER_PRIVATE_KEY ? [EDFIRST_DEPLOYER_PRIVATE_KEY] : [];

/** @type {import('hardhat/config').HardhatUserConfig} */
module.exports = {
  solidity: {
    version: SOLC_VERSION,
    settings: {
      optimizer: { enabled: true, runs: 200 },
      viaIR: false,
    },
  },
  networks: {
    hardhat: { chainId: 31337 },
    eduTestnet: {
      url: EDFIRST_CHAIN_RPC_URL,
      chainId: Number(EDFIRST_CHAIN_ID),
      accounts,
    },
  },
  etherscan: {
    // Blockscout accepts any non-empty key.
    apiKey: { eduTestnet: 'blockscout' },
    customChains: [
      {
        network: 'eduTestnet',
        chainId: Number(EDFIRST_CHAIN_ID),
        urls: { apiURL: EDFIRST_EXPLORER_API_URL, browserURL: EDFIRST_EXPLORER_URL },
      },
    ],
  },
  gasReporter: { enabled: process.env.REPORT_GAS === 'true' },
  paths: { sources: './contracts', tests: './test', cache: './cache', artifacts: './artifacts' },
};
