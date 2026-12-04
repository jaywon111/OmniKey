import {
  BrowserProvider, Contract, FetchRequest, Interface, JsonRpcProvider, JsonRpcSigner,
  MaxUint256, Network, ZeroAddress, ZeroHash, getAddress, getNumber, getUint, isHexString, solidityPackedKeccak256, toQuantity, zeroPadValue,
} from "ethers";
import { CHAINS, LEGACY_DEPLOYMENT, LEGACY_WATCHER_READ_ABI, REACTIVE_ABI, VAULT_ABI, deploymentFor } from "./config.js";
import { vaultPassphraseHash } from "./passphrase.js";

const BASE = CHAINS.baseSepolia;
const RPC_TIMEOUT_MS = 20_000; // Entire read attempt, not per RPC method.
const WALLET_PROMPT_TIMEOUT_MS = 120_000;
const RECEIPT_POLL_MS = 2_500;
const RECEIPT_REPLAY_TIMEOUT_MS = 2_500;
const MAX_BENEFICIARIES = 20;
const PAYLOAD_CONCURRENCY = 4;
const VAULT = new Interface(VAULT_ABI);
const VAULT_CREATED = VAULT.getEvent("VaultCreated").topicHash;
const TICKET_TRANSFER = VAULT.getEvent("Transfer").topicHash;
const ERC20_ABI = [
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed)",
  "error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)",
];
const TOKEN = new Interface(ERC20_ABI);

const MESSAGES = {
  VAULT_NOT_FOUND: "No vault with that ID was found on Base Sepolia.",
  INVALID_VAULT_ID: "Enter a valid vault ID.",
  UNKNOWN_DEPLOYMENT: "This link does not identify a supported OmniKey vault contract.",
  INVALID_TICKET_ID: "Enter a valid ticket ID.",
  BASE_RPC_UNAVAILABLE: "Could not read Base Sepolia. Try again shortly.",
  LASNA_RPC_UNAVAILABLE: "Could not read Reactive Lasna diagnostics. Base Sepolia is independent.",

  WALLET_MISSING: "Open or install an Ethereum wallet to continue.",
  WALLET_DISCONNECTED: "Connect your wallet and try again.",
  WALLET_ACCOUNT_CHANGED: "The wallet’s active account changed. Reconnect or select the expected account.",
  WALLET_WRONG_CHAIN: "Select Base Sepolia in your wallet and try again.",
  WALLET_ERROR: "Could not access your wallet. Check that it is unlocked and try again.",
  ACTION_REJECTED: "The request was declined in your wallet.",
  WALLET_REQUEST_PENDING: "A request is already pending in your wallet. Open your wallet to review or dismiss it.",
  INSUFFICIENT_FUNDS: "Your wallet has insufficient Base Sepolia ETH for the amount and estimated network fee. Add test ETH or reduce the deposit amount, if any.",
  VAULT_NOT_DEPLOYED: "The vault contract was not found on Base Sepolia. No transaction was sent.",
  VAULT_CREATION_INVALID: "Could not prepare the vault transaction. Check the timing, beneficiaries, and deposit.",
  VAULT_CREATION_REVERTED: "The vault rejected this transaction during preflight. No transaction was sent.",
  VAULT_CREATION_ESTIMATE_FAILED: "Could not estimate gas for this vault on Base Sepolia. Try again or use another wallet. No transaction was sent.",
  VAULT_CHECK_FAILED: "Could not verify the vault contract on Base Sepolia. No transaction was sent.",
  VAULT_BALANCE_UNAVAILABLE: "Could not read your Base Sepolia ETH balance from the wallet or the network. Check your connection and try again. No transaction was sent.",
  VAULT_FEE_UNAVAILABLE: "Could not check the Base Sepolia network fee. No transaction was sent.",
  TRANSACTION_HASH_UNAVAILABLE: "The wallet did not return a valid transaction hash. Check its activity before trying again.",
  TRANSACTION_REVERTED: "The transaction reverted on Base Sepolia.",
  INVALID_TOKEN_ADDRESS: "Enter a valid nonzero token contract address.",
  TOKEN_NO_CODE: "There is no contract at that token address on Base Sepolia.",
  TOKEN_CHECK_FAILED: "Could not check this token on Base Sepolia. Try again shortly.",
  BAD_RECEIPT: "Could not read the confirmed vault transaction receipt.",
  INVALID_TX_HASH: "This transaction reference is not valid.",
  RECEIPT_PENDING: "The network hasn’t returned the receipt yet. Try again shortly.",
  CREATION_NOT_IDENTIFIED: "This receipt doesn’t identify a single vault created on the selected contract.",
  TIMEOUT: "The request timed out. Try again shortly.",
};

class ChainError extends Error {
  constructor(code, options) {
    super(MESSAGES[code], options);
    this.name = "ChainError";
    this.code = code;
  }
}

function deadline(work, timeout = RPC_TIMEOUT_MS) {
  let timer;
  return Promise.race([
    Promise.resolve().then(work),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new ChainError("TIMEOUT")), timeout); }),
  ]).finally(() => clearTimeout(timer));
}

function uint256(value, errorCode) {
  try {
    const id = getUint(value);
    if (id <= MaxUint256) return id;
  } catch { /* Do not repeat user input or ethers' argument errors. */ }
  throw new ChainError(errorCode);
}

function addressFor(value, errorCode) {
  try {
    const address = getAddress(value);
    if (address !== ZeroAddress) return address;
  } catch { /* Do not repeat invalid input. */ }
  throw new ChainError(errorCode);
}

function revertData(error) {
  // Ethers and EIP-1193 wallets wrap JSON-RPC errors at different depths.
  const values = [error?.data, error?.error?.data, error?.info?.error?.data];
  return values.flatMap((value) => [value, value?.data, value?.originalError?.data])
    .filter((value) => typeof value === "string");
}

function isVaultRevert(error, name, args = []) {
  if (error?.code !== "CALL_EXCEPTION") return false;
  const expected = VAULT.encodeErrorResult(name, args).toLowerCase();
  return revertData(error).some((data) => data.toLowerCase() === expected);
}

