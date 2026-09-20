'use client';

/**
 * Wallet connection and the staking transaction.
 *
 * Ownership is proved by signing a server-issued nonce, which the server
 * verifies by recovering the address — the browser's claim about which address
 * it holds is never taken on trust.
 *
 * In demo mode nothing here touches a network: the commitment is simulated by
 * the API and labelled as simulated wherever it appears.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  createWalletClient, custom, defineChain, encodeFunctionData, parseAbi,
  type Address, type Hex,
} from 'viem';
import { api } from '@/lib/api';
import { useConfig, useMe } from '@/lib/hooks';
import { shortAddress } from '@/lib/format';
import { Badge, Button, Callout, Spinner, useToast } from './ui';

const COMMITMENT_ABI = parseAbi([
  'function createCommitment(bytes32 termsHash, uint64 deadline, address token, uint256 amount) payable returns (uint256 goalId)',
]);

interface Ethereum {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  on?: (event: string, handler: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, handler: (...args: unknown[]) => void) => void;
}

const getProvider = (): Ethereum | undefined =>
  (globalThis as unknown as { ethereum?: Ethereum }).ethereum;

export function useWallet() {
  const { data: config } = useConfig();
  const [address, setAddress] = useState<Address | undefined>();
  const [chainId, setChainId] = useState<number | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();

  const available = typeof window !== 'undefined' && !!getProvider();

  const chain = useMemo(() => {
    if (!config) return undefined;
    return defineChain({
      id: config.chain.chainId,
      name: config.chain.chainName,
      nativeCurrency: config.chain.nativeCurrency,
      rpcUrls: { default: { http: [config.chain.rpcUrl] } },
      blockExplorers: { default: { name: 'Explorer', url: config.chain.explorerUrl } },
    });
  }, [config]);

  useEffect(() => {
    const provider = getProvider();
    if (!provider?.on) return;
    const onAccounts = (...args: unknown[]) => {
      const accounts = args[0] as string[] | undefined;
      setAddress(accounts?.[0] as Address | undefined);
    };
    const onChain = (...args: unknown[]) => setChainId(Number(args[0]));
    provider.on('accountsChanged', onAccounts);
    provider.on('chainChanged', onChain);
    return () => {
      provider.removeListener?.('accountsChanged', onAccounts);
      provider.removeListener?.('chainChanged', onChain);
    };
  }, []);

  const connect = useCallback(async (): Promise<Address | undefined> => {
    const provider = getProvider();
    if (!provider) {
      setError('No browser wallet was found. Install one, then reload this page.');
      return undefined;
    }
    setBusy(true);
    setError(undefined);
    try {
      const accounts = (await provider.request({ method: 'eth_requestAccounts' })) as string[];
      const account = accounts[0] as Address | undefined;
      setAddress(account);
      const current = Number(await provider.request({ method: 'eth_chainId' }));
      setChainId(current);
      return account;
    } catch (e) {
      // A rejected connection is a normal outcome, not a failure to report loudly.
      setError((e as { message?: string }).message ?? 'The wallet request was dismissed.');
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);

  /** Adds or switches to the configured network. */
  const ensureNetwork = useCallback(async (): Promise<boolean> => {
    const provider = getProvider();
    if (!provider || !config) return false;
    const target = `0x${config.chain.chainId.toString(16)}`;
    try {
      await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: target }] });
      setChainId(config.chain.chainId);
      return true;
    } catch (switchError) {
      // 4902: the wallet does not know this chain yet.
      if ((switchError as { code?: number }).code !== 4902) {
        setError('Switch your wallet to ' + config.chain.chainName + ' to continue.');
        return false;
      }
      try {
        await provider.request({
          method: 'wallet_addEthereumChain',
          params: [{
            chainId: target,
            chainName: config.chain.chainName,
            nativeCurrency: config.chain.nativeCurrency,
            rpcUrls: [config.chain.rpcUrl],
            blockExplorerUrls: [config.chain.explorerUrl],
          }],
        });
        setChainId(config.chain.chainId);
        return true;
      } catch {
        setError('That network could not be added to your wallet.');
        return false;
      }
    }
  }, [config]);

  /** Proves control of the address to the server. */
  const link = useCallback(async (): Promise<boolean> => {
    const provider = getProvider();
    const account = address ?? (await connect());
    if (!provider || !account) return false;

    setBusy(true);
    setError(undefined);
    try {
      const { nonce, message } = await api.post<{ nonce: string; message: string }>('/v1/auth/wallet/nonce');
      const signature = (await provider.request({
        method: 'personal_sign',
        params: [message, account],
      })) as string;
      await api.post('/v1/auth/wallet/link', { address: account, signature, nonce });
      return true;
    } catch (e) {
      setError((e as Error).message ?? 'The wallet could not be linked.');
      return false;
    } finally {
      setBusy(false);
    }
  }, [address, connect]);

  /** Submits a commitment from the learner's own wallet. */
  const createCommitment = useCallback(async (input: {
    termsHash: string; deadline: number; token: string; amount: string; value: string;
  }): Promise<string | undefined> => {
    const provider = getProvider();
    if (!provider || !config || !chain || !address) return undefined;
    if (!config.chain.contractAddress) {
      setError('No staking contract is configured for this deployment.');
      return undefined;
    }
    if (!(await ensureNetwork())) return undefined;

    setBusy(true);
    setError(undefined);
    try {
      const wallet = createWalletClient({ account: address, chain, transport: custom(provider) });
      const data = encodeFunctionData({
        abi: COMMITMENT_ABI,
        functionName: 'createCommitment',
        args: [input.termsHash as Hex, BigInt(input.deadline), input.token as Address, BigInt(input.amount)],
      });
      return await wallet.sendTransaction({
        to: config.chain.contractAddress as Address,
        data,
        value: BigInt(input.value || '0'),
      });
    } catch (e) {
      const message = (e as { shortMessage?: string; message?: string }).shortMessage
        ?? (e as Error).message ?? 'The transaction was not sent.';
      setError(/rejected|denied/i.test(message)
        ? 'You dismissed the transaction in your wallet. Nothing was staked.'
        : /insufficient/i.test(message)
          ? `That wallet does not hold enough ${config.chain.nativeCurrency.symbol} for this stake plus gas.`
          : message);
      return undefined;
    } finally {
      setBusy(false);
    }
  }, [address, chain, config, ensureNetwork]);

  return {
    available, address, chainId, busy, error,
    wrongNetwork: !!config && !!chainId && chainId !== config.chain.chainId,
    connect, link, ensureNetwork, createCommitment, clearError: () => setError(undefined),
  };
}

