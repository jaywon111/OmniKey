import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { AbiCoder, Interface, JsonRpcSigner, ZeroAddress, ZeroHash, keccak256, solidityPackedKeccak256, toQuantity, zeroPadValue } from "ethers";
import { CHAINS, LEGACY_DEPLOYMENT, LEGACY_WATCHER_READ_ABI, REACTIVE_ABI, VAULT_ABI, deploymentFor } from "../src/config.js";
import {
  creationFromReceipt, describeTransactionError, getVaultSigner, getWalletProvider, listOwnerVaults, mintedTickets, readTicket,
  readVault, readWalletChainId, readWatcher, requireToken, resolveCreationFromTxHash, submitVaultAction, submitVaultCreation, switchVaultNetwork,
  toUserError, tokenFor, vaultFor, verifyVaultPassphrase,
} from "../src/chain.js";

const BASE = CHAINS.baseSepolia;
const LASNA = CHAINS.reactiveLasna;
const VAULT = new Interface(VAULT_ABI);
const REACTIVE = new Interface(REACTIVE_ABI);
const LEGACY_WATCHER = new Interface(LEGACY_WATCHER_READ_ABI);
const OWNER = "0x1111111111111111111111111111111111111111";
const HEIR = "0x2222222222222222222222222222222222222222";
const OTHER = "0x3333333333333333333333333333333333333333";
const TOKEN_ADDRESS = "0x4444444444444444444444444444444444444444";
const TOKEN = tokenFor(TOKEN_ADDRESS).interface;
const BLOCK = "0xabc";
const TIMESTAMP = "0x68000000";
const VAULT_ID = 9007199254740995n;
const NOTE = "0x010203";

function result(iface, fn, values) {
  return { result: iface.encodeFunctionResult(fn, values) };
}

function revert(name, args = []) {
  return { error: { code: 3, message: "execution reverted", data: VAULT.encodeErrorResult(name, args) } };
}

function useRpc(t, handle) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const payload = JSON.parse(new TextDecoder().decode(init.body));
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    assert.equal(Array.isArray(payload), false, "Some public RPCs do not support batching");
    assert.ok(["eth_chainId", "eth_blockNumber", "eth_getBlockByNumber", "eth_getCode", "eth_getBalance",
      "eth_getStorageAt", "eth_getLogs", "eth_getTransactionReceipt", "eth_call"].includes(payload.method),
      `Unexpected RPC method ${payload.method}`);
    calls.push({ url, ...payload });
    const response = await handle(url, payload, init.signal);
    if (response instanceof Response) return response;
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: payload.id, ...response }));
  });
  return calls;
}

function baseRpc(payload) {
  switch (payload.method) {
    case "eth_chainId": return { result: BASE.hexChainId };
    case "eth_getBlockByNumber":
      assert.deepEqual(payload.params, ["latest", false]);
      return { result: { number: BLOCK, timestamp: TIMESTAMP } };
    case "eth_call": {
      const [{ to, data }, blockTag] = payload.params;
      assert.equal(to.toLowerCase(), BASE.vaultAddress.toLowerCase());
      assert.equal(blockTag, BLOCK);
      const method = VAULT.parseTransaction({ data });
      switch (method.name) {
        case "getVaultSummary":
          if (method.args[0] !== VAULT_ID) return revert("VaultNotFound");
          return result(VAULT, method.name, [OWNER, 600n, 120n, 123n, true, 1, 19n, 2n]);
        case "settlementRequested": return result(VAULT, method.name, [true]);
        case "settlementRequestedAt": return result(VAULT, method.name, [0x67fffff0n]);
        case "SETTLEMENT_RETRY_SECONDS": return result(VAULT, method.name, [60n]);
        case "getEncryptedPayload": {
          const idx = method.args[1];
          return result(VAULT, method.name, [NOTE, idx === 0n ? "0xbeef" : "0x", idx === 0n ? 7000 : 3000,
            idx === 0n ? HEIR : OTHER]);
        }
        case "ticketToVault": {
          const id = method.args[0];
          return result(VAULT, method.name, [id === 3n ? 0n : id === 4n ? 66n : VAULT_ID]);
        }
        case "ownerOf": {
          const id = method.args[0];
          return id === 1n || id === 4n ? result(VAULT, method.name, [HEIR]) : revert("ERC721NonexistentToken", [id]);
        }
        default: throw new Error(`Unexpected vault selector: ${method?.name}`);
      }
    }
    default: throw new Error(`Unexpected Base method: ${payload.method}`);
  }
}

function lasnaRpc(payload) {
  switch (payload.method) {
    case "eth_chainId": return { result: LASNA.hexChainId };
    case "eth_getBlockByNumber": return { result: { number: BLOCK, timestamp: TIMESTAMP } };
    case "eth_getBalance":
      assert.equal(payload.params[0].toLowerCase(), LASNA.reactiveAddress.toLowerCase());
      assert.equal(payload.params[1], BLOCK);
      return { result: "0x2" };
    case "eth_call": {
      const [{ to, data }, blockTag] = payload.params;
      assert.equal(to.toLowerCase(), LASNA.reactiveAddress.toLowerCase());
      assert.equal(blockTag, BLOCK);
      const iface = REACTIVE;
      const { name } = iface.parseTransaction({ data });
      const values = {
        originChainId: [BASE.chainId], destinationChainId: [BASE.chainId],
        vaultContract: [BASE.vaultAddress], callbackRecipient: [BASE.vaultAddress], callbackGasLimit: [500_000],
        monitoredVaults: [0, 0, 0, 0, false, false, false, false, 0, 0],
      };
      return result(iface, name, values[name]);
    }
    default: throw new Error(`Unexpected Lasna method: ${payload.method}`);
  }
}

function useWallet(t, request) {
  const saved = globalThis.window;
  globalThis.window = { ethereum: { request } };
  t.after(() => {
    if (saved === undefined) delete globalThis.window;
    else globalThis.window = saved;
  });
}