// Scoped, read-only transport. The caller gets neither an unlocked JSON-RPC
// signer nor the raw public provider. A whole endpoint attempt has one deadline
// and one abort signal, including response bodies and parallel payload reads.
async function atEndpoint(chain, url, read) {
  const controller = new AbortController();
  const request = new FetchRequest(url);
  request.timeout = RPC_TIMEOUT_MS;
  request.retryFunc = () => false;
  request.setThrottleParams({ maxAttempts: 1 });
  request.getUrlFunc = async (req) => {
    const response = await fetch(req.url, {
      method: req.method,
      headers: { "Content-Type": "application/json" },
      body: req.body,
      credentials: "omit",
      redirect: "error",
      signal: controller.signal,
    });
    if (!response.ok) throw new Error("RPC HTTP request failed");
    return {
      statusCode: response.status, statusMessage: response.statusText, headers: {},
      body: new Uint8Array(await response.arrayBuffer()),
    };
  };
  const network = Network.from(chain.chainId);
  // Avoid ethers' indefinite discovery retries. Explicitly check the actual
  // eth_chainId below before sending any contract calldata to this endpoint.
  const provider = new JsonRpcProvider(request, network, {
    staticNetwork: network, batchMaxCount: 1, cacheTimeout: -1,
  });
  try {
    return await deadline(async () => {
      if (getUint(await provider.send("eth_chainId", [])) !== network.chainId) {
        throw new Error("Unexpected RPC chain ID");
      }
      return read(provider, url);
    });
  } finally {
    controller.abort();
    provider.destroy();
  }
}

async function withRead(chain, read, urls = chain.rpcs) {
  for (const url of urls) {
    try {
      return await atEndpoint(chain, url, read);
    } catch (error) {
      if (error instanceof ChainError && (error.code === "VAULT_NOT_FOUND" || error.code === "TOKEN_NO_CODE")) {
        throw error;
      }
    }
  }
  throw new ChainError(chain === BASE ? "BASE_RPC_UNAVAILABLE" : "LASNA_RPC_UNAVAILABLE");
}

async function latestBlock(provider) {
  const block = await provider.send("eth_getBlockByNumber", ["latest", false]);
  return {
    blockTag: toQuantity(getUint(block?.number)),
    blockTime: getNumber(getUint(block?.timestamp)),
  };
}

function knownDeployment(vaultAddress) {
  const record = deploymentFor(vaultAddress);
  if (!record) throw new ChainError('UNKNOWN_DEPLOYMENT');
  return record;
}

export function vaultFor(signer, vaultAddress) {
  return new Contract(knownDeployment(vaultAddress).baseSepolia.vaultAddress, VAULT, signer);
}

async function vaultSummary(vault, id, blockTag) {
  try {
    return await vault.getVaultSummary(id, { blockTag });
  } catch (error) {
    if (isVaultRevert(error, "VaultNotFound")) throw new ChainError("VAULT_NOT_FOUND");
    throw error;
  }
}

/** Read the authoritative Base vault. A confirmed missing ID throws VAULT_NOT_FOUND. */
export async function readVault(id, vaultAddress) {
  id = uint256(id, "INVALID_VAULT_ID");
  const { baseSepolia, releaseVersion } = knownDeployment(vaultAddress);
  const contractAddress = baseSepolia.vaultAddress;
  return withRead(BASE, async (provider) => {
    const { blockTag, blockTime } = await latestBlock(provider);
    const vault = vaultFor(provider, contractAddress);
    const summary = await vaultSummary(vault, id, blockTag);
    const count = getNumber(summary.beneficiaryCount);
    if (count < 1 || count > MAX_BENEFICIARIES) throw new Error("Unexpected beneficiary count");

    const [settlementRequested, payloads] = await Promise.all([
      vault.settlementRequested(id, { blockTag }),
      (async () => {
        const rows = [];
        for (let offset = 0; offset < count; offset += PAYLOAD_CONCURRENCY) {
          const length = Math.min(PAYLOAD_CONCURRENCY, count - offset);
          rows.push(...await Promise.all(Array.from({ length }, (_, index) =>
            vault.getEncryptedPayload(id, offset + index, { blockTag }))));
        }
        return rows;
      })(),
    ]);

    let retryAt = 0, requestedAt = 0;
    if (releaseVersion === 1 && settlementRequested) {
      const [timestamp, retrySeconds] = await Promise.all([
        vault.settlementRequestedAt(id, { blockTag }),
        vault.SETTLEMENT_RETRY_SECONDS({ blockTag }),
      ]);
      requestedAt = getNumber(timestamp);
      retryAt = getNumber(timestamp + retrySeconds);
    }
    return {
      id, contractAddress, releaseVersion, retryAt, ...(releaseVersion === 1 ? { requestedAt } : {}), owner: summary.owner,
      intervalSeconds: getNumber(summary.intervalSeconds), graceSeconds: getNumber(summary.graceSeconds),
      lastActiveAt: getNumber(summary.lastActiveAt), sweepAllApproved: summary.sweepAllApproved,
      status: getNumber(summary.status), ethEscrowed: summary.ethEscrowed, settlementRequested, blockTime,
      encryptedNote: payloads[0].encryptedNote,
      beneficiaries: payloads.map(({ account, shareBps, encryptedShard }) => ({
        account, shareBps: getNumber(shareBps), encryptedShard,
      })),
    };
  });
}

/** Check the recorded passphrase without sending the words (even in an eth_call). */
export async function verifyVaultPassphrase(id, phrase, vaultAddress) {
  id = uint256(id, "INVALID_VAULT_ID");
  const { baseSepolia, releaseVersion } = knownDeployment(vaultAddress);
  const address = baseSepolia.vaultAddress;
  // `verifyPassphrase` takes a plaintext string. Instead, read the same public
  // bytes32 it compares against. _vaults is at slot 9 in the deployed v0 bytecode
  // and at slot 10 in v1 (callbackFeeBalance added); the struct hash is at +2.
  const mappingSlot = { 0: 9n, 1: 10n }[releaseVersion];
  if (mappingSlot === undefined) throw new ChainError("UNKNOWN_DEPLOYMENT");
  const slot = (getUint(solidityPackedKeccak256(["uint256", "uint256"], [id, mappingSlot])) + 2n) & MaxUint256;
  const recorded = await withRead(BASE, async (provider) => {
    const { blockTag } = await latestBlock(provider);
    await vaultSummary(vaultFor(provider, address), id, blockTag);
    const hash = await provider.getStorage(address, slot, blockTag);
    if (!isHexString(hash, 32)) throw new Error("Invalid vault passphrase hash");
    return hash.toLowerCase();
  });
  if (recorded === ZeroHash) return "not-set";
  return recorded === vaultPassphraseHash(phrase) ? "match" : "mismatch";
}

/** `owner` is the ERC721 ticket holder, never evidence of vault ownership. */
export async function readTicket(ticketId, vaultId, vaultAddress) {
  ticketId = uint256(ticketId, "INVALID_TICKET_ID");
  vaultId = uint256(vaultId, "INVALID_VAULT_ID");
  const { baseSepolia } = knownDeployment(vaultAddress);
  return withRead(BASE, async (provider) => {
    const { blockTag } = await latestBlock(provider);
    const vault = vaultFor(provider, baseSepolia.vaultAddress);
    const [mappedId, owner] = await Promise.all([
      vault.ticketToVault(ticketId, { blockTag }),
      vault.ownerOf(ticketId, { blockTag }).catch((error) => {
        if (isVaultRevert(error, "ERC721NonexistentToken", [ticketId])) return null;
        throw error;
      }),
    ]);
    if (owner === ZeroAddress || (mappedId === 0n && owner !== null)) {
      throw new Error("Inconsistent ERC721 ticket state");
    }
    if (mappedId === 0n) return { owner: null, status: "missing", vaultId: 0n };
    if (mappedId !== vaultId) return { owner, status: "wrong-vault", vaultId: mappedId };
    return { owner, status: owner === null ? "burned" : "issued", vaultId: mappedId };
  });
}

