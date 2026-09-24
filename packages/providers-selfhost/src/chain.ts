/**
 * EDU Chain provider backed by a real JSON-RPC endpoint.
 *
 * Division of responsibility, which the UI states to the student before they
 * stake: the *student's wallet* submits the commitment and moves their own
 * funds; the *server* only ever calls `settle`, and only with the settler key.
 * The server cannot create a commitment on a student's behalf and cannot take
 * custody of a stake.
 */
import {
  createPublicClient, createWalletClient, defineChain, http, parseAbi,
  type Address, type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { ChainProvider, ChainReadResult, ProviderOrigin } from '@edfirst/core';
import { ProviderNotConfiguredError, verifyPersonalSignature } from '@edfirst/core';

const origin: ProviderOrigin = { mode: 'connected', provider: 'edu-chain-rpc' };

/** Kept in sync with `contracts/contracts/LearningCommitment.sol`. */
export const LEARNING_COMMITMENT_ABI = parseAbi([
  'function createCommitment(bytes32 termsHash, uint64 deadline, address token, uint256 amount) payable returns (uint256 goalId)',
  'function settle(uint256 goalId, bytes32 termsHash, uint16 payoutBps, string outcome)',
  'function commitments(uint256 goalId) view returns (address owner, address token, uint256 amount, uint64 deadline, bytes32 termsHash, uint8 status, uint16 payoutBps)',
  'function nextGoalId() view returns (uint256)',
  'event CommitmentCreated(uint256 indexed goalId, address indexed owner, address token, uint256 amount, uint64 deadline, bytes32 termsHash)',
  'event CommitmentSettled(uint256 indexed goalId, address indexed owner, uint16 payoutBps, uint256 returned, uint256 forfeited, string outcome)',
]);

export interface EduChainOptions {
  chainId: number;
  chainName: string;
  rpcUrl: string;
  explorerUrl: string;
  nativeCurrency: { name: string; symbol: string; decimals: number };
  contractAddress: string;
  /** Settler key. Server-side only — never exposed to a client or a bundle. */
  settlementPrivateKey?: string;
  confirmations?: number;
}

/**
 * Stands in when no staking contract address is configured.
 *
 * Leaving `EDFIRST_STAKING_CONTRACT_ADDRESS` empty is documented as hiding
 * staking entirely rather than offering a feature that cannot work, and
 * `publicConfig().chain.enabled` is false in that case, so the interface never
 * offers it. Before this existed the bundle threw while being *constructed*,
 * which took the whole application down at startup over an optional feature —
 * the opposite of hiding it.
 *
 * Nothing should reach these methods. If something does, it fails loudly and
 * names the missing variable rather than quietly pretending to settle.
 */
export function createUnconfiguredChainProvider(opts: EduChainOptions): ChainProvider {
  const refuse = (): never => {
    throw new ProviderNotConfiguredError('EDU Chain staking', ['EDFIRST_STAKING_CONTRACT_ADDRESS']);
  };

  return {
    chainId: opts.chainId,
    contractAddress: '',
    async verifyWalletSignature({ address, message, signature }) {
      // Signature recovery needs no contract, so wallet linking still works.
      return verifyPersonalSignature(address, message, signature);
    },
    async getTransaction() { return refuse(); },
    async readGoal() { return refuse(); },
    async settle() { return refuse(); },
  };
}

export function createEduChainProvider(opts: EduChainOptions): ChainProvider {
  if (!opts.contractAddress) {
    throw new ProviderNotConfiguredError('EDU Chain staking', ['EDFIRST_STAKING_CONTRACT_ADDRESS']);
  }

  const chain = defineChain({
    id: opts.chainId,
    name: opts.chainName,
    nativeCurrency: opts.nativeCurrency,
    rpcUrls: { default: { http: [opts.rpcUrl] } },
    blockExplorers: { default: { name: 'Explorer', url: opts.explorerUrl } },
  });

  const publicClient = createPublicClient({ chain, transport: http(opts.rpcUrl) });
  const address = opts.contractAddress as Address;

  return {
    chainId: opts.chainId,
    contractAddress: opts.contractAddress,

    async verifyWalletSignature({ address: wallet, message, signature }) {
      return verifyPersonalSignature(wallet, message, signature);
    },

    async getTransaction(txHash) {
      try {
        const receipt = await publicClient.getTransactionReceipt({ hash: txHash as Hex });
        return {
          status: receipt.status === 'success' ? 'confirmed' : 'reverted',
          blockNumber: Number(receipt.blockNumber),
          origin,
        };
      } catch {
        // No receipt yet means the transaction is still in flight.
        return { status: 'pending', origin };
      }
    },

    async readGoal(onChainGoalId): Promise<ChainReadResult & { origin: ProviderOrigin }> {
      try {
        const result = await publicClient.readContract({
          address, abi: LEARNING_COMMITMENT_ABI, functionName: 'commitments',
          args: [BigInt(onChainGoalId)],
        }) as readonly [Address, Address, bigint, bigint, Hex, number, number];

        const [owner, , amount, deadline, termsHash, status] = result;
        return {
          exists: owner !== '0x0000000000000000000000000000000000000000',
          // Status: 0 None, 1 Active, 2 Settled, 3 Reclaimed. A reclaimed
          // commitment is finished too, and must not be settled again.
          settled: status >= 2,
          amount: amount.toString(),
          deadline: Number(deadline),
          termsHash,
          owner,
          origin,
        };
      } catch {
        return { exists: false, settled: false, amount: '0', deadline: 0, termsHash: '0x', owner: '0x', origin };
      }
    },

    async settle({ onChainGoalId, payoutBps, outcome, termsHash }) {
      if (!opts.settlementPrivateKey) {
        throw new ProviderNotConfiguredError('EDU Chain settlement', ['EDFIRST_SETTLEMENT_PRIVATE_KEY']);
      }
      const account = privateKeyToAccount(opts.settlementPrivateKey as Hex);
      const wallet = createWalletClient({ account, chain, transport: http(opts.rpcUrl) });

      // Simulating first turns a would-be reverted transaction into a clear
      // error before any gas is spent.
      const { request } = await publicClient.simulateContract({
        account, address, abi: LEARNING_COMMITMENT_ABI, functionName: 'settle',
        args: [BigInt(onChainGoalId), termsHash as Hex, payoutBps, outcome],
      });

      const txHash = await wallet.writeContract(request);
      await publicClient.waitForTransactionReceipt({
        hash: txHash, confirmations: opts.confirmations ?? 1,
      });

      return { txHash, simulated: false, origin };
    },
  };
}