async function currentArtifact(contractName) {
  const root = new URL("../../contracts/", import.meta.url);
  const sourceName = `src/${contractName}.sol`;
  const folder = new URL(`artifacts/${sourceName}/`, root);
  try {
    const debug = JSON.parse(await readFile(new URL(`${contractName}.dbg.json`, folder), "utf8"));
    const build = JSON.parse(await readFile(new URL(debug.buildInfo, folder), "utf8"));
    const source = await readFile(new URL(sourceName, root), "utf8");
    if (build.input.sources[sourceName]?.content !== source) return null;
    return JSON.parse(await readFile(new URL(`${contractName}.json`, folder), "utf8"));
  } catch (error) {
    // A frontend-only checkout need not have a current Solidity build cache.
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

for (const [name, abi] of [["OmniLegacyVault", VAULT_ABI], ["OmniLegacyReactive", REACTIVE_ABI]]) {
  test(`${name} frontend ABI parses and matches the current compiled artifact when available`, async (t) => {
    const iface = new Interface(abi);
    assert.equal(iface.fragments.length, abi.length, "ethers should parse every ABI entry");
    if (name === "OmniLegacyVault") {
      const event = iface.getEvent("OwnerActivityRecorded(uint256,uint64,uint64)");
      assert.deepEqual(event?.inputs.map(input => input.indexed), [true, false, false]);
      assert.ok(iface.hasFunction("onSyncOwnerActivity(address,uint256,uint64,uint64)"));
    } else {
      assert.ok(iface.hasEvent("CallbackDispatched(uint256,string,bytes)"));
    }
    const compiled = await currentArtifact(name);
    if (compiled) assert.deepEqual(abi, compiled.abi);
    else t.diagnostic("No current Hardhat artifact; compile the contracts to check raw ABI equality.");
  });
}

test("known deployment chain IDs and addresses are exact", async () => {
  const deployments = JSON.parse(await readFile(new URL("../../deployments-v1.json", import.meta.url), "utf8"));
  assert.equal(CHAINS.releaseVersion, 1);
  assert.equal(deploymentFor(LEGACY_DEPLOYMENT.baseSepolia.vaultAddress).releaseVersion, 0);
  assert.equal(deploymentFor(OTHER), null);
  assert.equal(BASE.chainId, deployments.baseSepolia.chainId);
  assert.equal(BASE.vaultAddress, deployments.baseSepolia.vaultAddress);
  assert.equal(BASE.callbackProxy, deployments.baseSepolia.callbackProxy);
  assert.equal(BASE.authorizedReactive, deployments.baseSepolia.authorizedReactive);
  assert.equal(LASNA.chainId, deployments.reactiveLasna.chainId);
  assert.equal(LASNA.reactiveAddress, deployments.reactiveLasna.reactiveAddress);
});

test("readVault uses one Base snapshot, distinct vault/beneficiary ownership and no Lasna RPC", async (t) => {
  const calls = useRpc(t, (url, payload) => {
    assert.equal(url, BASE.rpcs[0]);
    return baseRpc(payload);
  });
  assert.deepEqual(await readVault(VAULT_ID.toString()), {
    id: VAULT_ID, owner: OWNER, intervalSeconds: 600, graceSeconds: 120, lastActiveAt: 123,
    sweepAllApproved: true, status: 1, ethEscrowed: 19n,
    contractAddress: BASE.vaultAddress, settlementRequested: true,
    releaseVersion: 1, requestedAt: 0x67fffff0,
    retryAt: 0x67fffff0 + 60, blockTime: Number(TIMESTAMP),
    encryptedNote: NOTE, beneficiaries: [
      { account: HEIR, shareBps: 7000, encryptedShard: "0xbeef" },
      { account: OTHER, shareBps: 3000, encryptedShard: "0x" },
    ],
  });
  assert.equal(calls.filter(({ method }) => method === "eth_call").length, 6);
});

test("checks the deployed vault's current passphrase hash without sending the words or a candidate hash", async (t) => {
  const words = "cedar  órbit cobalt";
  const replacement = "violet ember canopy";
  let stored = solidityPackedKeccak256(["string"], [words]);
  // v1 _vaults is slot 10 and the passphrase is the third word of VaultConfig.
  const entry = BigInt(keccak256(AbiCoder.defaultAbiCoder().encode(["uint256", "uint256"], [VAULT_ID, 10n])));
  const slot = toQuantity(entry + 2n);
  const calls = useRpc(t, (_url, request) => {
    if (request.method === "eth_getStorageAt") {
      assert.deepEqual(request.params, [BASE.vaultAddress.toLowerCase(), slot, BLOCK]);
      return { result: stored };
    }
    if (request.method === "eth_call") {
      assert.equal(VAULT.parseTransaction({ data: request.params[0].data }).name, "getVaultSummary");
    }
    return baseRpc(request);
  });
  assert.equal(await verifyVaultPassphrase(VAULT_ID, `  ${words}  `), "match");
  assert.equal(await verifyVaultPassphrase(VAULT_ID, "cedar órbit cobalt"), "mismatch");
  stored = solidityPackedKeccak256(["string"], [replacement]);
  assert.equal(await verifyVaultPassphrase(VAULT_ID, words), "mismatch");
  assert.equal(await verifyVaultPassphrase(VAULT_ID, replacement), "match");
  stored = ZeroHash;
  assert.equal(await verifyVaultPassphrase(VAULT_ID, words), "not-set");
  await assert.rejects(verifyVaultPassphrase(777n, words), { code: "VAULT_NOT_FOUND" });
  assert.equal(calls.filter(({ method }) => method === "eth_getStorageAt").length, 5);
});

test("Base falls back from a wrong chain but not from a confirmed missing vault", async (t) => {
  const calls = useRpc(t, (url, payload) => {
    if (url === BASE.rpcs[0]) return { result: "0x1" };
    return baseRpc(payload);
  });
  assert.equal((await readVault(VAULT_ID)).id, VAULT_ID);
  assert.deepEqual(calls.filter(({ url }) => url === BASE.rpcs[0]).map(({ method }) => method), ["eth_chainId"]);
  calls.length = 0;
  await assert.rejects(readVault(777n), { code: "VAULT_NOT_FOUND" });
  assert.equal(calls.filter(({ method }) => method === "eth_call").length, 1);
});

test("a stalled endpoint is aborted before fallback", async (t) => {
  const realSetTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (fn, ms, ...args) => realSetTimeout(fn, ms === 20_000 ? 180 : ms, ...args));
  let aborted = false;
  useRpc(t, (url, payload, signal) => {
    if (url !== BASE.rpcs[0]) return baseRpc(payload);
    return new Promise((_, reject) => signal.addEventListener("abort", () => {
      aborted = true;
      reject(new Error("aborted"));
    }, { once: true }));
  });
  assert.equal((await readVault(VAULT_ID)).id, VAULT_ID);
  assert.equal(aborted, true);
});

test("no revert payload or a transport error does not masquerade as a missing vault or ticket", async (t) => {
  useRpc(t, (_, payload) => {
    if (payload.method === "eth_call") return { error: { code: -32000, message: "upstream unavailable" } };
    return baseRpc(payload);
  });
  await assert.rejects(readVault(17n), { code: "BASE_RPC_UNAVAILABLE" });
  await assert.rejects(readTicket(3n, VAULT_ID), { code: "BASE_RPC_UNAVAILABLE" });
});

test("readTicket distinguishes issued, burned, missing, and wrong-vault", async (t) => {
  useRpc(t, (_, payload) => baseRpc(payload));
  assert.deepEqual(await readTicket(1n, VAULT_ID), { owner: HEIR, status: "issued", vaultId: VAULT_ID });
  assert.deepEqual(await readTicket(2n, VAULT_ID), { owner: null, status: "burned", vaultId: VAULT_ID });
  assert.deepEqual(await readTicket(3n, VAULT_ID), { owner: null, status: "missing", vaultId: 0n });
  assert.deepEqual(await readTicket(4n, VAULT_ID), { owner: HEIR, status: "wrong-vault", vaultId: 66n });
});

test("Lasna diagnostics are independent and report inactive/default monitor telemetry honestly", async (t) => {
  const calls = useRpc(t, (url, payload) => {
    assert.equal(url, LASNA.rpcs[0]);
    return lasnaRpc(payload);
  });
  assert.deepEqual(await readWatcher(VAULT_ID), {
    id: VAULT_ID, blockTime: Number(TIMESTAMP), originChainId: 84532n, destinationChainId: 84532n,
    vaultContract: BASE.vaultAddress, callbackRecipient: BASE.vaultAddress, callbackGasLimit: 500_000n, balance: 2n, matchesDeployment: true,
    monitored: { intervalSeconds: 0n, graceSeconds: 0n, lastActiveAt: 0n, timerVersion: 0n, warningDispatched: false,
      settled: false, active: false, closed: false, lastRequestAt: 0n, lastRequestVersion: 0n },
  });
  assert.ok(calls.every(({ url }) => url !== BASE.rpcs[0]));
});

test("a historical watcher link still decodes the six-field legacy record", async (t) => {
  const legacy = LEGACY_DEPLOYMENT;
  useRpc(t, (_url, payload) => {
    if (payload.method === 'eth_getBalance') return { result: '0x0' };
    if (payload.method === 'eth_call') {
      const [{ to, data }] = payload.params;
      assert.equal(to.toLowerCase(), legacy.reactiveLasna.reactiveAddress.toLowerCase());
      const { name } = LEGACY_WATCHER.parseTransaction({ data });
      const values = { originChainId: [84532], destinationChainId: [84532], callbackGasLimit: [500000],
        vaultContract: [legacy.baseSepolia.vaultAddress], callbackRecipient: [legacy.baseSepolia.vaultAddress],
        monitoredVaults: [600, 60, 1555, true, false, true] };
      return result(LEGACY_WATCHER, name, values[name]);
    }
    return lasnaRpc(payload);
  });
  const read = await readWatcher(VAULT_ID, legacy.baseSepolia.vaultAddress);
  assert.equal(read.matchesDeployment, true);
  assert.deepEqual(read.monitored, { intervalSeconds: 600n, graceSeconds: 60n, lastActiveAt: 1555n,
    warning80Emitted: true, settled: false, active: true });
});

test("Lasna failures do not prevent concurrent Base reads", async (t) => {
  useRpc(t, (url, payload) => {
    if (LASNA.rpcs.includes(url)) throw new Error("offline");
    return baseRpc(payload);
  });
  const [vault, watcher] = await Promise.allSettled([readVault(VAULT_ID), readWatcher(VAULT_ID)]);
  assert.equal(vault.value.id, VAULT_ID);
  assert.equal(watcher.reason.code, "LASNA_RPC_UNAVAILABLE");
});

test("receipt decoding uses indexed VaultCreated owner and only vault-address ERC721 mints", () => {
  const event = (name, values, address = BASE.vaultAddress) => ({ address, ...VAULT.encodeEventLog(name, values) });
  const created = event("VaultCreated", [VAULT_ID, OWNER, 600n, 120n, 2n, ZeroHash]);
  assert.equal(created.topics.length, 3);
  assert.equal(created.data.length, 2 + 4 * 64);
  const receipt = { status: 1, logs: [
    event("Transfer", [ZeroAddress, OTHER, 8n], OTHER),
    event("Transfer", [HEIR, ZeroAddress, 1n]),
    event("Transfer", [ZeroAddress, HEIR, 2n]),
    event("Transfer", [ZeroAddress, OTHER, 3n], BASE.vaultAddress.toLowerCase()),
    event("VaultCreated", [777n, OWNER, 600n, 120n, 2n, ZeroHash], OTHER),
    created,
  ] };
  const tickets = [{ id: 2n, account: HEIR }, { id: 3n, account: OTHER }];
  assert.deepEqual(creationFromReceipt(receipt), { id: VAULT_ID, tickets });
  assert.deepEqual(mintedTickets(receipt), tickets);
  assert.throws(() => creationFromReceipt({ logs: [...receipt.logs, created] }), { code: "CREATION_NOT_IDENTIFIED" });
  assert.throws(() => mintedTickets({ ...receipt, status: 0 }), { code: "BAD_RECEIPT" });
});

test("owner discovery filters indexed creation events and also opens a saved numeric vault ID", async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: () => JSON.stringify([
      { vaultAddress: 42, vaultId: "7" },
      { vaultAddress: OTHER, vaultId: "5" },
      { vaultId: "6" }, // Historical, unqualified activity cannot identify a v1 vault.
      { vaultAddress: BASE.vaultAddress.toLowerCase(), vaultId: `00${VAULT_ID}` },
    ]),
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  let includeCreation = false;
  const creation = (id, owner) => ({ address: BASE.vaultAddress, ...VAULT.encodeEventLog("VaultCreated", [id, owner, 600n, 120n, 2n, ZeroHash]) });
  const calls = useRpc(t, (_url, payload) => {
    if (payload.method === "eth_blockNumber") return { result: BLOCK };
    if (payload.method === "eth_getLogs") {
      assert.deepEqual(payload.params, [{ address: BASE.vaultAddress,
        topics: [VAULT.getEvent("VaultCreated").topicHash, null, zeroPadValue(OWNER, 32)], fromBlock: "0x0", toBlock: BLOCK }]);
      return { result: [creation(8n, OTHER), ...(includeCreation ? [creation(VAULT_ID, OWNER)] : [])] };
    }
    return baseRpc(payload);
  });
  assert.deepEqual((await listOwnerVaults(OWNER)).map(vault => vault.id), [VAULT_ID], "a saved vault remains discoverable outside the recent window");
  includeCreation = true;
  assert.deepEqual((await listOwnerVaults(OWNER)).map(vault => vault.id), [VAULT_ID], "a saved vault and its log produce just one entry");
  const idsRead = calls.filter(({ method, params }) => method === "eth_call" && params[0].data.startsWith(VAULT.getFunction("getVaultSummary").selector));
  assert.equal(idsRead.length, 2, "ignore unrelated owners and other deployments");
});

