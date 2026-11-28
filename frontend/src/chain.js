import {
  BrowserProvider, Contract, FetchRequest, Interface, JsonRpcProvider, JsonRpcSigner,
  MaxUint256, Network, ZeroAddress, getAddress, getNumber, getUint, isHexString, toQuantity,
} from "ethers";
import { CHAINS, REACTIVE_ABI, VAULT_ABI } from "./config.js";

const BASE = CHAINS.baseSepolia;
const LASNA = CHAINS.reactiveLasna;
const RPC_TIMEOUT_MS = 8_000; // Entire read attempt, not per RPC method.
const WALLET_PROMPT_TIMEOUT_MS = 120_000;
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
  INVALID_TICKET_ID: "Enter a valid ticket ID.",
  BASE_RPC_UNAVAILABLE: "Could not read Base Sepolia. Try again shortly.",
  LASNA_RPC_UNAVAILABLE: "Could not read Reactive Lasna diagnostics. Base Sepolia is independent.",
  VERIFY_UNAVAILABLE: "The selected Base Sepolia RPC could not verify the passphrase. The result is unknown.",
  INVALID_PASSPHRASE: "Enter a passphrase to verify.",
  WALLET_MISSING: "Open or install an Ethereum wallet to continue.",
  WALLET_DISCONNECTED: "Connect your wallet and try again.",
  WALLET_ACCOUNT_CHANGED: "The wallet’s active account changed. Reconnect or select the expected account.",
  WALLET_WRONG_CHAIN: "Select Base Sepolia in your wallet and try again.",
  WALLET_ERROR: "Could not access your wallet. Check that it is unlocked and try again.",
  ACTION_REJECTED: "The request was declined in your wallet.",
  INVALID_TOKEN_ADDRESS: "Enter a valid nonzero token contract address.",
  TOKEN_NO_CODE: "There is no contract at that token address on Base Sepolia.",
  TOKEN_CHECK_FAILED: "Could not check this token on Base Sepolia. Try again shortly.",
  BAD_RECEIPT: "Could not read the confirmed vault transaction receipt.",
  CREATION_NOT_IDENTIFIED: "The receipt does not uniquely identify a created vault and its tickets.",
  TIMEOUT: "The request timed out. Try again shortly.",
};