/** Independent telemetry for the selected pair. Base state alone confirms delivery. */
export async function readWatcher(id, vaultAddress) {
  id = uint256(id, "INVALID_VAULT_ID");
  const { baseSepolia, reactiveLasna, releaseVersion } = knownDeployment(vaultAddress);
  const address = reactiveLasna.reactiveAddress;
  return withRead(reactiveLasna, async (provider) => {
    const { blockTag, blockTime } = await latestBlock(provider);
    const reactive = new Contract(address, releaseVersion === 1 ? REACTIVE_ABI : LEGACY_WATCHER_READ_ABI, provider);
    const [originChainId, destinationChainId, vaultContract, callbackRecipient, callbackGasLimit, balance, row] =
      await Promise.all([
        reactive.originChainId({ blockTag }), reactive.destinationChainId({ blockTag }),
        reactive.vaultContract({ blockTag }), reactive.callbackRecipient({ blockTag }),
        reactive.callbackGasLimit({ blockTag }), provider.getBalance(address, blockTag),
        reactive.monitoredVaults(id, { blockTag }),
      ]);
    const { intervalSeconds, graceSeconds, lastActiveAt, settled, active } = row;
    const monitored = { intervalSeconds, graceSeconds, lastActiveAt, settled, active,
      ...(releaseVersion === 1
        ? { timerVersion: row.timerVersion, warningDispatched: row.warningDispatched, closed: row.closed,
          lastRequestAt: row.lastRequestAt, lastRequestVersion: row.lastRequestVersion }
        : { warning80Emitted: row.warning80Emitted }),
    };
    const matchesDeployment = originChainId === BigInt(baseSepolia.chainId) &&
      destinationChainId === originChainId && vaultContract.toLowerCase() === baseSepolia.vaultAddress.toLowerCase() &&
      callbackRecipient.toLowerCase() === vaultContract.toLowerCase();
    return {
      id, blockTime, originChainId, destinationChainId, vaultContract, callbackRecipient, callbackGasLimit,
      balance, monitored, matchesDeployment,
    };
  });
}

function receiptEvents(receipt, topic, topicCount, vaultAddress) {
  if (!Array.isArray(receipt?.logs) || receipt.status === 0 || receipt.status === 0n) {
    throw new ChainError("BAD_RECEIPT");
  }
  const expected = knownDeployment(vaultAddress).baseSepolia.vaultAddress.toLowerCase();
  return receipt.logs.flatMap((log) => {
    if (log?.address?.toLowerCase() !== expected ||
        log.topics?.[0]?.toLowerCase() !== topic) return [];
    try {
      if (log.topics.length !== topicCount) throw new Error("Unexpected topic count");
      return [VAULT.parseLog(log).args];
    } catch {
      throw new ChainError("BAD_RECEIPT");
    }
  });
}

/** Return only mints (not transfers or burns) from the deployed vault contract. */
export function mintedTickets(receipt, vaultAddress) {
  return receiptEvents(receipt, TICKET_TRANSFER, 4, vaultAddress).flatMap(({ from, to, tokenId }) =>
    from === ZeroAddress && to !== ZeroAddress ? [{ id: tokenId, account: to }] : []);
}

export function creationFromReceipt(receipt, vaultAddress) {
  const events = receiptEvents(receipt, VAULT_CREATED, 3, vaultAddress);
  const tickets = mintedTickets(receipt, vaultAddress);
  if (events.length !== 1 || events[0].beneficiaryCount !== BigInt(tickets.length)) {
    throw new ChainError("CREATION_NOT_IDENTIFIED");
  }
  return { id: events[0].vaultId, tickets };
}

/** Discover recent creations for the connected owner, plus vaults saved on this device. */
export async function listOwnerVaults(ownerAddress, vaultAddress = BASE.vaultAddress) {
  let owner;
  try { owner = getAddress(ownerAddress); } catch { return []; }
  const targetAddress = knownDeployment(vaultAddress).baseSepolia.vaultAddress;
  const expected = targetAddress.toLowerCase();
  const candidateIds = new Set();
  const ownerTopic = zeroPadValue(owner, 32).toLowerCase();

  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem("omnikey.recentTxs.v1") || "[]");
    for (const item of Array.isArray(saved) ? saved : []) {
      const id = String(item?.vaultId ?? "");
      const savedAddress = item?.vaultAddress ?? LEGACY_DEPLOYMENT.baseSepolia.vaultAddress;
      if (typeof savedAddress === "string" && savedAddress.toLowerCase() === expected && /^\d{1,78}$/.test(id)) {
        const number = BigInt(id);
        if (number > 0n && number <= MaxUint256) candidateIds.add(number);
      }
    }
  } catch { /* Storage may be unavailable in a wallet browser. */ }

  let lookupError;
  try {
    const latest = await withRead(BASE, async provider => getNumber(await provider.send("eth_blockNumber", [])));
    const chunkSize = 10_000;
    const floor = Math.max(0, latest - 59_999);
    for (let to = latest; to >= floor; to -= chunkSize) {
      const from = Math.max(floor, to - chunkSize + 1);
      const logs = await withRead(BASE, async provider => {
        const rows = await provider.send("eth_getLogs", [{
          address: targetAddress, topics: [VAULT_CREATED, null, ownerTopic],
          fromBlock: toQuantity(from), toBlock: toQuantity(to),
        }]);
        if (!Array.isArray(rows)) throw new Error("Unexpected vault log response");
        return rows;
      });
      for (const log of logs) {
        if (log?.address?.toLowerCase() !== expected || log?.removed || log.topics?.length !== 3 ||
            log.topics[0]?.toLowerCase() !== VAULT_CREATED || log.topics[2]?.toLowerCase() !== ownerTopic) continue;
        try {
          const { args } = VAULT.parseLog(log);
          if (args.owner === owner && args.vaultId > 0n) candidateIds.add(args.vaultId);
        } catch { /* Ignore malformed or unrelated log rows. */ }
      }
      if (from === floor) break;
    }
  } catch (error) { lookupError = error; }

  const ids = [...candidateIds].sort((a, b) => a === b ? 0 : a > b ? -1 : 1);
  const results = [];
  for (let offset = 0; offset < ids.length; offset += PAYLOAD_CONCURRENCY) {
    const batch = await Promise.all(ids.slice(offset, offset + PAYLOAD_CONCURRENCY).map(async id => {
      try {
        const vault = await readVault(id, targetAddress);
        return vault.owner === owner ? vault : null;
      } catch (error) {
        if (error.code !== "VAULT_NOT_FOUND") lookupError ??= error;
        return null;
      }
    }));
    results.push(...batch.filter(Boolean));
  }
  if (!results.length && lookupError) throw lookupError;
  return results;
}