test("receipt recovery opens the vault only from a confirmed creation on the requested contract", async (t) => {
  const hash = `0x${"11".repeat(32)}`;
  const creation = { address: BASE.vaultAddress, ...VAULT.encodeEventLog("VaultCreated", [VAULT_ID, OWNER, 600n, 120n, 1n, ZeroHash]) };
  const mint = { address: BASE.vaultAddress, ...VAULT.encodeEventLog("Transfer", [ZeroAddress, HEIR, 3n]) };
  let raw = null;
  useRpc(t, (_url, { method, params }) => {
    if (method === "eth_chainId") return { result: BASE.hexChainId };
    assert.equal(method, "eth_getTransactionReceipt");
    assert.deepEqual(params, [hash]);
    return { result: raw };
  });
  await assert.rejects(resolveCreationFromTxHash(hash, BASE.vaultAddress), { code: "RECEIPT_PENDING" });
  raw = { status: "0x1", transactionHash: hash, logs: [creation, mint] };
  assert.deepEqual(await resolveCreationFromTxHash(hash, BASE.vaultAddress), { id: VAULT_ID, tickets: [{ id: 3n, account: HEIR }] });
  raw.logs = [creation];
  assert.deepEqual(await resolveCreationFromTxHash(hash, BASE.vaultAddress), { id: VAULT_ID, tickets: [] });
  raw.logs = [{ ...creation, address: OTHER }];
  await assert.rejects(resolveCreationFromTxHash(hash, BASE.vaultAddress), { code: "CREATION_NOT_IDENTIFIED" });
  raw.status = "0x0";
  await assert.rejects(resolveCreationFromTxHash(hash, BASE.vaultAddress), { code: "TRANSACTION_REVERTED" });
});

