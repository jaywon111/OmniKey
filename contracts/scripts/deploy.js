const fs = require("node:fs");
const path = require("node:path");
const { ethers } = require("ethers");

// Transactions are sent explicitly with Forge/Cast. This script has no signer.
const MANIFEST_PATH = path.resolve(__dirname, "../../deployments.json");
const BASE_CHAIN_ID = 84532;
const LASNA_CHAIN_ID = 5318007;
const PROXY = "0x476F44b11F5C942c58f4c8E3d0300E5710743585";
const SYSTEM = "0x8888888888888888888888888888888888888888";
const VAULT = "OmniLegacyVault";
const WATCHER = "OmniLegacyReactive";
const CALLBACK_GAS_LIMIT = 1_000_000n;
const MIN_LASNA_VALUE = ethers.parseEther("0.05");
const SERVICE_ABI = new ethers.Interface([
  "function depositTo(address) payable",
  "function reserves(address) view returns (uint256)",
  "function debt(address) view returns (uint256)",
]);

class VerificationError extends Error {}

function check(condition, message) {
  if (!condition) throw new VerificationError(message);
}

function sameHex(left, right) {
  return typeof left === "string" && typeof right === "string" &&
    left.toLowerCase() === right.toLowerCase();
}

function loadArtifact(name) {
  try {
    const file = path.resolve(__dirname, `../artifacts/foundry/${name}.sol/${name}.json`);
    const artifact = JSON.parse(fs.readFileSync(file, "utf8"));
    const object = artifact.bytecode.object.replace(/^0x/, "");
    if (!/^(?:[a-f\d]{2})+$/i.test(object)) throw new Error("Invalid creation bytecode");
    return { bytecode: `0x${object}`, abi: new ethers.Interface(artifact.abi) };
  } catch {
    throw new VerificationError(`Cannot read Forge artifact for ${name}. Run forge build --root contracts.`);
  }
}

