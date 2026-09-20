/**
 * Simulated EDU Chain provider.
 *
 * Nothing here touches a network. Every transaction it returns is marked
 * `simulated: true`, and the interface renders those with a "Simulated" badge
 * and no explorer link, so a demo settlement can never be mistaken for a
 * confirmed on-chain one.
 *
 * Wallet ownership verification is *not* simulated: it runs the same EIP-191
 * recovery as connected mode, so linking a wallet is a real proof either way.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ChainProvider, ChainReadResult, GoalTerms, ProviderOrigin } from '@edfirst/core';
import { chainConfig, keccak256Hex, verifyPersonalSignature } from '@edfirst/core';

const origin: ProviderOrigin = { mode: 'demo', provider: 'simulated-chain' };

interface SimulatedGoal {
  onChainGoalId: string;
  owner: string;
  amount: string;
  deadline: number;
  termsHash: string;
  settled: boolean;
  payoutBps?: number;
  createdAtBlock: number;
}

interface SimulatedState {
  blockNumber: number;
  goals: Record<string, SimulatedGoal>;
  transactions: Record<string, { status: 'pending' | 'confirmed' | 'reverted'; blockNumber: number; kind: string }>;
}

export interface DemoChainOptions {
  /** File the simulated ledger persists to, so it survives a restart. */
  statePath: string;
}

export function createDemoChainProvider(opts: DemoChainOptions): ChainProvider {
  let cache: SimulatedState | undefined;

  const load = async (): Promise<SimulatedState> => {
    if (cache) return cache;
    try {
      cache = JSON.parse(await fs.readFile(opts.statePath, 'utf8')) as SimulatedState;
    } catch {
      cache = { blockNumber: 1_000_000, goals: {}, transactions: {} };
    }
    return cache;
  };

  const save = async (state: SimulatedState): Promise<void> => {
    cache = state;
    await fs.mkdir(path.dirname(opts.statePath), { recursive: true });
    await fs.writeFile(opts.statePath, JSON.stringify(state, null, 2), 'utf8');
  };

  /** Deterministic pseudo-hash; visibly distinct from a real transaction hash
   *  because it is always accompanied by `simulated: true`. */
  const fakeTxHash = (seed: string): string => keccak256Hex(`edfirst-demo-tx:${seed}`);

  return {
    chainId: chainConfig.chainId,
    contractAddress: chainConfig.contractAddress || 'demo-simulated-contract',

    async verifyWalletSignature({ address, message, signature }) {
      return verifyPersonalSignature(address, message, signature);
    },

    async getTransaction(txHash) {
      const state = await load();
      const tx = state.transactions[txHash];
      if (!tx) return { status: 'pending', origin };
      // A simulated transaction confirms on the next read, mimicking the real
      // pending → confirmed transition the interface has to handle.
      if (tx.status === 'pending') {
        state.blockNumber += 1;
        tx.status = 'confirmed';
        tx.blockNumber = state.blockNumber;
        await save(state);
      }
      return { status: tx.status, blockNumber: tx.blockNumber, origin };
    },

    async readGoal(onChainGoalId): Promise<ChainReadResult & { origin: ProviderOrigin }> {
      const state = await load();
      const goal = state.goals[onChainGoalId];
      if (!goal) {
        return { exists: false, settled: false, amount: '0', deadline: 0, termsHash: '0x', owner: '0x', origin };
      }
      return {
        exists: true, settled: goal.settled, amount: goal.amount,
        deadline: goal.deadline, termsHash: goal.termsHash, owner: goal.owner, origin,
      };
    },

    async simulateCreate({ terms, termsHash, amount, wallet }: { terms: GoalTerms; termsHash: string; amount: string; wallet: string }) {
      const state = await load();
      state.blockNumber += 1;
      const onChainGoalId = String(Object.keys(state.goals).length + 1);
      const txHash = fakeTxHash(`${termsHash}:${wallet}:${onChainGoalId}`);
      state.goals[onChainGoalId] = {
        onChainGoalId, owner: wallet.toLowerCase(), amount,
        deadline: Math.floor(new Date(terms.deadline).getTime() / 1000),
        termsHash, settled: false, createdAtBlock: state.blockNumber,
      };
      state.transactions[txHash] = { status: 'pending', blockNumber: 0, kind: 'create' };
      await save(state);
      return { txHash, onChainGoalId, simulated: true, origin };
    },

    async settle({ onChainGoalId, payoutBps, termsHash }) {
      const state = await load();
      const goal = state.goals[onChainGoalId];
      if (!goal) throw new Error('Simulated goal does not exist.');
      // The same guards the real contract enforces, so the failure paths the
      // interface has to handle are exercised in demo mode too.
      if (goal.settled) throw new Error('This commitment has already been settled.');
      if (goal.termsHash !== termsHash) throw new Error('Terms hash does not match the commitment on chain.');

      state.blockNumber += 1;
      goal.settled = true;
      goal.payoutBps = payoutBps;
      const txHash = fakeTxHash(`settle:${onChainGoalId}:${payoutBps}`);
      state.transactions[txHash] = { status: 'pending', blockNumber: 0, kind: 'settle' };
      await save(state);
      return { txHash, simulated: true, origin };
    },
  };
}