test("wallet adds/switches Base with native currency, checks active account, and refuses a stale signer", async (t) => {
  let chainId = "0x1";
  let account = OWNER;
  let known = false;
  const calls = [];
  useWallet(t, async ({ method, params }) => {
    calls.push({ method, params });
    switch (method) {
      case "eth_accounts": return [account, OWNER];
      case "eth_chainId": return chainId;
      case "wallet_switchEthereumChain":
        assert.deepEqual(params, [{ chainId: BASE.hexChainId }]);
        if (!known) throw { code: -32603, data: { originalError: { code: 4902 } } };
        chainId = BASE.hexChainId;
        return null;
      case "wallet_addEthereumChain":
        assert.deepEqual(params, [{ chainId: BASE.hexChainId, chainName: BASE.name, rpcUrls: BASE.walletRpcUrls,
          nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, blockExplorerUrls: [BASE.explorer] }]);
        known = true; // Deliberately does not switch the chain automatically.
        return null;
      default: throw new Error(`Unexpected wallet method: ${method}`);
    }
  });
  assert.equal(getWalletProvider(), globalThis.window.ethereum);
  const signer = await getVaultSigner(OWNER);
  assert.ok(signer instanceof JsonRpcSigner);
  assert.equal(await signer.getAddress(), OWNER);
  assert.equal(vaultFor(signer).target, BASE.vaultAddress);
  assert.equal(calls.filter(({ method }) => method === "wallet_switchEthereumChain").length, 2);
  account = OTHER;
  await assert.rejects(getVaultSigner(OWNER), { code: "WALLET_ACCOUNT_CHANGED" });
  await assert.rejects(signer.sendUncheckedTransaction({ to: BASE.vaultAddress }), { code: "WALLET_ACCOUNT_CHANGED" });
  chainId = "0x1";
  await assert.rejects(signer.sendUncheckedTransaction({ to: BASE.vaultAddress }), { code: "WALLET_WRONG_CHAIN" });
  assert.ok(calls.every(({ method }) => method !== "eth_sendTransaction"));
});

test("a rejected wallet switch is not mistaken for a chain that needs adding", async (t) => {
  const methods = [];
  useWallet(t, async ({ method }) => {
    methods.push(method);
    switch (method) {
      case "eth_accounts": return [OWNER];
      case "eth_chainId": return "0x1";
      case "wallet_switchEthereumChain": throw { code: 4001, message: "not shown" };
      default: throw new Error(`Unexpected wallet method: ${method}`);
    }
  });
  await assert.rejects(getVaultSigner(OWNER), { code: "ACTION_REJECTED" });
  assert.equal(methods.includes("wallet_addEthereumChain"), false);
});

