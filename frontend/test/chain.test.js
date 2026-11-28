import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Interface, JsonRpcSigner, ZeroAddress, ZeroHash } from "ethers";
import { CHAINS, REACTIVE_ABI, VAULT_ABI } from "../src/config.js";
import {
  creationFromReceipt, getVaultSigner, getWalletProvider, mintedTickets, readTicket,
  readVault, readWatcher, requireToken, toUserError, tokenFor, vaultFor, verifyVaultPassphrase,
} from "../src/chain.js";

const BASE = CHAINS.baseSepolia;
const LASNA = CHAINS.reactiveLasna;
const VAULT = new Interface(VAULT_ABI);
const REACTIVE = new Interface(REACTIVE_ABI);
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
    assert.ok(["eth_chainId", "eth_getBlockByNumber", "eth_getCode", "eth_getBalance", "eth_call"]
      .includes(payload.method), `Unexpected RPC method ${payload.method}`);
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
      const { name } = REACTIVE.parseTransaction({ data });
      const values = {
        originChainId: [BASE.chainId], destinationChainId: [BASE.chainId],
        vaultContract: [BASE.vaultAddress], callbackRecipient: [BASE.vaultAddress], callbackGasLimit: [500_000],
        monitoredVaults: [0, 0, 0, false, false, false],
      };
      return result(REACTIVE, name, values[name]);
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

async function artifact(contractName) {
  const url = new URL(`../../contracts/artifacts/src/${contractName}.sol/${contractName}.json`, import.meta.url);
  try {
    return JSON.parse(await readFile(url, "utf8"));
  } catch (error) {
    // The artifacts are generated in some checkouts; other checks still run.
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

for (const [name, abi] of [["OmniLegacyVault", VAULT_ABI], ["OmniLegacyReactive", REACTIVE_ABI]]) {
  test(`${name} frontend ABI exactly matches the compiled artifact`, async (t) => {
    const compiled = await artifact(name);
    if (!compiled) return t.skip("Compile the contract to produce the Hardhat artifact first");
    assert.deepEqual(abi, compiled.abi);
    assert.equal(new Interface(abi).fragments.length, abi.length, "ethers should parse every ABI entry");
  });
}

test("known deployment chain IDs and addresses are exact", async () => {
  const deployments = JSON.parse(await readFile(new URL("../../deployments.json", import.meta.url), "utf8"));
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
    sweepAllApproved: true, status: 1, ethEscrowed: 19n, settlementRequested: true, blockTime: Number(TIMESTAMP),
    encryptedNote: NOTE, beneficiaries: [
      { account: HEIR, shareBps: 7000, encryptedShard: "0xbeef" },
      { account: OTHER, shareBps: 3000, encryptedShard: "0x" },
    ],
  });
  assert.equal(calls.filter(({ method }) => method === "eth_call").length, 4);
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
  t.mock.method(globalThis, "setTimeout", (fn, ms, ...args) => realSetTimeout(fn, ms === 8_000 ? 180 : ms, ...args));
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
    vaultContract: BASE.vaultAddress, callbackRecipient: BASE.vaultAddress, callbackGasLimit: 500_000n, balance: 2n,
    monitored: { intervalSeconds: 0n, graceSeconds: 0n, lastActiveAt: 0n, warning80Emitted: false,
      settled: false, active: false },
  });
  assert.ok(calls.every(({ url }) => url !== BASE.rpcs[0]));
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

test("passphrase sends once to a direct RPC, and failure redacts calldata and response text", async (t) => {
  const passphrase = "mock secret — not for logging";
  const calls = useRpc(t, (url, payload) => {
    if (payload.method === "eth_call" && VAULT.parseTransaction(payload.params[0]).name === "verifyPassphrase") {
      assert.equal(payload.params[1], BLOCK);
      assert.equal(VAULT.parseTransaction(payload.params[0]).args[1], passphrase);
      return new Response(`untrusted RPC details: ${passphrase}`, { status: 502 });
    }
    return baseRpc(payload);
  });
  await assert.rejects(verifyVaultPassphrase(VAULT_ID, passphrase), (error) => {
    assert.equal(error.code, "VERIFY_UNAVAILABLE");
    assert.equal("cause" in error || "data" in error || "transaction" in error, false);
    for (const text of [String(error), JSON.stringify(error), error.stack, toUserError(error)]) {
      assert.equal(text.includes(passphrase), false);
    }
    return true;
  });
  const sensitive = calls.filter(({ method, params }) => method === "eth_call" &&
    VAULT.parseTransaction(params[0]).name === "verifyPassphrase");
  assert.equal(sensitive.length, 1);
  assert.equal(sensitive[0].url, BASE.walletRpcUrls[0]);
  assert.ok(calls.every(({ url }) => url === BASE.walletRpcUrls[0]));
});

test("passphrase verification supports harmless preflight fallback and returns the boolean from eth_call", async (t) => {
  const calls = useRpc(t, (url, payload) => {
    if (url === BASE.walletRpcUrls[0]) throw new Error("offline before any secret");
    if (payload.method === "eth_call") {
      const method = VAULT.parseTransaction(payload.params[0]);
      if (method.name === "verifyPassphrase") return result(VAULT, method.name, [method.args[1] === "match"]);
    }
    return baseRpc(payload);
  });
  assert.equal(await verifyVaultPassphrase(VAULT_ID, "match"), true);
  assert.equal(await verifyVaultPassphrase(VAULT_ID, "mismatch"), false);
  await assert.rejects(verifyVaultPassphrase(501n, "never needed"), { code: "VAULT_NOT_FOUND" });
  assert.equal(calls.filter(({ method, params }) => method === "eth_call" &&
    VAULT.parseTransaction(params[0]).name === "verifyPassphrase").length, 2);
  assert.ok(calls.filter(({ url }) => url === BASE.walletRpcUrls[0]).every(({ method }) => method === "eth_chainId"));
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