function providerFor(variable, fallback, chainId) {
  const url = process.env[variable] || fallback;
  check(/^https?:\/\//i.test(url), `${variable} must be an HTTP(S) RPC URL.`);
  const request = new ethers.FetchRequest(url);
  request.timeout = 20_000;
  return new ethers.JsonRpcProvider(request, chainId, { staticNetwork: true, batchMaxCount: 1 });
}

async function readRpc(label, read) {
  try {
    return await read();
  } catch {
    // Provider errors may contain URLs or headers with credentials; do not print them.
    throw new VerificationError(`RPC could not read ${label}. Check the endpoint and try again.`);
  }
}

async function verifyNetwork(provider, expectedId, name) {
  const chainId = await readRpc(`${name} chain ID`, () => provider.send("eth_chainId", []));
  check(/^0x[a-f\d]+$/i.test(chainId) && BigInt(chainId) === BigInt(expectedId),
    `${name} RPC must report chain ID ${expectedId}.`);
}

async function minedTransaction(provider, hash, label) {
  const [tx, receipt] = await readRpc(label, () => Promise.all([
    provider.getTransaction(hash),
    provider.getTransactionReceipt(hash),
  ]));
  check(tx && receipt?.status === 1 && sameHex(tx.hash, hash) && sameHex(receipt.hash, hash) &&
    sameHex(tx.blockHash, receipt.blockHash) && sameHex(tx.from, receipt.from),
  `${label} must be a mined, successful transaction on the intended chain.`);
  return { tx, receipt };
}

function verifyCreation(deployment, artifact, args, name) {
  const { tx, receipt } = deployment;
  const address = receipt.contractAddress;
  check(address && tx.to === null && receipt.to === null &&
    sameHex(address, ethers.getCreateAddress({ from: tx.from, nonce: tx.nonce })),
  `${name} receipt must be for a direct contract creation.`);
  const input = artifact.bytecode + artifact.abi.encodeDeploy(args).slice(2);
  check(sameHex(tx.data, input), `${name} creation bytecode or constructor arguments do not match this release.`);
  return ethers.getAddress(address);
}

async function verifyRelease({ base, lasna, vaultHash, watcherHash, authHash, reserveHash }) {
  const vaultArtifact = loadArtifact(VAULT);
  const watcherArtifact = loadArtifact(WATCHER);
  await Promise.all([
    verifyNetwork(base, BASE_CHAIN_ID, "Base Sepolia"),
    verifyNetwork(lasna, LASNA_CHAIN_ID, "Reactive Lasna"),
  ]);

  const [vaultDeployment, watcherDeployment, authorization, reserveDeposit] = await Promise.all([
    minedTransaction(base, vaultHash, `${VAULT} deployment`),
    minedTransaction(lasna, watcherHash, `${WATCHER} deployment`),
    minedTransaction(base, authHash, "watcher authorization"),
    minedTransaction(base, reserveHash, "Base callback reserve deposit"),
  ]);
  const vaultAddress = verifyCreation(vaultDeployment, vaultArtifact, [PROXY, ethers.ZeroAddress], VAULT);
  const watcherAddress = verifyCreation(watcherDeployment, watcherArtifact,
    [BASE_CHAIN_ID, BASE_CHAIN_ID, vaultAddress, vaultAddress, CALLBACK_GAS_LIMIT], WATCHER);
  const deployer = ethers.getAddress(vaultDeployment.tx.from);
  check(sameHex(watcherDeployment.tx.from, deployer), "Use the same deployer for the Base and Lasna deployments.");
  check(watcherDeployment.tx.value >= MIN_LASNA_VALUE, "The watcher deployment must fund at least 0.05 lREACT.");

  const authInput = vaultArtifact.abi.encodeFunctionData("setAuthorizedReactive", [watcherAddress]);
  check(sameHex(authorization.tx.from, deployer) && sameHex(authorization.tx.to, vaultAddress) &&
    sameHex(authorization.tx.data, authInput) && authorization.tx.value === 0n &&
    authorization.tx.nonce > vaultDeployment.tx.nonce,
    "Authorization must be the Vault deployer calling setAuthorizedReactive(new Lasna watcher) after Vault creation.");
  const depositInput = SERVICE_ABI.encodeFunctionData("depositTo", [vaultAddress]);
  check(sameHex(reserveDeposit.tx.from, deployer) && sameHex(reserveDeposit.tx.to, PROXY) &&
    sameHex(reserveDeposit.tx.data, depositInput) && reserveDeposit.tx.value > 0n,
    "Reserve funding must be the deployer calling depositTo(new Vault) with ETH on the official Base proxy.");

  const [baseBlock, lasnaBlock] = await Promise.all([
    readRpc("Base Sepolia block height", () => base.getBlockNumber()),
    readRpc("Reactive Lasna block height", () => lasna.getBlockNumber()),
  ]);
  check(baseBlock >= Math.max(vaultDeployment.receipt.blockNumber, authorization.receipt.blockNumber,
    reserveDeposit.receipt.blockNumber) && lasnaBlock >= watcherDeployment.receipt.blockNumber,
  "At least one RPC is behind the confirmed transactions; retry after it catches up.");

  for (const [provider, block, name, address] of [
    [base, baseBlock, VAULT, vaultAddress], [base, baseBlock, "Base callback proxy", PROXY],
    [lasna, lasnaBlock, WATCHER, watcherAddress], [lasna, lasnaBlock, "Lasna system contract", SYSTEM],
  ]) {
    const code = await readRpc(`${name} runtime code`, () => provider.getCode(address, block));
    check(code !== "0x", `${name} has no runtime code at ${address}.`);
  }

  const vault = new ethers.Contract(vaultAddress, vaultArtifact.abi, base);
  const watcher = new ethers.Contract(watcherAddress, watcherArtifact.abi, lasna);
  const proxy = new ethers.Contract(PROXY, SERVICE_ABI, base);
  const system = new ethers.Contract(SYSTEM, SERVICE_ABI, lasna);
  const baseState = { blockTag: baseBlock };
  const lasnaState = { blockTag: lasnaBlock };
  const [service, admin, authorized] = await readRpc("Vault callback authorization", () => Promise.all([
    vault._SERVICE_PROVIDER(baseState), vault.reactiveAdmin(baseState), vault.authorizedReactive(baseState),
  ]));
  check(sameHex(service, PROXY) && sameHex(admin, deployer) && sameHex(authorized, watcherAddress),
    "Live Vault proxy, immutable admin, or authorized watcher does not match this release.");

  const [origin, destination, source, recipient, gas, watcherService] = await readRpc("watcher routing", () => Promise.all([
    watcher.originChainId(lasnaState), watcher.destinationChainId(lasnaState), watcher.vaultContract(lasnaState),
    watcher.callbackRecipient(lasnaState), watcher.callbackGasLimit(lasnaState), watcher._SERVICE_PROVIDER(lasnaState),
  ]));
  check(origin === BigInt(BASE_CHAIN_ID) && destination === BigInt(BASE_CHAIN_ID) &&
    sameHex(source, vaultAddress) && sameHex(recipient, vaultAddress) && gas === CALLBACK_GAS_LIMIT &&
    sameHex(watcherService, SYSTEM), "Live watcher routing, callback gas limit, or Lasna system does not match.");

  const [baseReserve, baseDebt, watcherBalance, watcherReserve, watcherDebt] =
    await readRpc("callback and watcher funding", () => Promise.all([
      proxy.reserves(vaultAddress, baseState), proxy.debt(vaultAddress, baseState),
      lasna.getBalance(watcherAddress, lasnaBlock), system.reserves(watcherAddress, lasnaState),
      system.debt(watcherAddress, lasnaState),
    ]));
  check(baseReserve > 0n && baseDebt === 0n, "Base Vault must have callback proxy reserves and no callback debt.");
  check(watcherBalance + watcherReserve > 0n && watcherDebt === 0n, "Lasna watcher must be funded and not in debt.");

  return {
    deployer,
    baseSepolia: {
      chainId: BASE_CHAIN_ID, vaultContract: VAULT, vaultAddress, deployTxHash: vaultDeployment.receipt.hash,
      callbackProxy: PROXY, authorizedReactive: watcherAddress,
    },
    reactiveLasna: {
      chainId: LASNA_CHAIN_ID, reactiveContract: WATCHER, reactiveAddress: watcherAddress,
      deployTxHash: watcherDeployment.receipt.hash, fundedLReact: ethers.formatEther(watcherDeployment.tx.value),
    },
  };
}

function planActivation(release) {
  const original = fs.readFileSync(MANIFEST_PATH, "utf8");
  const current = JSON.parse(original);
  check(current.protocol === "OmniKey" && (current.releaseVersion === undefined || current.releaseVersion === 0) &&
    current.legacy === undefined && current.baseSepolia?.chainId === BASE_CHAIN_ID &&
    current.reactiveLasna?.chainId === LASNA_CHAIN_ID && ethers.isAddress(current.baseSepolia.vaultAddress) &&
    ethers.isAddress(current.reactiveLasna.reactiveAddress),
  "Expected the original, unarchived release 0 in deployments.json; refusing to replace it.");
  check(!sameHex(current.baseSepolia.vaultAddress, release.baseSepolia.vaultAddress) &&
    !sameHex(current.reactiveLasna.reactiveAddress, release.reactiveLasna.reactiveAddress),
  "Release 1 requires both a new Base Vault and a new Lasna watcher.");
  const next = {
    ...current,
    releaseVersion: 1,
    updatedAt: new Date().toISOString(),
    ...release,
    legacy: { baseSepolia: current.baseSepolia, reactiveLasna: current.reactiveLasna },
  };
  return { original, next };
}

function activateManifest({ original, next }) {
  const dir = fs.mkdtempSync(path.join(path.dirname(MANIFEST_PATH), ".deployments-"));
  const temporary = path.join(dir, "deployments.json");
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { flag: "wx" });
    check(fs.readFileSync(MANIFEST_PATH, "utf8") === original,
      "deployments.json changed during verification; no activation performed.");
    fs.renameSync(temporary, MANIFEST_PATH);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const [mode, ...hashes] = process.argv.slice(2);
  if (mode === "--help" && hashes.length === 0) {
    console.log("Usage: node contracts/scripts/deploy.js verify|activate <VAULT_DEPLOY_TX> <WATCHER_DEPLOY_TX> <AUTH_TX> <BASE_RESERVE_TX>");
    return;
  }
  check((mode === "verify" || mode === "activate") && hashes.length === 4 &&
    hashes.every((value) => /^0x[a-f\d]{64}$/i.test(value)),
  "Usage: node contracts/scripts/deploy.js verify|activate <VAULT_DEPLOY_TX> <WATCHER_DEPLOY_TX> <AUTH_TX> <BASE_RESERVE_TX>");
  const [vaultHash, watcherHash, authHash, reserveHash] = hashes;
  const base = providerFor("BASE_SEPOLIA_RPC", "https://sepolia.base.org", BASE_CHAIN_ID);
  const lasna = providerFor("REACTIVE_LASNA_RPC", "https://lasna-rpc.rnk.dev/", LASNA_CHAIN_ID);
  try {
    const verified = await verifyRelease({ base, lasna, vaultHash, watcherHash, authHash, reserveHash });
    const plan = planActivation(verified);
    if (mode === "activate") {
      activateManifest(plan);
      console.log("Activated release 1 in deployments.json; previous records are under legacy.");
    } else {
      console.log("Verified release 1; deployments.json is unchanged.");
      console.log(JSON.stringify(verified, null, 2));
    }
  } finally {
    base.destroy();
    lasna.destroy();
  }
}

main().catch((error) => {
  console.error(error instanceof VerificationError ? error.message :
    "Release check failed. Check local Forge artifacts, dependencies, and deployments.json; RPC details are not printed.");
  process.exitCode = 1;
});