export async function resolveCreationFromTxHash(txHash, vaultAddress = BASE.vaultAddress) {
  if (!isHexString(txHash, 32)) throw new ChainError("INVALID_TX_HASH");
  const address = knownDeployment(vaultAddress).baseSepolia.vaultAddress;
  const raw = await withRead(BASE, (provider) => provider.send("eth_getTransactionReceipt", [txHash]));
  if (raw == null) throw new ChainError("RECEIPT_PENDING");
  if (!Array.isArray(raw.logs) || raw.status == null || typeof raw.transactionHash !== "string" || raw.transactionHash.toLowerCase() !== txHash.toLowerCase()) {
    throw new ChainError("BAD_RECEIPT");
  }
  if (getUint(raw.status) !== 1n) throw new ChainError("TRANSACTION_REVERTED");
  const receipt = { ...raw, status: 1 };
  try {
    return creationFromReceipt(receipt, address);
  } catch {
    const events = receiptEvents(receipt, VAULT_CREATED, 3, address);
    if (events.length !== 1) throw new ChainError("CREATION_NOT_IDENTIFIED");
    // The creation event can identify the vault even when the response omits
    // some mint logs. Do not associate partially decoded tickets with people.
    return { id: events[0].vaultId, tickets: [] };
  }
}

/** Return the injected EIP-1193 provider (not the public Base RPC), or null. */
export function getWalletProvider() {
  const wallet = globalThis.window?.ethereum;
  return typeof wallet?.request === "function" ? wallet : null;
}

function walletRequest(wallet, method, params, prompt = false) {
  return deadline(() => wallet.request(params ? { method, params } : { method }),
    prompt ? WALLET_PROMPT_TIMEOUT_MS : RPC_TIMEOUT_MS);
}

function walletHasCode(error, code) {
  return rpcErrorNodes(error).some((node) => node.code === code || node.code === String(code));
}

async function walletChainId(wallet) {
  return getNumber(getUint(await walletRequest(wallet, "eth_chainId")));
}

/** Return the injected wallet's current chain ID; null means there is no wallet. */
export async function readWalletChainId() {
  const wallet = getWalletProvider();
  if (!wallet) return null;
  try { return await walletChainId(wallet); }
  catch (error) { throw safeWalletError(error); }
}

async function switchWalletToBase(wallet) {
  if (await walletChainId(wallet) === BASE.chainId) return;
  const switchParams = [{ chainId: BASE.hexChainId }];
  try {
    await walletRequest(wallet, "wallet_switchEthereumChain", switchParams, true);
  } catch (error) {
    if (!walletHasCode(error, 4902)) throw error;
    await walletRequest(wallet, "wallet_addEthereumChain", [{
      chainId: BASE.hexChainId, chainName: BASE.name, nativeCurrency: { ...BASE.nativeCurrency },
      rpcUrls: [...BASE.walletRpcUrls], blockExplorerUrls: [BASE.explorer],
    }], true);
    // EIP-3085 does not require adding a chain to select it.
    if (await walletChainId(wallet) !== BASE.chainId) {
      await walletRequest(wallet, "wallet_switchEthereumChain", switchParams, true);
    }
  }
}

async function activeWalletAccount(wallet, { requestAccess = false, allowDisconnected = false } = {}) {
  let accounts = await walletRequest(wallet, "eth_accounts");
  if (requestAccess && Array.isArray(accounts) && !accounts.length) {
    accounts = await walletRequest(wallet, "eth_requestAccounts", [], true);
  }
  if (!Array.isArray(accounts)) throw new ChainError("WALLET_ERROR");
  if (!accounts.length) {
    if (allowDisconnected) return null;
    throw new ChainError("WALLET_DISCONNECTED");
  }
  return addressFor(accounts[0], "WALLET_ERROR");
}

async function verifyWalletContext(wallet, expected) {
  const [chainId, active] = await Promise.all([
    walletChainId(wallet), activeWalletAccount(wallet, { allowDisconnected: true }),
  ]);
  if (chainId !== BASE.chainId) throw new ChainError("WALLET_WRONG_CHAIN");
  if (active === null && expected !== null) throw new ChainError("WALLET_DISCONNECTED");
  if (getWalletProvider() !== wallet || active !== expected) throw new ChainError("WALLET_ACCOUNT_CHANGED");
}

function safeWalletError(error) {
  return error instanceof ChainError ? error : new ChainError(writeErrorCode(error) ?? "WALLET_ERROR", { cause: error });
}

async function prepareVaultWallet(expectedAccount, { switchNetwork, allowDisconnected = false }) {
  const wallet = getWalletProvider();
  if (!wallet) throw new ChainError("WALLET_MISSING");
  try {
    const expected = expectedAccount == null ? null : addressFor(expectedAccount, "WALLET_ACCOUNT_CHANGED");
    const initial = await activeWalletAccount(wallet, {
      allowDisconnected: allowDisconnected && expected === null,
      requestAccess: switchNetwork && !allowDisconnected && expected === null,
    });
    if (expected !== null && initial !== expected) throw new ChainError("WALLET_ACCOUNT_CHANGED");
    if (switchNetwork) await switchWalletToBase(wallet);
    await verifyWalletContext(wallet, initial);
    return { wallet, account: initial };
  } catch (error) {
    throw safeWalletError(error);
  }
}

/** Prompt only for Base Sepolia (never account access or a transaction); return its verified ID. */
export async function switchVaultNetwork(expectedAccount) {
  await prepareVaultWallet(expectedAccount, { switchNetwork: true, allowDisconnected: true });
  return BASE.chainId;
}

class BaseWalletSigner extends JsonRpcSigner {
  #wallet;

  constructor(wallet, account) {
    super(new BrowserProvider(wallet, BASE.chainId, { cacheTimeout: -1 }), account);
    this.#wallet = wallet;
  }