test("ERC20 helper checks bytecode and returns on-chain allowance without any approval writes", async (t) => {
  useRpc(t, (_, payload) => {
    if (payload.method === "eth_chainId") return { result: BASE.hexChainId };
    const [param] = payload.params;
    if (payload.method === "eth_getCode") return { result: param === TOKEN_ADDRESS ? "0x6000" : "0x" };
    assert.equal(payload.method, "eth_call");
    assert.equal(param.to.toLowerCase(), TOKEN_ADDRESS.toLowerCase());
    const { name, args } = TOKEN.parseTransaction(param);
    assert.equal(name, "allowance");
    assert.equal(args[0], OWNER);
    assert.equal(args[1], BASE.vaultAddress);
    return result(TOKEN, name, [581n]);
  });
  const token = await requireToken(TOKEN_ADDRESS);
  assert.equal(await token.allowance(OWNER, BASE.vaultAddress), 581n);
  await assert.rejects(requireToken(OTHER), { code: "TOKEN_NO_CODE" });
  await assert.rejects(requireToken(ZeroAddress), { code: "INVALID_TOKEN_ADDRESS" });
});

test("user-facing error mapping never copies revert data or parameters", () => {
  const secret = "mock error detail that must not be copied";
  assert.equal(toUserError({ code: "CALL_EXCEPTION", data: VAULT.encodeErrorResult("NotVaultOwner"), message: secret }),
    "Only the vault owner can do this.");
  assert.equal(toUserError({ code: "CALL_EXCEPTION", data: "0x", reason: secret, message: secret }, "Safe fallback"),
    "Safe fallback");
});

test("wallet chain reads distinguish no wallet from a failed RPC, and standalone switching does not connect", async (t) => {
  assert.equal(await readWalletChainId(), null);
  let chain = "0x1";
  let unavailable = false;
  const methods = [];
  useWallet(t, async ({ method, params }) => {
    methods.push(method);
    if (method === "eth_chainId") {
      if (unavailable) throw { message: "Internal JSON-RPC error.", data: { originalError: { reason: "Wallet RPC is offline" } } };
      return chain;
    }
    if (method === "eth_accounts") return [];
    if (method === "wallet_switchEthereumChain") {
      assert.deepEqual(params, [{ chainId: BASE.hexChainId }]);
      chain = BASE.hexChainId;
      return null;
    }
    assert.fail(`Unexpected wallet method: ${method}`);
  });
  assert.equal(await readWalletChainId(), 1);
  await assert.rejects(getVaultSigner(undefined, { switchNetwork: false }), { code: "WALLET_DISCONNECTED" });
  assert.equal(await switchVaultNetwork(), BASE.chainId);
  assert.equal(await readWalletChainId(), BASE.chainId);
  unavailable = true;
  await assert.rejects(readWalletChainId(), (error) => {
    assert.equal(error.code, "WALLET_ERROR");
    assert.match(describeTransactionError(error, { action: "connect" }), /Wallet RPC is offline/);
    return true;
  });
  assert.deepEqual(methods.filter((method) => !["eth_accounts", "eth_chainId"].includes(method)), ["wallet_switchEthereumChain"]);
});

test("standalone switch rechecks that the chain and expected account really stayed selected", async (t) => {
  let chain = "0x1";
  let account = OWNER;
  let actuallySwitch = false;
  useWallet(t, async ({ method }) => {
    if (method === "eth_accounts") return [account];
    if (method === "eth_chainId") return chain;
    if (method === "wallet_switchEthereumChain") {
      if (actuallySwitch) { chain = BASE.hexChainId; account = OTHER; }
      return null;
    }
    assert.fail(`Unexpected wallet method: ${method}`);
  });
  await assert.rejects(switchVaultNetwork(OWNER), { code: "WALLET_WRONG_CHAIN" });
  actuallySwitch = true;
  await assert.rejects(switchVaultNetwork(OWNER), { code: "WALLET_ACCOUNT_CHANGED" });
});

const CREATE_FIELDS = {
  interval: 60n, grace: 30n, encryptedNote: NOTE,
  sweep: true, accounts: [HEIR, OTHER], shares: [7000, 3000], shards: ["0xbeef", "0x"], value: 123n,
};
const CREATE_GAS = 220_000n;
const GAS_PRICE = 5n;
const TX_HASH = `0x${"a2".repeat(32)}`;

function useCreationWallet(t, overrides = {}, { allowPublicBalanceRead = false } = {}) {
  const calls = [];
  if (!allowPublicBalanceRead) {
    const publicRequests = t.mock.method(globalThis, "fetch", () => assert.fail("Creation must use the wallet unless its balance read fails"));
    t.after(() => assert.equal(publicRequests.mock.callCount(), 0));
  }
  useWallet(t, async (request) => {
    const { method, params } = request;
    calls.push(request);
    if (Object.hasOwn(overrides, method)) return overrides[method](params);
    switch (method) {
      case "eth_accounts": return [OWNER];
      case "eth_chainId": return BASE.hexChainId;
      case "eth_getCode":
        assert.ok([BASE.vaultAddress.toLowerCase(), TOKEN_ADDRESS].includes(params[0]));
        assert.equal(params[1], "latest");
        return "0x6000";
      case "eth_getBalance":
        assert.deepEqual(params, [OWNER, "latest"]);
        return "0x10000000";
      case "eth_estimateGas": return toQuantity(CREATE_GAS);
      case "eth_gasPrice": return toQuantity(GAS_PRICE);
      default: assert.fail(`Unexpected wallet method: ${method}`);
    }
  });
  return calls;
}

function assertNoCreationPrompt(calls) {
  assert.ok(calls.every(({ method }) => !["eth_sendTransaction", "eth_requestAccounts", "wallet_switchEthereumChain", "wallet_addEthereumChain"].includes(method)));
}

