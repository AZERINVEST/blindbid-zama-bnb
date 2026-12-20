import * as zamaRelayerSdk from '@zama-fhe/relayer-sdk/node';

/**
 * Official BSC Testnet (Chain ID 97) Zama fhEVM Coprocessor addresses
 * sourced directly from @fhevm/solidity@0.14.9 (ZamaConfig._getBscTestnetConfig).
 */
export const ZAMA_BSC_TESTNET_CONFIG = Object.freeze({
  chainId: 97,
  networkName: 'BNB Smart Chain Testnet',
  rpcUrl: process.env.BSC_TESTNET_RPC || 'https://data-seed-prebsc-1-s1.bnbchain.org:8545',
  aclContractAddress: '0x9Adac873Ae2f737AF011f0778305Cff0B220ac36',
  coprocessorContractAddress: '0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08',
  kmsContractAddress: '0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB',
  relayerUrl: process.env.ZAMA_RELAYER_URL || 'https://relayer.testnet.zama.cloud',
});

export function getZamaRelayerMetadata() {
  return {
    package: '@zama-fhe/relayer-sdk',
    installed: true,
    exportsVerified: {
      createInstance: typeof zamaRelayerSdk.createInstance === 'function',
      FhevmHandle: typeof zamaRelayerSdk.FhevmHandle === 'function',
      PublicDecryptionProof: typeof zamaRelayerSdk.PublicDecryptionProof === 'function',
      InputProof: typeof zamaRelayerSdk.InputProof === 'function',
    },
    bscTestnet97: ZAMA_BSC_TESTNET_CONFIG,
  };
}

/**
 * Creates a live Zama fhEVM Relayer SDK instance configured for BSC Testnet (Chain ID 97)
 * when submitting real encrypted bids on-chain (e.g. from CLI/wallet scripts).
 */
export async function createBscTestnetRelayerInstance(overrides = {}) {
  const cfg = {
    chainId: ZAMA_BSC_TESTNET_CONFIG.chainId,
    network: overrides.rpcUrl || ZAMA_BSC_TESTNET_CONFIG.rpcUrl,
    aclContractAddress: ZAMA_BSC_TESTNET_CONFIG.aclContractAddress,
    kmsContractAddress: ZAMA_BSC_TESTNET_CONFIG.kmsContractAddress,
    relayerUrl: overrides.relayerUrl || ZAMA_BSC_TESTNET_CONFIG.relayerUrl,
    ...overrides,
  };
  return zamaRelayerSdk.createInstance(cfg);
}

/**
 * Encrypts a (bidAmount, maxPrice) uint64 tuple for BlindBidAuction.submitEncryptedBid()
 * using a live @zama-fhe/relayer-sdk instance.
 */
export async function encryptSealedBid({ instance, contractAddress, bidderAddress, amount, maxPrice }) {
  const input = instance.createEncryptedInput(contractAddress, bidderAddress);
  input.add64(BigInt(amount));
  input.add64(BigInt(maxPrice));
  const encrypted = await input.encrypt();
  return {
    encryptedAmountHandle: encrypted.handles[0],
    encryptedMaxPriceHandle: encrypted.handles[1],
    inputProof: encrypted.inputProof,
  };
}