/** Wallet card used on the profile and during onboarding. */
export function WalletPanel() {
  const { data: me } = useMe();
  const { data: config } = useConfig();
  const wallet = useWallet();
  const toast = useToast();

  const linked = me?.profile.walletAddress;
  const verified = !!me?.profile.walletVerifiedAt;

  if (!config) return <Spinner />;

  return (
    <div className="space-y-3">
      {linked ? (
        <div className="flex flex-wrap items-center gap-3 rounded-[var(--radius-control)] border border-[var(--line)] bg-[var(--surface-2)] px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="font-mono text-[13px] text-[var(--ink)]">{shortAddress(linked)}</p>
            <p className="mt-0.5 text-[11px] text-[var(--ink-3)]">
              {verified ? 'Ownership verified by signature' : 'Not yet verified'}
            </p>
          </div>
          {verified ? <Badge tone="accent">Verified</Badge> : <Badge tone="warn">Unverified</Badge>}
          <Button
            size="sm"
            variant="ghost"
            onClick={async () => {
              await api.delete('/v1/auth/wallet');
              toast('Wallet unlinked.', 'neutral');
              window.location.reload();
            }}
          >
            Unlink
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          {!wallet.available ? (
            <Callout tone="neutral" title="No browser wallet detected">
              Learning commitments need an EVM wallet extension. Everything else in EdFirst works without one.
            </Callout>
          ) : (
            <Button
              variant="secondary"
              loading={wallet.busy}
              onClick={async () => {
                const ok = await wallet.link();
                if (ok) {
                  toast('Wallet linked and verified.', 'accent');
                  window.location.reload();
                }
              }}
            >
              Connect and verify a wallet
            </Button>
          )}
        </div>
      )}

      {wallet.error ? <Callout tone="danger">{wallet.error}</Callout> : null}

      <p className="text-[11px] leading-relaxed text-[var(--ink-3)]">
        Linking asks your wallet to sign a short message. It costs nothing, moves nothing, and authorises no
        transfer — it only proves you control the address.
        {config.mode === 'demo' ? ' In demo mode the commitment itself is simulated by the server.' : ''}
      </p>
    </div>
  );
}

export function NetworkBadge() {
  const { data: config } = useConfig();
  const wallet = useWallet();
  if (!config) return null;

  if (config.mode === 'demo') {
    return <Badge tone="simulated" title="Transactions are simulated in demo mode.">Simulated chain</Badge>;
  }
  if (wallet.wrongNetwork) {
    return <Badge tone="warn">Wrong network — switch to {config.chain.chainName}</Badge>;
  }
  return <Badge tone="neutral">{config.chain.chainName}</Badge>;
}