test("creation sends exact Quick Test calldata with a passphrase hash and returns before wallet indexing", async (t) => {
  const passphraseHash = solidityPackedKeccak256(["string"], ["cedar orbit cobalt"]);
  let rpcReceipt = null;
  const calls = useCreationWallet(t, {
    eth_sendTransaction: () => TX_HASH,
    eth_getTransactionReceipt: (params) => {
      assert.deepEqual(params, [TX_HASH]);
      return rpcReceipt;
    },
  });
  const signer = await getVaultSigner(OWNER, { switchNetwork: false });
  const response = await submitVaultCreation(signer, {
    ...CREATE_FIELDS, listedTokens: [TOKEN_ADDRESS], passphraseHash,
  });
  assert.equal(response.hash, TX_HASH);
  assert.ok(calls.every(({ method }) => !["eth_getTransactionByHash", "eth_getTransactionReceipt", "eth_blockNumber"].includes(method)));

  const estimates = calls.filter(({ method }) => method === "eth_estimateGas");
  assert.equal(estimates.length, 1);
  const [estimated] = estimates[0].params;
  const sent = calls.filter(({ method }) => method === "eth_sendTransaction");
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].params, [{ ...estimated, gas: toQuantity(CREATE_GAS), chainId: BASE.hexChainId }]);
  assert.equal(estimated.from, OWNER);
  assert.equal(estimated.to, BASE.vaultAddress.toLowerCase());
  assert.equal(BigInt(estimated.value), CREATE_FIELDS.value);
  const decoded = VAULT.parseTransaction(estimated);
  assert.equal(decoded.name, "createVault");
  assert.deepEqual(decoded.args.toArray(true), [60n, 30n, passphraseHash, NOTE, true,
    [HEIR, OTHER], [7000n, 3000n], ["0xbeef", "0x"], [TOKEN_ADDRESS]]);
  assert.ok(calls.some(({ method, params }) => method === "eth_getCode" && params[0] === TOKEN_ADDRESS));
  assert.ok(calls.findIndex(({ method }) => method === "eth_gasPrice") < calls.indexOf(sent[0]));

  assert.equal(await response.wait(0, 500), null);
  const event = (name, values) => ({ address: BASE.vaultAddress, ...VAULT.encodeEventLog(name, values) });
  rpcReceipt = { transactionHash: TX_HASH, blockNumber: BLOCK, status: "0x1", logs: [
    event("Transfer", [ZeroAddress, HEIR, 1n]), event("Transfer", [ZeroAddress, OTHER, 2n]),
    event("VaultCreated", [VAULT_ID, OWNER, 60n, 30n, 2n, passphraseHash]),
  ] };
  const receipt = await response.wait(1, 500);
  assert.equal(receipt.hash, TX_HASH);
  assert.equal(receipt.status, 1);
  assert.deepEqual(creationFromReceipt(receipt), { id: VAULT_ID, tickets: [{ id: 1n, account: HEIR }, { id: 2n, account: OTHER }] });
});

test("a check-in returns the hash before wallet indexing and confirms from the receipt", async (t) => {
  let sent = 0;
  const calls = useCreationWallet(t, {
    eth_sendTransaction: ([tx]) => {
      sent += 1;
      assert.equal(tx.to, BASE.vaultAddress.toLowerCase());
      assert.equal(tx.chainId, BASE.hexChainId);
      assert.equal(tx.data, VAULT.encodeFunctionData("ping", [VAULT_ID]));
      return TX_HASH;
    },
    eth_getTransactionReceipt: (params) => {
      assert.deepEqual(params, [TX_HASH]);
      return { transactionHash: TX_HASH, blockNumber: BLOCK, status: "0x1", logs: [] };
    },
  });
  const signer = await getVaultSigner(OWNER, { switchNetwork: false });
  const response = await submitVaultAction(signer, vaultFor(signer).ping, VAULT_ID);
  assert.equal(response.hash, TX_HASH);
  assert.equal(calls.some(({ method }) => method === "eth_getTransactionReceipt"), false);
  assert.equal((await response.wait(1, 500)).status, 1);
  assert.equal(sent, 1);
});

test("a failed receipt is retained and a decoded same-block creation replay is labeled diagnostic", async (t) => {
  const data = VAULT.encodeErrorResult("InvalidBeneficiaries");
  let replayCanDecode = true;
  const calls = useCreationWallet(t, {
    eth_sendTransaction: () => TX_HASH,
    eth_getTransactionReceipt: () => ({ transactionHash: TX_HASH, blockNumber: BLOCK, status: "0x0", logs: [] }),
    eth_call: () => { throw { code: -32603, data: replayCanDecode ? data : "0x", message: "execution reverted" }; },
  });
  const signer = await getVaultSigner(OWNER, { switchNetwork: false });
  const response = await submitVaultCreation(signer, CREATE_FIELDS);
  await assert.rejects(response.wait(1, 500), (error) => {
    assert.equal(error.receipt.hash, TX_HASH);
    assert.equal(error.receipt.status, 0);
    assert.match(describeTransactionError(error), /Diagnostic replay at the receipt block \(not the original failure\): InvalidBeneficiaries\(\)/);
    return true;
  });
  const [estimate] = calls.find(({ method }) => method === "eth_estimateGas").params;
  assert.deepEqual(calls.find(({ method }) => method === "eth_call").params, [estimate, BLOCK]);
  replayCanDecode = false;
  await assert.rejects(response.wait(1, 500), (error) => {
    assert.equal(error.receipt.status, 0);
    assert.match(describeTransactionError(error), /The receipt does not include a revert reason/);
    return true;
  });
  assert.equal(calls.filter(({ method }) => method === "eth_sendTransaction").length, 1);
});

test("verification and creation with a stale chain reject without switching, simulating or sending", async (t) => {
  let chain = "0x1";
  const calls = useCreationWallet(t, { eth_chainId: () => chain });
  await assert.rejects(getVaultSigner(OWNER, { switchNetwork: false }), { code: "WALLET_WRONG_CHAIN" });
  chain = BASE.hexChainId;
  const signer = await getVaultSigner(OWNER, { switchNetwork: false });
  chain = "0x1";
  await assert.rejects(submitVaultCreation(signer, CREATE_FIELDS), { code: "WALLET_WRONG_CHAIN" });
  assert.ok(calls.every(({ method }) => ["eth_chainId", "eth_accounts"].includes(method)));
});