class ChainError extends Error {
  constructor(code) {
    super(MESSAGES[code]);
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

export function vaultFor(signer) {
  return new Contract(BASE.vaultAddress, VAULT, signer);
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
export async function readVault(id) {
  id = uint256(id, "INVALID_VAULT_ID");
  return withRead(BASE, async (provider) => {
    const { blockTag, blockTime } = await latestBlock(provider);
    const vault = vaultFor(provider);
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

    return {
      id, owner: summary.owner,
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

/** The caller must obtain consent: eth_call sends the passphrase unencrypted to the RPC operator. */
export async function verifyVaultPassphrase(id, passphrase) {
  id = uint256(id, "INVALID_VAULT_ID");
  if (typeof passphrase !== "string") throw new ChainError("INVALID_PASSPHRASE");

  // Fail over only during harmless preflight; never send plaintext through the
  // Vite proxy, following a redirect, or to a second endpoint after a failure.
  const { url, blockTag } = await withRead(BASE, async (provider, url) => {
    const { blockTag } = await latestBlock(provider);
    await vaultSummary(vaultFor(provider), id, blockTag);
    return { url, blockTag };
  }, BASE.walletRpcUrls);
  try {
    return await atEndpoint(BASE, url, (provider) =>
      vaultFor(provider).verifyPassphrase.staticCall(id, passphrase, { blockTag }));
  } catch (error) {
    // Never attach a cause, transaction, calldata, or an ethers error message.
    if (isVaultRevert(error, "VaultNotFound")) throw new ChainError("VAULT_NOT_FOUND");
    throw new ChainError("VERIFY_UNAVAILABLE");
  }
}

/** `owner` is the ERC721 ticket holder, never evidence of vault ownership. */
export async function readTicket(ticketId, vaultId) {
  ticketId = uint256(ticketId, "INVALID_TICKET_ID");
  vaultId = uint256(vaultId, "INVALID_VAULT_ID");
  return withRead(BASE, async (provider) => {
    const { blockTag } = await latestBlock(provider);
    const vault = vaultFor(provider);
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

/**
 * Independent Lasna telemetry. Returns { id, blockTime, originChainId,
 * destinationChainId, vaultContract, callbackRecipient, callbackGasLimit,
 * balance, monitored: { intervalSeconds, graceSeconds, lastActiveAt,
 * warning80Emitted, settled, active } }. IDs, gas, balance (wei), and monitored
 * time fields are bigint; blockTime is the Lasna block timestamp in seconds.
 * Inactive/default fields do not prove Reactive VM behavior. A record or
 * callback dispatch is not proof of delivery, scheduling, or Base settlement.
 */
export async function readWatcher(id) {
  id = uint256(id, "INVALID_VAULT_ID");
  return withRead(LASNA, async (provider) => {
    const { blockTag, blockTime } = await latestBlock(provider);
    const reactive = new Contract(LASNA.reactiveAddress, REACTIVE_ABI, provider);
    const [originChainId, destinationChainId, vaultContract, callbackRecipient, callbackGasLimit, balance, row] =
      await Promise.all([
        reactive.originChainId({ blockTag }), reactive.destinationChainId({ blockTag }),
        reactive.vaultContract({ blockTag }), reactive.callbackRecipient({ blockTag }),
        reactive.callbackGasLimit({ blockTag }), provider.getBalance(LASNA.reactiveAddress, blockTag),
        reactive.monitoredVaults(id, { blockTag }),
      ]);
    const { intervalSeconds, graceSeconds, lastActiveAt, warning80Emitted, settled, active } = row;
    return {
      id, blockTime, originChainId, destinationChainId, vaultContract, callbackRecipient, callbackGasLimit,
      balance, monitored: { intervalSeconds, graceSeconds, lastActiveAt, warning80Emitted, settled, active },
    };
  });
}

function receiptEvents(receipt, topic, topicCount) {
  if (!Array.isArray(receipt?.logs) || receipt.status === 0 || receipt.status === 0n) {
    throw new ChainError("BAD_RECEIPT");
  }
  return receipt.logs.flatMap((log) => {
    if (log?.address?.toLowerCase() !== BASE.vaultAddress.toLowerCase() ||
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
export function mintedTickets(receipt) {
  return receiptEvents(receipt, TICKET_TRANSFER, 4).flatMap(({ from, to, tokenId }) =>
    from === ZeroAddress && to !== ZeroAddress ? [{ id: tokenId, account: to }] : []);
}

export function creationFromReceipt(receipt) {
  const events = receiptEvents(receipt, VAULT_CREATED, 3);
  const tickets = mintedTickets(receipt);
  if (events.length !== 1 || events[0].beneficiaryCount !== BigInt(tickets.length)) {
    throw new ChainError("CREATION_NOT_IDENTIFIED");
  }
  return { id: events[0].vaultId, tickets };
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
  return [error?.code, error?.data?.code, error?.data?.originalError?.code,
    error?.error?.code, error?.info?.error?.code, error?.info?.error?.data?.originalError?.code]
    .some((value) => value === code || value === String(code));
}

async function walletOnBase(wallet) {
  return getUint(await walletRequest(wallet, "eth_chainId")) === BigInt(BASE.chainId);
}

async function switchWalletToBase(wallet) {
  if (await walletOnBase(wallet)) return;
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
    if (!(await walletOnBase(wallet))) {
      await walletRequest(wallet, "wallet_switchEthereumChain", switchParams, true);
    }
  }
  if (!(await walletOnBase(wallet))) throw new ChainError("WALLET_WRONG_CHAIN");
}

async function activeWalletAccount(wallet, requestAccess = false) {
  let accounts = await walletRequest(wallet, "eth_accounts");
  if (requestAccess && Array.isArray(accounts) && !accounts.length) {
    accounts = await walletRequest(wallet, "eth_requestAccounts", [], true);
  }
  if (!Array.isArray(accounts)) throw new ChainError("WALLET_ERROR");
  if (!accounts.length) throw new ChainError("WALLET_DISCONNECTED");
  return addressFor(accounts[0], "WALLET_ERROR");
}

function safeWalletError(error) {
  if (error instanceof ChainError) return error;
  if (walletHasCode(error, 4001) || error?.code === "ACTION_REJECTED") return new ChainError("ACTION_REJECTED");
  if (walletHasCode(error, 4100) || walletHasCode(error, 4900)) return new ChainError("WALLET_DISCONNECTED");
  if (walletHasCode(error, 4901)) return new ChainError("WALLET_WRONG_CHAIN");
  return new ChainError("WALLET_ERROR");
}

class BaseWalletSigner extends JsonRpcSigner {
  #wallet;

  constructor(wallet, account) {
    super(new BrowserProvider(wallet, BASE.chainId), account);
    this.#wallet = wallet;
  }

  async sendUncheckedTransaction(tx) {
    try {
      if (!(await walletOnBase(this.#wallet)) ||
          (tx.chainId != null && getUint(tx.chainId) !== BigInt(BASE.chainId))) {
        throw new ChainError("WALLET_WRONG_CHAIN");
      }
      if (await activeWalletAccount(this.#wallet) !== this.address) throw new ChainError("WALLET_ACCOUNT_CHANGED");
    } catch (error) {
      throw safeWalletError(error);
    }
    return super.sendUncheckedTransaction({ ...tx, chainId: BASE.chainId });
  }
}

/** Connect if needed, switch/add Base, and re-check the selected account before returning a signer. */
export async function getVaultSigner(expectedAccount) {
  const wallet = getWalletProvider();
  if (!wallet) throw new ChainError("WALLET_MISSING");
  try {
    const expected = expectedAccount == null ? null : addressFor(expectedAccount, "WALLET_ACCOUNT_CHANGED");
    const initial = await activeWalletAccount(wallet, expected === null);
    if (expected && initial !== expected) throw new ChainError("WALLET_ACCOUNT_CHANGED");
    await switchWalletToBase(wallet);
    const current = await activeWalletAccount(wallet);
    if (current !== initial) throw new ChainError("WALLET_ACCOUNT_CHANGED");
    if (!(await walletOnBase(wallet))) throw new ChainError("WALLET_WRONG_CHAIN");
    return new BaseWalletSigner(wallet, current);
  } catch (error) {
    throw safeWalletError(error);
  }
}

const baseTokenReadRunner = Object.freeze({
  provider: null,
  call: (tx) => withRead(BASE, (provider) => provider.call(tx)),
});

export function tokenFor(address, signer) {
  return new Contract(addressFor(address, "INVALID_TOKEN_ADDRESS"), TOKEN, signer ?? baseTokenReadRunner);
}

/**
 * Check bytecode on Base, then return an ERC20 contract with the given runner
 * (read-only if omitted). Code is necessary, but not proof of ERC20 support.
 * Call allowance(owner, CHAINS.baseSepolia.vaultAddress) and balanceOf on-chain;
 * this helper never signs, approves, or deposits. Token metadata is optional.
 */
export async function requireToken(address, runner) {
  address = addressFor(address, "INVALID_TOKEN_ADDRESS");
  async function checkCode(provider) {
    const code = await provider.getCode(address);
    if (!isHexString(code, true)) throw new Error("Invalid eth_getCode response");
    if (code === "0x") throw new ChainError("TOKEN_NO_CODE");
  }

  if (runner == null) {
    await withRead(BASE, checkCode);
  } else {
    const provider = runner.provider ?? runner;
    try {
      await deadline(async () => {
        if ((await provider.getNetwork()).chainId !== BigInt(BASE.chainId)) {
          throw new ChainError("WALLET_WRONG_CHAIN");
        }
        await checkCode(provider);
      });
    } catch (error) {
      if (error instanceof ChainError && error.code !== "TIMEOUT") throw error;
      if (error?.code === "NETWORK_ERROR" && error.event === "changed") throw new ChainError("WALLET_WRONG_CHAIN");
      throw new ChainError("TOKEN_CHECK_FAILED");
    }
  }
  return tokenFor(address, runner);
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
