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

// Chain IDs and protocol addresses come from deployments.json. Wallet URLs never
// use a local proxy. Plaintext passphrase verification also uses direct URLs only.
export const CHAINS = Object.freeze({
  baseSepolia: Object.freeze({
    chainId: 84532,
    hexChainId: "0x14a34",
    name: "Base Sepolia",
    rpcs: withDevProxy("/rpc/base", basePublicRpcUrls),
    walletRpcUrls: basePublicRpcUrls,
    explorer: "https://sepolia.basescan.org",
    nativeCurrency: Object.freeze({ name: "Ether", symbol: "ETH", decimals: 18 }),
    vaultAddress: "0x0f193B7DAbBF55229742a422f5e9Ab2256cFBF11",
    callbackProxy: "0x6126201927d732fcE6B66D47949646FE522A5c22",
    authorizedReactive: "0x862f66156fD14696059A9558d3d8331577DBcF28",
  }),
  reactiveLasna: Object.freeze({
    chainId: 5318007,
    hexChainId: "0x512577",
    name: "Reactive Lasna",
    rpcs: withDevProxy("/rpc/lasna", lasnaPublicRpcUrls),
    walletRpcUrls: lasnaPublicRpcUrls,
    explorer: "https://lasna.reactscan.net",
    reactiveAddress: "0x862f66156fD14696059A9558d3d8331577DBcF28",
  }),
});

// Checked-in ABI data keeps the frontend independent of Hardhat build output.
export { VAULT_ABI, REACTIVE_ABI } from "./abi.generated.js";