for (const changed of ["chain", "account"]) {
  test(`creation does not prompt if the wallet ${changed} changes during preflight`, async (t) => {
    let chain = BASE.hexChainId;
    let account = OWNER;
    const calls = useCreationWallet(t, {
      eth_chainId: () => chain,
      eth_accounts: () => [account],
      eth_gasPrice: () => {
        if (changed === "chain") chain = "0x1";
        else account = OTHER;
        return toQuantity(GAS_PRICE);
      },
    });
    const signer = await getVaultSigner(OWNER, { switchNetwork: false });
    await assert.rejects(submitVaultCreation(signer, CREATE_FIELDS), {
      code: changed === "chain" ? "WALLET_WRONG_CHAIN" : "WALLET_ACCOUNT_CHANGED",
    });
    assertNoCreationPrompt(calls);
  });
}

test("creation decodes estimate-gas ERC721InvalidReceiver from a smart-wallet beneficiary without prompting", async (t) => {
  const receiver = VAULT.encodeErrorResult("ERC721InvalidReceiver", [HEIR]);
  const calls = useCreationWallet(t, {
    eth_estimateGas: () => { throw { code: -32603, message: "Internal JSON-RPC error.",
      data: { originalError: { code: 3, message: "execution reverted", data: { data: receiver } } } }; },
  });
  const signer = await getVaultSigner(OWNER, { switchNetwork: false });
  await assert.rejects(submitVaultCreation(signer, CREATE_FIELDS), (error) => {
    const description = describeTransactionError(error, { action: "createVault" });
    assert.match(description, /ERC721InvalidReceiver\(address receiver = 0x2222222222222222222222222222222222222222\)/);
    assert.match(description, /cannot receive the ERC-721 claim ticket/);
    assert.ok(!description.includes(receiver));
    return true;
  });
  assertNoCreationPrompt(calls);
  assert.deepEqual(calls.filter(({ method }) => ["eth_estimateGas", "eth_call", "eth_gasPrice"].includes(method)).map(({ method }) => method),
    ["eth_estimateGas"], "A decoded estimate revert ends preflight");
});

test("creation repeats the exact call statically when a wallet drops estimate revert data", async (t) => {
  const revertReason = "Receiver refused to accept the claim ticket";
  const calls = useCreationWallet(t, {
    eth_estimateGas: () => { throw { code: -32603, message: "Internal JSON-RPC error." }; },
    eth_call: () => { throw { code: 3, message: "execution reverted", data: VAULT.encodeErrorResult("0x08c379a0", [revertReason]) }; },
  });
  const signer = await getVaultSigner(OWNER, { switchNetwork: false });
  await assert.rejects(submitVaultCreation(signer, CREATE_FIELDS), (error) => {
    assert.match(describeTransactionError(error), /Error\(string\): Receiver refused to accept the claim ticket/);
    return true;
  });
  const [estimate] = calls.find(({ method }) => method === "eth_estimateGas").params;
  assert.deepEqual(calls.find(({ method }) => method === "eth_call").params, [estimate, "latest"]);
  assert.deepEqual(VAULT.parseTransaction(estimate).args[8].toArray(), []);
  assertNoCreationPrompt(calls);
});

test("creation does not guess a fee or prompt when a mobile wallet can simulate but not estimate gas", async (t) => {
  const calls = useCreationWallet(t, {
    eth_estimateGas: () => { throw { code: 4200, data: { originalError: { message: "This wallet cannot estimate gas for contract calls" } } }; },
    eth_call: () => VAULT.encodeFunctionResult("createVault", [VAULT_ID]),
  });
  const signer = await getVaultSigner(OWNER, { switchNetwork: false });
  await assert.rejects(submitVaultCreation(signer, CREATE_FIELDS), (error) => {
    assert.equal(error.code, "VAULT_CREATION_ESTIMATE_FAILED");
    assert.match(describeTransactionError(error), /This wallet cannot estimate gas for contract calls/);
    return true;
  });
  assert.equal(calls.filter(({ method }) => method === "eth_call").length, 1);
  assert.ok(calls.every(({ method }) => method !== "eth_gasPrice"));
  assertNoCreationPrompt(calls);
});

test("creation checks the vault and optional listed token bytecode before submitting", async (t) => {
  let vaultCode = "0x";
  const calls = useCreationWallet(t, { eth_getCode: ([address]) => address === TOKEN_ADDRESS ? "0x" : vaultCode });
  const signer = await getVaultSigner(OWNER, { switchNetwork: false });
  await assert.rejects(submitVaultCreation(signer, CREATE_FIELDS), { code: "VAULT_NOT_DEPLOYED" });
  vaultCode = "0x6000";
  await assert.rejects(submitVaultCreation(signer, { ...CREATE_FIELDS, listedTokens: [TOKEN_ADDRESS] }), { code: "TOKEN_NO_CODE" });
  assert.ok(calls.every(({ method }) => method !== "eth_estimateGas"));
  assertNoCreationPrompt(calls);
});

test("an unsupported wallet code probe can fall back to a successful static creation simulation", async (t) => {
  const calls = useCreationWallet(t, {
    eth_getCode: () => { throw { code: 4200, message: "The wallet does not support eth_getCode" }; },
    eth_call: () => VAULT.encodeFunctionResult("createVault", [VAULT_ID]),
    eth_sendTransaction: () => TX_HASH,
  });
  const signer = await getVaultSigner(OWNER, { switchNetwork: false });
  assert.equal((await submitVaultCreation(signer, CREATE_FIELDS)).hash, TX_HASH);
  const [estimate] = calls.find(({ method }) => method === "eth_estimateGas").params;
  assert.deepEqual(calls.find(({ method }) => method === "eth_call").params, [estimate, "latest"]);
});

