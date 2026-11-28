const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");
require("dotenv").config();

const BASE_SEPOLIA_CHAIN_ID = 84532;
const REACTIVE_LASNA_CHAIN_ID = 5318007;
const BASE_SEPOLIA_CALLBACK_PROXY = "0x476F44b11F5C942c58f4c8E3d0300E5710743585";

function loadArtifact(contractName) {
  const artifactPath = path.join(
    __dirname,
    "..",
    "artifacts",
    "src",
    `${contractName}.sol`,
    `${contractName}.json`
  );
  return JSON.parse(fs.readFileSync(artifactPath, "utf8"));
}

async function deployVaultOnBaseSepolia() {
  const rpcUrl = process.env.BASE_SEPOLIA_RPC || "https://sepolia.base.org";
  const pk = process.env.DEPLOYER_PRIVATE_KEY;
  if (!pk) throw new Error("Missing DEPLOYER_PRIVATE_KEY in .env");

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const wallet = new ethers.Wallet(pk, provider);
  const callbackProxy = process.env.CALLBACK_PROXY_ADDRESS || BASE_SEPOLIA_CALLBACK_PROXY;
  const initialReactive = process.env.INITIAL_REACTIVE_ADDRESS || ethers.ZeroAddress;

  const vaultArtifact = loadArtifact("OmniLegacyVault");
  const factory = new ethers.ContractFactory(vaultArtifact.abi, vaultArtifact.bytecode, wallet);

  console.log("Deploying OmniLegacyVault on Base Sepolia from:", wallet.address);
  const contract = await factory.deploy(callbackProxy, initialReactive);
  await contract.waitForDeployment();
  const address = await contract.getAddress();
  console.log("OmniLegacyVault deployed at:", address);
  return address;
}

async function deployReactiveOnLasna(vaultAddress) {
  const rpcUrl = process.env.REACTIVE_LASNA_RPC || "https://lasna-rpc.rnk.dev";
  const pk = process.env.DEPLOYER_PRIVATE_KEY;
  if (!pk) throw new Error("Missing DEPLOYER_PRIVATE_KEY in .env");

  const rawVault = vaultAddress || process.env.VAULT_CONTRACT_ADDRESS;
  if (!rawVault) throw new Error("Provide VAULT_CONTRACT_ADDRESS or pass it as CLI arg");
  const resolvedVault = ethers.getAddress(rawVault.trim());

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const wallet = new ethers.Wallet(pk, provider);
  const gasLimit = BigInt(process.env.CALLBACK_GAS_LIMIT || "500000");
  const fundLasna = process.env.REACTIVE_DEPLOY_VALUE_ETH || "0.05";

  const reactiveArtifact = loadArtifact("OmniLegacyReactive");
  const factory = new ethers.ContractFactory(reactiveArtifact.abi, reactiveArtifact.bytecode, wallet);

  console.log("Deploying OmniLegacyReactive on Reactive Lasna from:", wallet.address);
  const contract = await factory.deploy(
    BASE_SEPOLIA_CHAIN_ID,
    BASE_SEPOLIA_CHAIN_ID,
    resolvedVault,
    resolvedVault,
    gasLimit,
    {
      value: ethers.parseEther(fundLasna),
      gasLimit: 4000000n,
      maxPriorityFeePerGas: ethers.parseUnits("1", "gwei"),
      maxFeePerGas: ethers.parseUnits("25", "gwei"),
    }
  );
  await contract.waitForDeployment();
  const address = await contract.getAddress();
  console.log("OmniLegacyReactive deployed at:", address);
  return address;
}

async function main() {
  const target = process.argv[2];
  const arg2 = process.argv[3];

  if (target === "vault") {
    await deployVaultOnBaseSepolia();
  } else if (target === "reactive") {
    await deployReactiveOnLasna(arg2);
  } else {
    console.log("Usage:");
    console.log("  node scripts/deploy.js vault");
    console.log("  node scripts/deploy.js reactive <VAULT_ADDRESS>");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
