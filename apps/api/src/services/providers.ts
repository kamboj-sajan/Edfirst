/**
 * Builds the provider bundle for the configured mode.
 *
 * Demo mode needs no credentials. Connected mode validates its configuration
 * as it constructs each provider, so a missing setting fails at startup with
 * the variable's name rather than deep inside a processing job.
 */
import type { ProviderBundle } from '@edfirst/core';
import { createDemoProviders } from '@edfirst/providers-demo';
import { createAwsProviders } from '@edfirst/providers-aws';
import { config } from '../config.js';
import { repositories } from '../repos/index.js';

let bundle: ProviderBundle | undefined;

export function providers(): ProviderBundle {
  if (bundle) return bundle;

  if (config.mode === 'connected') {
    bundle = createAwsProviders({
      region: config.region,
      bucket: config.bucket,
      bedrock: config.bedrock,
      openSearch: {
        node: config.openSearch.node,
        index: config.openSearch.index,
        ...(config.openSearch.username
          ? { auth: { username: config.openSearch.username, password: config.openSearch.password } }
          : {}),
      },
      snsTopicArn: config.snsTopicArn,
      chain: {
        chainId: config.chain.chainId,
        chainName: config.chain.chainName,
        rpcUrl: config.chain.rpcUrl,
        explorerUrl: config.chain.explorerUrl,
        nativeCurrency: config.chain.nativeCurrency,
        contractAddress: config.chain.contractAddress,
        settlementPrivateKey: config.chain.settlementPrivateKey,
        confirmations: config.chain.confirmations,
      },
      enableFaceSignals: config.enableFaceSignals,
    });
    return bundle;
  }

  bundle = createDemoProviders({
    dataDir: config.dataDir,
    publicBaseUrl: config.publicApiUrl,
    signingSecret: config.storageSigningSecret,
    // The in-process index reads the same chunks the repository persists, so
    // demo retrieval works against real stored content.
    loadChunks: () => repositories().allChunks(),
  });
  return bundle;
}

/** Test seam. */
export function setProviders(next: ProviderBundle | undefined): void {
  bundle = next;
}
