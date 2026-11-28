import deployments from '../../deployments.json' with { type: 'json' };

const origin = globalThis.window?.location?.origin;
const withDevProxy = (path, urls) => Object.freeze([
  ...(import.meta.env?.DEV && origin ? [`${origin}${path}`] : []),
  ...urls,
]);

const basePublicRpcUrls = Object.freeze([
  "https://sepolia.base.org",
  "https://base-sepolia-rpc.publicnode.com",
]);
const lasnaPublicRpcUrls = Object.freeze(["https://lasna-rpc.rnk.dev/"]);

// The manifest only changes after both deployments, authorization and funding
// are verified. Wallet URLs and passphrase verification never use a proxy.
function manifestDeployment(record, releaseVersion) {
  return Object.freeze({
    releaseVersion,
    baseSepolia: Object.freeze({
      ...record.baseSepolia,
      hexChainId: `0x${record.baseSepolia.chainId.toString(16)}`,
      name: "Base Sepolia",
      rpcs: withDevProxy("/rpc/base", basePublicRpcUrls),
      walletRpcUrls: basePublicRpcUrls,
      explorer: "https://sepolia.basescan.org",
      nativeCurrency: Object.freeze({ name: "Ether", symbol: "ETH", decimals: 18 }),
    }),
    reactiveLasna: Object.freeze({
      ...record.reactiveLasna,
      hexChainId: `0x${record.reactiveLasna.chainId.toString(16)}`,
      name: "Reactive Lasna",
      rpcs: withDevProxy("/rpc/lasna", lasnaPublicRpcUrls),
      walletRpcUrls: lasnaPublicRpcUrls,
      explorer: "https://lasna.reactscan.net",
    }),
  });
}

export const CHAINS = manifestDeployment(deployments, deployments.releaseVersion ?? 0);
export const LEGACY_DEPLOYMENT = deployments.legacy ? manifestDeployment(deployments.legacy, 0) : null;

// Never forward an arbitrary address from a URL to a wallet or an RPC.
export function deploymentFor(vaultAddress) {
  if (vaultAddress == null || vaultAddress === '') return CHAINS;
  if (typeof vaultAddress !== 'string') return null;
  return [CHAINS, LEGACY_DEPLOYMENT].find(record =>
    record?.baseSepolia.vaultAddress.toLowerCase() === vaultAddress.toLowerCase()) ?? null;
}

// Checked-in ABI data keeps the frontend independent of Hardhat build output.
export { VAULT_ABI, REACTIVE_ABI } from "./abi.generated.js";

// Historical Lasna telemetry has the same route getters, but a different
// tuple shape. Shared Base reads and owner controls have unchanged selectors.
export const LEGACY_WATCHER_READ_ABI = Object.freeze([
  'function originChainId() view returns (uint256)',
  'function destinationChainId() view returns (uint256)',
  'function vaultContract() view returns (address)',
  'function callbackRecipient() view returns (address)',
  'function callbackGasLimit() view returns (uint64)',
  'function monitoredVaults(uint256) view returns (uint64 intervalSeconds, uint64 graceSeconds, uint64 lastActiveAt, bool warning80Emitted, bool settled, bool active)',
]);