  async assertContext() {
    try { await verifyWalletContext(this.#wallet, this.address); }
    catch (error) { throw safeWalletError(error); }
  }

  walletRpc(method, params) {
    return walletRequest(this.#wallet, method, params);
  }

  async sendUncheckedTransaction(tx) {
    if (tx.chainId != null && getUint(tx.chainId) !== BigInt(BASE.chainId)) {
      throw new ChainError("WALLET_WRONG_CHAIN");
    }
    await this.assertContext();
    const populated = await this.populateCall(tx);
    if (populated.gasLimit == null) {
      // Preserve the wallet's error fields rather than letting BrowserProvider
      // turn some estimate failures into CALL_EXCEPTION with missing data.
      const estimate = this.provider.getRpcTransaction({ ...populated, chainId: undefined });
      populated.gasLimit = getUint(await this.walletRpc("eth_estimateGas", [estimate]));
      await this.assertContext();
    }
    const rpcTx = this.provider.getRpcTransaction({ ...populated, chainId: BASE.chainId });
    // Don't time out a pending send prompt: the wallet cannot be cancelled by a
    // web app and a later confirmation may still produce a real transaction.
    try {
      return await this.#wallet.request({ method: "eth_sendTransaction", params: [rpcTx] });
    } catch (error) {
      const code = decodeWriteRevert(error) ? null : writeErrorCode(error);
      throw code ? preflightError(error, code) : error;
    }
  }
}

/** By default, connect/switch if needed. With switchNetwork: false, never prompt. */
export async function getVaultSigner(expectedAccount, { switchNetwork = true } = {}) {
  const { wallet, account } = await prepareVaultWallet(expectedAccount, { switchNetwork });
  return new BaseWalletSigner(wallet, account);
}

const baseTokenReadRunner = Object.freeze({
  provider: null,
  call: (tx) => withRead(BASE, (provider) => provider.call(tx)),
});

export function tokenFor(address, signer) {
  return new Contract(addressFor(address, "INVALID_TOKEN_ADDRESS"), TOKEN, signer ?? baseTokenReadRunner);
}

function hasBytecode(code) {
  if (!isHexString(code, true)) throw new Error("Invalid eth_getCode response");
  return code !== "0x";
}

/**
 * Check bytecode on Base, then return an ERC20 contract with the given runner
 * (read-only if omitted). Code is necessary, but not proof of ERC20 support.
 * Call allowance(owner, CHAINS.baseSepolia.vaultAddress) and balanceOf on-chain;
 * this helper never signs, approves, or deposits. Token metadata is optional.
 */
export async function requireToken(address, runner) {
  address = addressFor(address, "INVALID_TOKEN_ADDRESS");
  function checkCode(code) {
    if (!hasBytecode(code)) throw new ChainError("TOKEN_NO_CODE");
  }

  if (runner == null) {
    await withRead(BASE, async (provider) => checkCode(await provider.getCode(address)));
  } else {
    try {
      if (runner instanceof BaseWalletSigner) {
        await runner.assertContext();
        checkCode(await runner.walletRpc("eth_getCode", [address.toLowerCase(), "latest"]));
      } else {
        const provider = runner.provider ?? runner;
        await deadline(async () => {
          if ((await provider.getNetwork()).chainId !== BigInt(BASE.chainId)) {
            throw new ChainError("WALLET_WRONG_CHAIN");
          }
          checkCode(await provider.getCode(address));
        });
      }
    } catch (error) {
      if (error instanceof ChainError && error.code !== "TIMEOUT") throw error;
      if (error?.code === "NETWORK_ERROR" && error.event === "changed") throw new ChainError("WALLET_WRONG_CHAIN");
      throw new ChainError("TOKEN_CHECK_FAILED", { cause: error });
    }
  }
  return tokenFor(address, runner);
}

function preflightError(error, fallbackCode) {
  if (error instanceof ChainError) return error;
  return new ChainError(writeErrorCode(error) ?? fallbackCode, { cause: error });
}

async function assertCreationContext(signer, from) {
  if (signer instanceof BaseWalletSigner) return signer.assertContext();
  try {
    const chainId = await deadline(async () => {
      const provider = signer.provider;
      if (provider instanceof BrowserProvider) {
        const id = getUint(await provider.send("eth_chainId", []));
        if (id !== BigInt(BASE.chainId)) return id;
        const accounts = await provider.send("eth_accounts", []);
        if (!Array.isArray(accounts) || !accounts.length) throw new ChainError("WALLET_DISCONNECTED");
        if (addressFor(accounts[0], "WALLET_ERROR") !== from) throw new ChainError("WALLET_ACCOUNT_CHANGED");
        return id;
      }
      return getUint((await provider.getNetwork()).chainId);
    });
    if (chainId !== BigInt(BASE.chainId)) throw new ChainError("WALLET_WRONG_CHAIN");
    if (addressFor(await signer.getAddress(), "WALLET_ERROR") !== from) throw new ChainError("WALLET_ACCOUNT_CHANGED");
  } catch (error) {
    throw safeWalletError(error);
  }
}

function creationRead(signer, method, params, viaProvider) {
  // Keep wallet errors intact. Each step decides whether an independent
  // Base RPC can safely answer its question.
  return signer instanceof BaseWalletSigner ? signer.walletRpc(method, params) : deadline(viaProvider);
}

function parseCreationBalance(value) {
  if (typeof value === "string" && !/^(?:0x[\da-f]+|\d+)$/i.test(value)) {
    throw new Error("The balance RPC returned an invalid amount.");
  }
  return getUint(value);
}

async function readCreationBalance(signer, from) {
  const params = [from.toLowerCase(), "latest"];
  try {
    return parseCreationBalance(await creationRead(signer, "eth_getBalance", params, () => signer.provider.getBalance(from)));
  } catch (walletError) {
    if (writeErrorCode(walletError)) throw preflightError(walletError, "VAULT_BALANCE_UNAVAILABLE");

    // BrowserProvider wraps the same wallet. Only the public account address
    // goes to independent, verified Base Sepolia RPCs; signing stays local.
    await assertCreationContext(signer, from);
    let balance;
    try {
      balance = await withRead(BASE, async (provider) => parseCreationBalance(await provider.send("eth_getBalance", params)));
    } catch {
      throw new ChainError("VAULT_BALANCE_UNAVAILABLE", { cause: walletError });
    }
    await assertCreationContext(signer, from);
    return balance;
  }
}

async function estimateVaultCreation(signer, tx, rpcTx, hasVaultCode) {
  try {
    const gasLimit = getUint(await creationRead(signer, "eth_estimateGas", [rpcTx], () => signer.estimateGas(tx)));
    if (gasLimit > 0n) return gasLimit;
  } catch (error) {
    if (decodeWriteRevert(error)) throw new ChainError("VAULT_CREATION_REVERTED", { cause: error });
    if (writeErrorCode(error)) throw preflightError(error, "VAULT_CREATION_ESTIMATE_FAILED");
  }

  await assertCreationContext(signer, tx.from);
  try {
    let result;
    try {
      result = await creationRead(signer, "eth_call", [rpcTx, "latest"], () => signer.call(tx));
    } catch (walletCallError) {
      if (decodeWriteRevert(walletCallError)) throw walletCallError;
      result = await withRead(BASE, (provider) => provider.call({
        to: tx.to,
        from: tx.from,
        data: tx.data,
        value: tx.value ?? 0n,
      }));
    }
    if (!hasVaultCode && result === "0x") throw new ChainError("VAULT_NOT_DEPLOYED");
    VAULT.decodeFunctionResult("createVault", result);
  } catch (error) {
    if (decodeWriteRevert(error)) throw new ChainError("VAULT_CREATION_REVERTED", { cause: error });
    throw preflightError(error, "VAULT_CHECK_FAILED");
  }

  try {
    const fallbackGas = await withRead(BASE, async (provider) => {
      const est = await provider.estimateGas({
        to: tx.to,
        from: tx.from,
        data: tx.data,
        value: tx.value ?? 0n,
      });
      return getUint(est);
    });
    if (fallbackGas > 0n) return (fallbackGas * 120n) / 100n;
  } catch (fallbackError) {
    if (decodeWriteRevert(fallbackError)) throw new ChainError("VAULT_CREATION_REVERTED", { cause: fallbackError });
  }

  throw new ChainError("VAULT_CREATION_ESTIMATE_FAILED");
}

async function creationFeePerGas(signer) {
  try {
    return getUint(await creationRead(signer, "eth_gasPrice", [], () => signer.provider.send("eth_gasPrice", [])));
  } catch (walletError) {
    if (writeErrorCode(walletError)) throw preflightError(walletError, "VAULT_FEE_UNAVAILABLE");
    try {
      return await withRead(BASE, async (provider) => getUint(await provider.send("eth_gasPrice", [])));
    } catch {
      throw new ChainError("VAULT_FEE_UNAVAILABLE", { cause: walletError });
    }
  }
}

async function replayCreationRevert(signer, rpcTx, blockNumber, remaining) {
  if (remaining <= 0) return null;
  const timeout = Math.min(RECEIPT_REPLAY_TIMEOUT_MS, remaining);
  const expires = Date.now() + timeout;
  try {
    await deadline(async () => {
      const chainId = getUint(await signer.walletRpc("eth_chainId", []));
      if (chainId === BigInt(BASE.chainId) && Date.now() < expires) {
        await signer.walletRpc("eth_call", [rpcTx, toQuantity(blockNumber)]);
      }
    }, timeout);
  } catch (error) {
    return decodeWriteRevert(error);
  }
  return null;
}

async function waitForWalletReceipt(signer, hash, rpcTx, confirmations = 1, timeout = WALLET_PROMPT_TIMEOUT_MS) {
  const expires = timeout > 0 ? Date.now() + timeout : Infinity;
  const id = hash.toLowerCase();
  while (expires > Date.now()) {
    const receipt = await deadline(async () => {
      let raw, useWallet = false;
      try {
        useWallet = getUint(await signer.walletRpc("eth_chainId", [])) === BigInt(BASE.chainId);
        if (useWallet) raw = await signer.walletRpc("eth_getTransactionReceipt", [hash]);
      } catch { useWallet = false; }
      if (!useWallet) raw = await withRead(BASE, (provider) => provider.send("eth_getTransactionReceipt", [hash]));
      if (raw == null) return null;

      const status = getNumber(getUint(raw.status));
      const blockNumber = getNumber(getUint(raw.blockNumber));
      if (!isHexString(raw.transactionHash, 32) || raw.transactionHash.toLowerCase() !== id ||
          !Array.isArray(raw.logs) || status > 1) throw new ChainError("BAD_RECEIPT");

      if (confirmations > 1) {
        let latest;
        try {
          if (!useWallet) throw new ChainError("WALLET_WRONG_CHAIN");
          latest = getNumber(getUint(await signer.walletRpc("eth_blockNumber", [])));
        } catch {
          latest = getNumber(getUint(await withRead(BASE, (provider) => provider.send("eth_blockNumber", []))));
        }
        if (latest - blockNumber + 1 < confirmations) return null;
      }
      return { ...raw, hash: raw.transactionHash, blockNumber, status };
    }, Math.min(RPC_TIMEOUT_MS, expires - Date.now()));
    if (receipt?.status === 0) {
      const error = new ChainError("TRANSACTION_REVERTED");
      error.receipt = receipt;
      // Receipts don't carry revert data. A replay uses block-end state and is
      // only a diagnostic; preserve the failed receipt if it cannot decode.
      error.replay = await replayCreationRevert(signer, rpcTx, receipt.blockNumber, expires - Date.now());
      throw error;
    }
    if (receipt || confirmations === 0) return receipt;
    await new Promise((resolve) => setTimeout(resolve, Math.min(RECEIPT_POLL_MS, Math.max(0, expires - Date.now()))));
  }
  throw new ChainError("TIMEOUT");
}

/** Prepare, simulate and submit the exact createVault call using the selected Base signer. */
export async function submitVaultCreation(signer, fields) {
  if (!signer?.provider || typeof signer.getAddress !== "function") throw new ChainError("WALLET_DISCONNECTED");
  let data, value, tokens;
  try {
    const { interval, grace, passphraseHash = ZeroHash, encryptedNote, sweep, accounts, shares, shards, listedTokens } = fields;
    tokens = listedTokens ?? [];
    if (!Array.isArray(tokens)) throw new ChainError("INVALID_TOKEN_ADDRESS");
    tokens = tokens.map((address) => addressFor(address, "INVALID_TOKEN_ADDRESS"));
    value = uint256(fields.value, "VAULT_CREATION_INVALID");
    data = VAULT.encodeFunctionData("createVault", [interval, grace, passphraseHash, encryptedNote,
      sweep, accounts, shares, shards, tokens]);
  } catch (error) {
    // ABI encoding errors can include the original fields; don't attach them.
    throw error instanceof ChainError ? error : new ChainError("VAULT_CREATION_INVALID");
  }

  const from = addressFor(await signer.getAddress(), "WALLET_ERROR");
  const to = BASE.vaultAddress;
  await assertCreationContext(signer, from);
  const tx = { from, to, value, data };
  const rpcTx = { from: from.toLowerCase(), to: to.toLowerCase(), value: toQuantity(value), data };
  const [hasVaultCode, balance] = await Promise.all([
    creationRead(signer, "eth_getCode", [rpcTx.to, "latest"], () => signer.provider.getCode(to))
      .then(hasBytecode).catch((error) => {
        if (writeErrorCode(error)) throw preflightError(error, "VAULT_CHECK_FAILED");
        return null; // A successful static call may establish contract availability instead.
      }),
    readCreationBalance(signer, from),
  ]);
  if (hasVaultCode === false) throw new ChainError("VAULT_NOT_DEPLOYED");
  if (balance < value) throw new ChainError("INSUFFICIENT_FUNDS");
  await Promise.all(tokens.map((address) => requireToken(address, signer)));
  await assertCreationContext(signer, from);
  const gasLimit = await estimateVaultCreation(signer, tx, rpcTx, hasVaultCode);
  const price = await creationFeePerGas(signer);
  // This is the quoted execution fee. The wallet remains authoritative for
  // its final fee settings and Base's separate L1 data fee.
  if (balance < value + gasLimit * price) throw new ChainError("INSUFFICIENT_FUNDS");
  await assertCreationContext(signer, from);

  const request = { ...tx, gasLimit, chainId: BASE.chainId };
  return broadcastVaultWrite(signer, request, rpcTx);
}

/** Return the wallet's hash without waiting for the wallet RPC to index the transaction. */
async function broadcastVaultWrite(signer, request, rpcTx) {
  if (!(signer instanceof BaseWalletSigner)) return signer.sendTransaction(request);
  const hash = await signer.sendUncheckedTransaction(request);
  if (!isHexString(hash, 32)) throw new ChainError("TRANSACTION_HASH_UNAVAILABLE");
  return { hash, wait: (confirmations, timeout) => waitForWalletReceipt(signer, hash, rpcTx, confirmations, timeout) };
}

export async function submitVaultAction(signer, method, ...args) {
  const tx = await method.populateTransaction(...args);
  const from = await signer.getAddress();
  const value = tx.value ?? 0n;
  const rpcTx = { from: from.toLowerCase(), to: tx.to.toLowerCase(), data: tx.data, value: toQuantity(value) };
  let gasLimit;
  try {
    const estimated = await signer.provider?.estimateGas?.({ ...tx, from, value });
    if (estimated) gasLimit = (BigInt(estimated) * 125n) / 100n;
  } catch {
    gasLimit = 300_000n;
  }
  return broadcastVaultWrite(signer, { ...tx, from, value, ...(gasLimit ? { gasLimit } : {}), chainId: BASE.chainId }, rpcTx);
}

const REVERT_MESSAGES = {
  DeadlineNotReached: "The vault’s current timing does not allow this action.",
  ERC721InvalidReceiver: "A beneficiary address cannot receive the claim ticket.",
  ERC721NonexistentToken: "This claim ticket does not currently exist.",
  ERC20InsufficientAllowance: "The token allowance for the vault is too low for this deposit.",
  ERC20InsufficientBalance: "The token balance is too low for this deposit.",
  InvalidBeneficiaries: "Check the beneficiary shares and the number of addresses, or the deposit token list.",
  InvalidTiming: "The interval or grace period is outside the vault’s limits.",
  NotVaultOwner: "Only the vault owner can do this.",
  NoteTooLarge: "The encrypted note is too large for the vault.",
  SafeERC20FailedOperation: "The token contract rejected the operation. Check the token and its allowance.",
  SoulboundTransferBlocked: "Claim tickets cannot be transferred.",
  VaultInactive: "This vault is already closed or distributed.",
  VaultNotFound: MESSAGES.VAULT_NOT_FOUND,
  ZeroAddress: "A required address cannot be the zero address.",
};

const ERROR_LINKS = ["error", "info", "data", "originalError", "cause", "details", "body", "response", "innerError"];
const REVERT_FIELDS = ["data", "errorData", "revertData", "return", "returnData", "result"];
const DIAGNOSTIC_LENGTH = 200;
const GENERIC_DIAGNOSTIC = /^(?:internal json-rpc error|json-rpc error|unknown error|could not coalesce error|missing revert data|execution reverted(?: \(unknown custom error\))?|transaction execution reverted|user rejected action|action rejected|rejected|request rejected|\[redacted\])[.!]?$/i;

function rpcErrorNodes(error) {
  // Follow only error wrappers, never the request/payload, transaction, or stack.
  // Some injected wallets serialize originalError or an HTTP response body.
  const seen = new Set();
  const nodes = [];
  const pending = [error];
  for (let i = 0; i < pending.length && i < 40; i++) {
    let value = pending[i];
    if (typeof value === "string" && value.length <= 16_384 && /^\s*[\[{]/.test(value)) {
      try { value = JSON.parse(value); } catch { continue; }
    }
    if (!value || typeof value !== "object" || seen.has(value)) continue;
    seen.add(value);
    nodes.push(value);
    for (const key of ERROR_LINKS) {
      const child = value[key];
      if (child != null && (typeof child === "object" || typeof child === "string")) pending.push(child);
    }
    if (Array.isArray(value)) pending.push(...value.slice(0, 4));
  }
  return nodes;
}

function reasonFields(error, nodes = rpcErrorNodes(error)) {
  return [...nodes].reverse().flatMap((node) => node instanceof ChainError ? [] :
    [node.reason, node.details, node.shortMessage, node.message, node.error])
    .concat(typeof error === "string" ? [error] : [])
    .filter((value) => typeof value === "string");
}

function writeErrorCode(error, nodes = rpcErrorNodes(error)) {
  const has = (code) => nodes.some((node) => node.code === code || node.code === String(code));
  if (has(4001) || has("ACTION_REJECTED")) return "ACTION_REJECTED";
  if (has(4901) || has("WALLET_WRONG_CHAIN") ||
      nodes.some((node) => node.code === "NETWORK_ERROR" && node.event === "changed")) return "WALLET_WRONG_CHAIN";
  if (has(4100) || has(4900) || has("WALLET_DISCONNECTED")) return "WALLET_DISCONNECTED";
  if (has(-32002) || has("WALLET_REQUEST_PENDING")) return "WALLET_REQUEST_PENDING";
  if (has("INSUFFICIENT_FUNDS")) return "INSUFFICIENT_FUNDS";
  for (const reason of reasonFields(error, nodes)) {
    const text = safeDiagnostic(reason) ?? "";
    if (/\buser (?:denied|rejected|declined)\b/i.test(text)) return "ACTION_REJECTED";
    if (/\binsufficient (?:funds|eth)\b/i.test(text)) return "INSUFFICIENT_FUNDS";
  }
  return null;
}

function decodeWriteRevert(error, nodes = rpcErrorNodes(error)) {
  for (const node of nodes) {
    for (const key of REVERT_FIELDS) {
      const data = node[key];
      if (typeof data !== "string" || data.length < 10 || data.length > 16_386 || !isHexString(data, true)) continue;
      for (const iface of [VAULT, TOKEN]) {
        try {
          const parsed = iface.parseError(data);
          if (parsed && iface.encodeErrorResult(parsed.fragment, parsed.args).toLowerCase() === data.toLowerCase()) {
            return parsed;
          }
        } catch { /* Malformed responses are not safe to display. */ }
      }
    }
  }
  return null;
}

function safeDiagnostic(text, ignoreGeneric = true) {
  // Keep the reason, not serialized metadata, other lines of a stack, or
  // sensitive fields echoed by the RPC. Ordinary addresses appear only when
  // actually decoded as an address argument of a known custom error.
  let line = text.trimStart().slice(0, 2_048).split(/[\r\n]/, 1)[0]
    .replace(/^(?:error:\s*|ethers-(?:user-denied|unsupported):\s*|execution reverted:\s*)+/i, "");
  const metadata = line.search(/\{|\[\s*[\[\{"']|\b(?:pass[\s_-]*phrases?|(?:transaction|passphrase|note)[\s_-]*hash|mnemonic|private[\s_-]*key|seed[\s_-]*phrase)\b|\b(?:action|data|error|hash|info|input|params|payload|request|transaction|calldata|signature|stack|version)\s*[:=]|\s+at\s+\S+\s*\(/i);
  if (metadata !== -1) line = line.slice(0, metadata);
  line = line.replace(/0x[\da-f]+|[\da-f]{64,}/gi, "[redacted]")
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/[\s(,[{:;]+$/, "").trim();
  if (!line || (ignoreGeneric && GENERIC_DIAGNOSTIC.test(line))) return null;
  return line.length > DIAGNOSTIC_LENGTH ? `${line.slice(0, DIAGNOSTIC_LENGTH - 1).trimEnd()}…` : line;
}

const PANIC_MESSAGES = {
  0x00: "The contract encountered an internal error.",
  0x01: "A contract assertion failed.",
  0x11: "An arithmetic operation overflowed or underflowed.",
  0x12: "The contract tried to divide by zero.",
  0x21: "The contract tried to use an invalid enum value.",
  0x22: "A contract storage array has an invalid encoding.",
  0x31: "The contract tried to remove an item from an empty array.",
  0x32: "The contract accessed an item outside an array.",
  0x41: "The contract tried to allocate too much memory.",
  0x51: "The contract tried to call an uninitialized function.",
};
const WRITE_REVERT_MESSAGES = {
  ...REVERT_MESSAGES,
  CallbackNotAuthorized: "The Reactive callback sender is not authorized.",
  ERC721InvalidReceiver: "A beneficiary address cannot receive the ERC-721 claim ticket. Use a recipient that accepts ERC-721 tokens.",
  InsufficientFunds: "The contract does not have enough funds for this operation.",
  NotAuthorized: "This sender is not authorized by the contract.",
  NotAuthorizedReactive: "Only the authorized Reactive caller or callback proxy can do this.",
  SettlementRetryTooSoon: "Wait for the retry time shown in the vault before requesting release again.",
  ReentrancyGuardReentrantCall: "The contract cannot run this operation while another call is still in progress.",
  TransferFailed: "A contract transfer failed.",
};

function describeRevert({ name, args, fragment }) {
  if (name === "Error") {
    const reason = safeDiagnostic(args[0], false);
    return reason ? `The contract reverted with Error(string): ${reason}` : "The contract reverted with Error(string), without a displayable reason.";
  }
  if (name === "Panic") {
    const code = `0x${args[0].toString(16)}`;
    return `Panic(uint256 ${code}). ${PANIC_MESSAGES[args[0]] ?? "The contract encountered an internal error."}`;
  }
  const typed = fragment.inputs.map(({ type, name: param }, i) => {
    const value = type === "address" || type === "bool" || /^(?:u?int)\d+$/.test(type) ? String(args[i]) : "[redacted]";
    return `${type}${param ? ` ${param}` : ""} = ${value}`;
  });
  return `${name}(${typed.join(", ")}). ${WRITE_REVERT_MESSAGES[name] ?? "The contract rejected this transaction."}`;
}

const WRITE_FALLBACKS = {
  connect: "Could not connect to your wallet.",
  switch: "Could not switch your wallet to Base Sepolia.",
  switchNetwork: "Could not switch your wallet to Base Sepolia.",
  create: "Could not create the vault.",
  createVault: "Could not create the vault.",
};

/** Diagnose wallet/write errors without echoing any request or calldata. Fallback is app-authored text. */
export function describeTransactionError(error, { fallback, action } = {}) {
  if (error instanceof ChainError && error.code === "TRANSACTION_REVERTED") {
    return error.replay
      ? `${error.message} Diagnostic replay at the receipt block (not the original failure): ${describeRevert(error.replay)}`
      : `${error.message} The receipt does not include a revert reason.`;
  }
  const nodes = rpcErrorNodes(error);
  const revert = decodeWriteRevert(error, nodes);
  const code = revert ? null : writeErrorCode(error, nodes);
  const message = revert ? describeRevert(revert) : code ? MESSAGES[code] : error instanceof ChainError ? error.message :
    toUserError(error, fallback ?? (Object.hasOwn(WRITE_FALLBACKS, action) ? WRITE_FALLBACKS[action] : "Could not complete this wallet request."));
  const reason = reasonFields(error, nodes).map((detail) => safeDiagnostic(detail)).find((detail) => detail && !message.includes(detail));
  return reason ? `${message} Details: ${reason}` : message;
}

/** Translate only known codes to static text. Pass only app-authored fallback text. */
export function toUserError(error, fallback = "Something went wrong. Try again shortly.") {
  if (error instanceof ChainError) return error.message;
  if (walletHasCode(error, 4001) || error?.code === "ACTION_REJECTED") return MESSAGES.ACTION_REJECTED;
  if (walletHasCode(error, 4901) || (error?.code === "NETWORK_ERROR" && error.event === "changed")) {
    return MESSAGES.WALLET_WRONG_CHAIN;
  }
  if (walletHasCode(error, 4100) || walletHasCode(error, 4900)) return MESSAGES.WALLET_DISCONNECTED;
  switch (error?.code) {
    case "INSUFFICIENT_FUNDS": return "Your wallet has insufficient ETH for the amount and network fee.";
    case "TRANSACTION_REPLACED": return error.cancelled ? "The transaction was cancelled or replaced." : "The transaction was replaced in your wallet. Check its status before trying again.";
    case "TIMEOUT": return MESSAGES.TIMEOUT;
    case "NETWORK_ERROR":
    case "SERVER_ERROR": return "The network could not complete the request. Try again shortly.";
    case "CALL_EXCEPTION": {
      for (const data of revertData(error)) {
        if (!isHexString(data, true) || data.length > 202) continue; // known static custom errors only
        for (const iface of [VAULT, TOKEN]) {
          try {
            const name = iface.parseError(data)?.name;
            if (Object.hasOwn(REVERT_MESSAGES, name)) return REVERT_MESSAGES[name];
          } catch { /* Never expose revert data, even for malformed error responses. */ }
        }
      }
      return fallback;
    }
    default: return fallback;
  }
}