test("creation can read the selected account's balance when the mobile wallet does not support eth_getBalance", async (t) => {
  const calls = useCreationWallet(t, {
    eth_getBalance: () => { throw { code: 4200, message: "Balance lookup is not supported by this wallet" }; },
    eth_sendTransaction: () => TX_HASH,
  }, { allowPublicBalanceRead: true });
  const reads = useRpc(t, (url, { method, params }) => {
    if (method === "eth_chainId") return { result: url === BASE.rpcs[0] ? "0x1" : BASE.hexChainId };
    assert.equal(url, BASE.rpcs[1]);
    assert.equal(method, "eth_getBalance");
    assert.deepEqual(params, [OWNER, "latest"]);
    return { result: "0x10000000" };
  });
  const signer = await getVaultSigner(OWNER, { switchNetwork: false });
  assert.equal((await submitVaultCreation(signer, CREATE_FIELDS)).hash, TX_HASH);
  assert.equal(calls.filter(({ method }) => method === "eth_getBalance").length, 1);
  assert.deepEqual(reads.map(({ method }) => method), ["eth_chainId", "eth_chainId", "eth_getBalance"]);
  assert.equal(calls.filter(({ method }) => method === "eth_sendTransaction").length, 1);
});

test("an invalid wallet balance uses the Base RPC balance without skipping funds validation", async (t) => {
  const calls = useCreationWallet(t, { eth_getBalance: () => " " }, { allowPublicBalanceRead: true });
  const reads = useRpc(t, (_, { method, params }) => {
    if (method === "eth_chainId") return { result: BASE.hexChainId };
    assert.equal(method, "eth_getBalance");
    assert.deepEqual(params, [OWNER, "latest"]);
    return { result: "0x0" };
  });
  const signer = await getVaultSigner(OWNER, { switchNetwork: false });
  await assert.rejects(submitVaultCreation(signer, CREATE_FIELDS), { code: "INSUFFICIENT_FUNDS" });
  assert.deepEqual(reads.map(({ method }) => method), ["eth_chainId", "eth_getBalance"]);
  assertNoCreationPrompt(calls);
  assert.ok(calls.every(({ method }) => method !== "eth_estimateGas"));
});

test("creation stops if balance is unavailable everywhere and keeps the wallet reason", async (t) => {
  const calls = useCreationWallet(t, {
    eth_getBalance: () => { throw { code: 4200, message: "Balance lookup is not supported by this wallet" }; },
  }, { allowPublicBalanceRead: true });
  const reads = useRpc(t, () => new Response(null, { status: 503 }));
  const signer = await getVaultSigner(OWNER, { switchNetwork: false });
  await assert.rejects(submitVaultCreation(signer, CREATE_FIELDS), (error) => {
    assert.equal(error.code, "VAULT_BALANCE_UNAVAILABLE");
    assert.match(describeTransactionError(error), /No transaction was sent.*Balance lookup is not supported by this wallet/);
    return true;
  });
  assert.deepEqual(reads.map(({ url, method }) => [url, method]), BASE.rpcs.map(url => [url, "eth_chainId"]));
  assert.ok(calls.every(({ method }) => method !== "eth_estimateGas"));
  assertNoCreationPrompt(calls);
});

test("a wallet disconnection is not treated as a balance outage", async (t) => {
  const calls = useCreationWallet(t, {
    eth_getBalance: () => { throw { code: 4900, message: "Wallet disconnected" }; },
  });
  const signer = await getVaultSigner(OWNER, { switchNetwork: false });
  await assert.rejects(submitVaultCreation(signer, CREATE_FIELDS), { code: "WALLET_DISCONNECTED" });
  assertNoCreationPrompt(calls);
});

test("creation refuses a wallet that covers the deposit but not the estimated native fee", async (t) => {
  const balance = CREATE_FIELDS.value + CREATE_GAS * GAS_PRICE - 1n;
  const calls = useCreationWallet(t, { eth_getBalance: () => toQuantity(balance) });
  const signer = await getVaultSigner(OWNER, { switchNetwork: false });
  await assert.rejects(submitVaultCreation(signer, CREATE_FIELDS), (error) => {
    assert.equal(error.code, "INSUFFICIENT_FUNDS");
    assert.match(describeTransactionError(error), /insufficient Base Sepolia ETH.*network fee/i);
    return true;
  });
  assert.ok(calls.some(({ method }) => method === "eth_gasPrice"));
  assertNoCreationPrompt(calls);
});

test("a declined creation prompt preserves the nested wallet reason and never retries", async (t) => {
  const calls = useCreationWallet(t, {
    eth_sendTransaction: () => { throw { code: -32603, message: "Internal JSON-RPC error.",
      data: { originalError: { code: "4001", reason: "Confirmation dismissed in the wallet app" } } }; },
  });
  const signer = await getVaultSigner(OWNER, { switchNetwork: false });
  await assert.rejects(submitVaultCreation(signer, CREATE_FIELDS), (error) => {
    assert.equal(error.code, "ACTION_REJECTED");
    assert.match(describeTransactionError(error), /declined in your wallet.*Confirmation dismissed in the wallet app/);
    return true;
  });
  assert.equal(calls.filter(({ method }) => method === "eth_sendTransaction").length, 1);
});

test("write errors decode typed Vault errors and Solidity panic codes but redact transport diagnostics", () => {
  const panic = VAULT.encodeErrorResult("0x4e487b71", [0x11]);
  const detail = describeTransactionError({ info: { error: { data: { originalError: { data: panic } } } } });
  assert.match(detail, /Panic\(uint256 0x11\).*overflowed or underflowed/);
  assert.ok(!detail.includes(panic));
  assert.match(describeTransactionError({ data: VAULT.encodeErrorResult("InsufficientFunds", [5n, 2n]) }),
    /InsufficientFunds\(uint256 required = 5, uint256 available = 2\)/);

  const phrase = "mock sensitive diagnostic phrase";
  const data = `0x${"a1".repeat(2_000)}`;
  const error = { code: "UNKNOWN_ERROR", message: `could not coalesce error (payload={"data":"${data}"})`,
    transaction: { data, passphrase: phrase }, stack: phrase, cause: { data: { originalError: {
      message: `A mobile wallet session expired (hash=${TX_HASH}; passphrase=${phrase})\n    at someStackFrame`,
    } } } };
  const description = describeTransactionError(error, { fallback: "Couldn’t create the vault." });
  assert.match(description, /A mobile wallet session expired/);
  for (const privateText of [data, TX_HASH, phrase, "someStackFrame", "could not coalesce error"]) {
    assert.ok(!description.includes(privateText));
  }
  assert.ok(describeTransactionError({ message: "x".repeat(10_000) }).length < 300);
});
