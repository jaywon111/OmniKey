import AlertReminders from "./AlertReminders.jsx";
import VaultSharePass from "./VaultSharePass.jsx";
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getAddress, ZeroHash } from 'ethers';
import { CHAINS, LEGACY_DEPLOYMENT, deploymentFor } from './config';
import { creationFromReceipt, describeTransactionError, resolveCreationFromTxHash, getVaultSigner, mintedTickets, readVault, readWalletChainId, submitVaultAction, submitVaultCreation, switchVaultNetwork, toUserError, vaultFor } from './chain';
import { UserInputError, isTerminal, readRoute, routeUrl } from './model';
import { vaultReleaseState } from './release.js';
import { Button, Disclosure, Icon, InlineMessage, Mark, PageHeader, WalletProgress } from './ui';
import Setup from './Setup';
import VaultView, { TechnicalDrawer } from './Vault';
import BeneficiaryView from './Beneficiary';
import { useWatcherStatus } from './ReleaseRoute';
import { MAX_SAMPLE_AGE } from './vault-clock.js';
import './styles.css';
import './workspace.css';

const navigation = [['vault', 'My Vault'], ['setup', 'Create Vault'], ['beneficiary', 'Claim']];
const activityLabels = {
  createVault: 'Vault creation', updateVaultConfig: 'Plan update', ping: 'Check-in',
  requestSettlement: 'Release request', depositAssets: 'Deposit', approveToken: 'Token approval', closeVault: 'Vault closure',
};

const RECENT_TX_KEY = "omnikey.recentTxs.v1";
function loadRecentTxs() {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(RECENT_TX_KEY) || "[]");
    return Array.isArray(raw) ? raw.filter(item => typeof item?.hash === 'string' && /^0x[\da-f]{64}$/i.test(item.hash))
      .map(item => ({ ...item, vaultAddress: item.vaultAddress || LEGACY_DEPLOYMENT.baseSepolia.vaultAddress })) : [];
  } catch {
    return [];
  }
}
function persistRecentTx(entry, inMemory) {
  const saved = new Map([...loadRecentTxs(), ...inMemory].map(item => [item.hash, item]));
  saved.delete(entry.hash);
  if (entry.replaces) saved.delete(entry.replaces);
  const next = [{ ...entry, savedAt: Date.now() }, ...[...saved.values()].sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))].slice(0, 8);
  try { globalThis.localStorage?.setItem(RECENT_TX_KEY, JSON.stringify(next)); }
  catch { /* Wallet browsers can block storage; keep this session’s activity. */ }
  return next;
}

function ReceiptLink({ hash }) {
  return <a className="receipt-link" href={`${CHAINS.baseSepolia.explorer}/tx/${hash}`} target="_blank" rel="noreferrer">View receipt <Icon name="upRight" size={15}/></a>;
}

function WalletActivity({ entries, resolving, onResolve, onOpen }) {
  if (!entries.length) return null;
  return <Disclosure className="wallet-activity" icon="receipt" title="Wallet activity" hint="Receipts and vaults created on this device">
    <ul className="activity-list">{entries.map(entry => <li key={entry.hash}>
      <div><strong>{Object.hasOwn(activityLabels, entry.action) ? activityLabels[entry.action] : 'Wallet transaction'}</strong>{entry.vaultId && <small>Vault #{entry.vaultId}</small>}</div>
      <div className="button-row">
        {entry.action === 'createVault' && (entry.vaultId
          ? <Button variant="quiet" trailing="arrow" onClick={() => onOpen(entry)}>Open vault</Button>
          : <Button variant="quiet" trailing="arrow" onClick={() => onResolve(entry)} disabled={Boolean(resolving)}>{resolving === entry.hash ? 'Finding vault…' : 'Find created vault'}</Button>)}
        <ReceiptLink hash={entry.hash}/>
      </div>
    </li>)}</ul>
  </Disclosure>;
}

/** @typedef {{kind:string, key?:string, vault?:Awaited<ReturnType<typeof readVault>>, sampleAt?:number, text?:string}} VaultReadState */
/** @returns {[VaultReadState, ()=>Promise<void>]} */
function useVault(id, contractAddress, enabled) {
  const [state, setState] = useState(/** @type {VaultReadState} */ ({ kind: 'idle' }));
  const key = enabled && id && contractAddress ? `${contractAddress}/${id}` : '';
  const serial = useRef(0);
  const working = useRef(false);
  const context = useRef(key);
  context.current = key;
  const read = useCallback(async ({ quiet = false } = {}) => {
    if (!key || context.current !== key || (quiet && working.current)) return;
    const request = ++serial.current;
    working.current = true;
    if (!quiet) setState(previous => previous.key === key && previous.vault ? { ...previous, kind: 'refreshing' } : { key, kind: 'loading' });
    try {
      const vault = await readVault(BigInt(id), contractAddress);
      const observed = performance.now();
      if (request === serial.current && context.current === key) setState(previous => {
        const prior = previous.key === key ? previous : null;
        if (prior?.vault && vault.blockTime < prior.vault.blockTime) {
          return { ...prior, kind: 'stale', text: 'Base returned an older block. Refresh before making changes.' };
        }
        // A successful RPC response is not necessarily a newer block.
        const sampleAt = prior?.vault?.blockTime === vault.blockTime ? prior.sampleAt ?? observed : observed;
        const stalled = !isTerminal(vault) && observed - sampleAt >= MAX_SAMPLE_AGE * 1000;
        return { key, vault, sampleAt, kind: stalled ? 'stale' : 'ready', text: stalled ? 'The Base block hasn’t advanced. Refresh before making changes.' : undefined };
      });
    } catch (error) {
      if (request !== serial.current || context.current !== key) return;
      if (error.code === 'VAULT_NOT_FOUND') setState({ key, kind: 'missing' });
      else setState(previous => ({ ...(previous.key === key ? previous : {}), key, kind: 'error', text: toUserError(error, 'We couldn’t reach Base Sepolia. Check your connection and try again.') }));
    } finally { if (request === serial.current) working.current = false; }
  }, [id, contractAddress, key]);

  useEffect(() => {
    if (!key) return;
    void read();
    return () => { ++serial.current; working.current = false; };
  }, [read, key]);

  /** @type {VaultReadState} */
  const current = !key ? { kind: 'idle' } : state.key === key ? state : { kind: 'loading' };
  const plan = current.vault;
  const done = plan && isTerminal(plan);
  const fast = plan?.releaseVersion === 1 && (plan.settlementRequested || plan.intervalSeconds <= 120);
  useEffect(() => {
    if (!key || done) return;
    const sync = () => { if (!document.hidden) void read({ quiet: true }); };
    const timer = window.setInterval(sync, fast ? 5_000 : 15_000);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('focus', sync);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', sync); window.removeEventListener('focus', sync); };
  }, [read, key, done, fast]);
  const refresh = useCallback(() => read(), [read]);
  return [current, refresh];
}

function accountFrom(accounts) {
  try { return getAddress(accounts[0]); } catch { return ''; }
}

function focusHeading(scroll = true) {
  requestAnimationFrame(() => {
    document.getElementById('page-title')?.focus({ preventScroll: true });
    if (scroll) window.scrollTo({ top: 0, behavior: 'instant' });
  });
}

function AppLink({ route, onNavigate, children, ...props }) {
  return <a href={routeUrl(window.location, route)} onClick={event => {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(route.view, route);
  }} {...props}>{children}</a>;
}


class ViewErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, message: '' };
  }
  static getDerivedStateFromError(error) {
    return { hasError: true, message: error?.message || 'Unable to display this view.' };
  }
  componentDidCatch() {}
  render() {
    if (this.state.hasError) {
      return (
        <div className="panel" role="alert">
          <h2>Couldn’t open this view</h2>
          <p>{this.state.message}</p>
          <button type="button" className="button" onClick={() => this.setState({ hasError: false, message: '' })}>
            Try again
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const [route, setRoute] = useState(() => readRoute(window.location));
  const [recentTxs, setRecentTxs] = useState(loadRecentTxs);
  const recent = useRef(recentTxs);
  function recordActivity(entry) {
    recent.current = persistRecentTx(entry, recent.current);
    setRecentTxs(recent.current);
  }
  const [account, setAccount] = useState('');
  const [walletProvider, setWalletProvider] = useState(() => window.ethereum);
  const [walletChain, setWalletChain] = useState(null);
  const [connecting, setConnecting] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [editId, setEditId] = useState('');
  const [receiptTickets, setReceiptTickets] = useState({});
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  const [resolvingTx, setResolvingTx] = useState('');
  const txLock = useRef(false);
  const switchLock = useRef(false);
  const resolutionLock = useRef(false);
  const walletRequest = useRef(null);
  const walletAccount = useRef('');
  const accountRevision = useRef(0);
  const chainRevision = useRef(0);
  // Unqualified links shared before the cutover still open the original plan.
  const deployment = deploymentFor(route.contractAddress || (route.id ? LEGACY_DEPLOYMENT?.baseSepolia.vaultAddress : undefined));
  const contractAddress = deployment?.baseSepolia.vaultAddress;
  // Changing areas must not turn an unsupported contract into a legacy vault number.
  const vaultRoute = deployment ? { id: route.id, contractAddress } : { id: '', contractAddress: CHAINS.baseSepolia.vaultAddress };
  const creationAvailable = true;
  const [load, refresh] = useVault(route.id, contractAddress, route.view !== 'setup');
  const vault = load.vault;
  const release = vault ? vaultReleaseState(vault) : null;
  const editing = route.view === 'vault' && release?.canManage === true && editId === route.id && (!account || account === vault?.owner);

  const watcher = useWatcherStatus(vault?.id, vault?.contractAddress,
    Boolean(vault && !editing && route.view !== 'setup' && vault.releaseVersion === 1), { poll: Boolean(vault && !isTerminal(vault)) });

  useEffect(() => {
    const updateRoute = () => { setRoute(readRoute(window.location)); setEditId(''); setNotice(previous => previous?.kind === 'loading' ? previous : null); };
    window.addEventListener('popstate', updateRoute);
    return () => window.removeEventListener('popstate', updateRoute);
  }, []);

  useEffect(() => {
    const detectWallet = () => { if (window.ethereum?.request) setWalletProvider(window.ethereum); };
    window.addEventListener('ethereum#initialized', detectWallet);
    window.addEventListener('focus', detectWallet);
    detectWallet();
    return () => {
      window.removeEventListener('ethereum#initialized', detectWallet);
      window.removeEventListener('focus', detectWallet);
    };
  }, []);

  const refreshWalletNetwork = useCallback(async () => {
    const ethereum = window.ethereum;
    const revision = ++chainRevision.current;
    try {
      const id = await readWalletChainId();
      if (revision === chainRevision.current && ethereum === window.ethereum) setWalletChain(id);
    } catch { /* The next action checks again before it sends. */ }
  }, []);

  const refreshWalletAccount = useCallback(async (ethereum, keepOnEmpty = false) => {
    if (!ethereum?.request || ethereum !== window.ethereum || walletRequest.current) return;
    const revision = ++accountRevision.current;
    try {
      const next = accountFrom(await ethereum.request({ method: 'eth_accounts' }));
      if (revision !== accountRevision.current || ethereum !== window.ethereum || walletRequest.current) return;
      if (!next && (keepOnEmpty || switchLock.current)) return;
      walletAccount.current = next;
      setAccount(next);
    } catch { /* Keep the last address until the wallet reports a change. */ }
  }, []);

  useEffect(() => {
    const ethereum = walletProvider;
    if (!ethereum?.request) return;
    let listening = true;
    const current = () => listening && ethereum === window.ethereum;
    const updateAccount = accounts => {
      if (!current()) return;
      accountRevision.current += 1;
      const next = accountFrom(accounts);
      // Some wallets briefly expose no accounts while switching chains.
      if (!next && (switchLock.current || walletRequest.current)) return;
      walletAccount.current = next;
      setAccount(next);
    };
    const updateChain = chain => {
      if (!current()) return;
      chainRevision.current += 1;
      const id = Number(chain);
      setWalletChain(Number.isSafeInteger(id) && id > 0 ? id : null);
    };
    const disconnected = () => {
      if (!current() || switchLock.current) return;
      accountRevision.current += 1;
      walletAccount.current = '';
      setAccount('');
      updateChain(null);
    };
    const readWallet = () => {
      if (!current()) return;
      void refreshWalletAccount(ethereum, switchLock.current);
      void refreshWalletNetwork();
    };
    ethereum.on?.('accountsChanged', updateAccount);
    ethereum.on?.('chainChanged', updateChain);
    ethereum.on?.('disconnect', disconnected);
    window.addEventListener('focus', readWallet);
    readWallet();
    return () => {
      listening = false;
      window.removeEventListener('focus', readWallet);
      ethereum.removeListener?.('accountsChanged', updateAccount);
      ethereum.removeListener?.('chainChanged', updateChain);
      ethereum.removeListener?.('disconnect', disconnected);
    };
  }, [walletProvider, refreshWalletAccount, refreshWalletNetwork]);

  function navigate(view, { id = route.id, person = null, ticket = '', keepNotice = false, scroll = true,
    contractAddress: target = contractAddress ?? route.contractAddress } = {}) {
    const next = { view, id, person, ticket, contractAddress: target };
    const url = routeUrl(window.location, next);
    if (url !== window.location.href) window.history.pushState(null, '', url);
    setEditId('');
    if ((view !== route.view || id !== route.id || target !== contractAddress) && !keepNotice) {
      setNotice(previous => previous?.kind === 'loading' ? previous : null);
    }
    setRoute(next);
    if (scroll) focusHeading();
  }

  function openVault(id) {
    const activeAddress = CHAINS.baseSepolia.vaultAddress;
    if (id === route.id && contractAddress === activeAddress && route.person === null && !route.ticket) { void refresh(); focusHeading(); return; }
    navigate(route.view, { id, contractAddress: activeAddress });
  }

  async function connectWallet() {
    const ethereum = window.ethereum;
    if (!ethereum?.request) throw new UserInputError('Open this page in a wallet browser or add a browser wallet, then try again.');
    setWalletProvider(ethereum);
    if (walletAccount.current && ethereum === walletProvider) return walletAccount.current;
    if (walletRequest.current) throw new UserInputError('A connection request is still open. Approve or dismiss it in your wallet.');
    setConnecting(true);
    const request = Promise.resolve().then(() => ethereum.request({ method: 'eth_requestAccounts' })).then(accounts => {
      if (ethereum !== window.ethereum) throw new UserInputError('The wallet changed. Connect the wallet you want to use.');
      const next = accountFrom(accounts);
      if (!next) throw new UserInputError('No wallet was connected. Try connecting again.');
      accountRevision.current += 1;
      walletAccount.current = next;
      setAccount(next);
      return next;
    });
    walletRequest.current = request;
    const releasePrompt = () => { if (walletRequest.current === request) walletRequest.current = null; };
    void request.then(releasePrompt, releasePrompt);
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new UserInputError('The wallet hasn’t answered. Open it to finish or dismiss the connection request.')), 120_000);
    });
    try { return await Promise.race([request, timeout]); }
    finally { clearTimeout(timer); setConnecting(false); }
  }

  async function handleConnect() {
    try {
      await connectWallet();
      void refreshWalletNetwork();
      setNotice({ kind: 'success', text: 'Wallet connected.' });
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof UserInputError ? error.message : describeTransactionError(error, { fallback: 'Couldn’t connect your wallet.' }) });
    }
  }

  async function handleSwitchNetwork() {
    if (switchLock.current || txLock.current || resolutionLock.current || walletRequest.current || connecting) return;
    const ethereum = window.ethereum;
    switchLock.current = true;
    setSwitching(true);
    let keepAccount = false;
    const scope = route.view === 'setup' || editing ? 'setup' : undefined;
    setNotice({ kind: 'loading', text: 'Confirm the switch to Base Sepolia in your wallet.' });
    try {
      const chainId = await switchVaultNetwork(walletAccount.current || undefined);
      if (ethereum !== window.ethereum) throw new UserInputError('The wallet changed. Connect the wallet you want to use.');
      chainRevision.current += 1;
      setWalletChain(chainId);
      keepAccount = true;
      setNotice({ kind: 'success', text: 'Base Sepolia selected.' });
    } catch (error) {
      keepAccount = error?.code === 'WALLET_DISCONNECTED';
      setNotice({ kind: 'error', scope, text: describeTransactionError(error, { fallback: 'Couldn’t switch to Base Sepolia.' }) });
      void refreshWalletNetwork();
    } finally {
      switchLock.current = false;
      setSwitching(false);
      const currentProvider = window.ethereum;
      if (currentProvider !== ethereum) setWalletProvider(currentProvider);
      void refreshWalletAccount(currentProvider, currentProvider === ethereum && keepAccount);
    }
  }

  async function runTx({ send, success, after, action, scope, vaultAddress = contractAddress, fallback = 'We couldn’t send that transaction.' }) {
    if (txLock.current || switchLock.current || resolutionLock.current || connecting) return false;
    txLock.current = true;
    setBusy(true);
    const signedFor = action === 'createVault' ? 'new' : `${vaultAddress}/${route.id}`;
    const activity = activityLabels[action] || 'Wallet transaction';
    const label = signedFor === 'new' || !route.id ? activity : `${activity} · Vault #${route.id}`;
    setNotice({ kind: 'loading', signedFor, action, title: `${label} · Wallet review`, text: 'Check the network and amount in your wallet before confirming.' });
    let hash, receipt;
    try {
      const signer = await getVaultSigner(await connectWallet(), { switchNetwork: false });
      chainRevision.current += 1;
      setWalletChain(CHAINS.baseSepolia.chainId);
      const response = await send(signer, vaultFor(signer, vaultAddress));
      hash = response.hash;
      recordActivity({ hash, action: action || 'tx', vaultAddress });
      setNotice({ kind: 'loading', signedFor, action, title: `${label} · Sent to Base`, text: 'You can close your wallet. Waiting for the first confirmation on Base Sepolia.', hash });
      try { receipt = await response.wait(1, 120_000); }
      catch (error) {
        if (error?.code !== 'TRANSACTION_REPLACED' || error.cancelled || !error.receipt) throw error;
        receipt = error.receipt;
        const originalHash = hash;
        hash = receipt.hash || error.replacement?.hash || hash;
        if (hash !== originalHash) {
          recent.current = recent.current.filter(item => item.hash !== originalHash);
          recordActivity({ hash, action: action || 'tx', vaultAddress, replaces: originalHash });
        }
      }
      if (!receipt) throw new UserInputError('No receipt is available yet.');
      if (receipt.status !== 1) throw new UserInputError('Base Sepolia recorded a failed transaction but did not provide a revert reason.');
      let text;
      try { text = typeof success === 'function' ? await success(receipt, hash) : success; }
      catch { text = 'Transaction confirmed. We couldn’t read all the receipt details. Open the receipt before trying again.'; }
      setNotice({ kind: 'success', action, title: `${label} · Confirmed on Base`, text: text || 'Transaction confirmed.', hash });
      await after?.();
      return true;
    } catch (error) {
      const reason = error instanceof UserInputError ? error.message : describeTransactionError(error, { fallback, action });
      const pending = hash && !receipt && !error?.receipt && error?.code !== 'TRANSACTION_REPLACED';
      const text = pending ? `Transaction sent. Check the receipt before trying again. ${reason}` : reason;
      setNotice({ kind: pending ? 'warning' : 'error', action, title: pending ? `${label} · Confirmation unknown` : `${label} not completed`, text, hash, scope });
      if (error?.code === 'WALLET_WRONG_CHAIN' || error?.code === 'NETWORK_ERROR') void refreshWalletNetwork();
      return false;
    } finally { setBusy(false); txLock.current = false; }
  }

  function save(fields, currentVault) {
    if (currentVault ? !vaultReleaseState(currentVault).canManage : !creationAvailable) return false;
    const { interval, grace, passphraseHash = ZeroHash, encryptedNote, sweep, accounts, shares, shards } = fields;
    return runTx({
      vaultAddress: currentVault?.contractAddress ?? CHAINS.baseSepolia.vaultAddress,
      action: currentVault ? 'updateVaultConfig' : 'createVault',
      scope: 'setup',
      send: async (signer, contract) => {
        if (!currentVault) return submitVaultCreation(signer, fields);
        if ((await signer.getAddress()) !== currentVault.owner) throw new UserInputError('Switch to the vault owner’s wallet to save changes.');
        // The contract treats zero as “leave the existing passphrase unchanged”.
        return submitVaultAction(signer, contract.updateVaultConfig, currentVault.id, interval, grace, passphraseHash, encryptedNote, sweep, accounts, shares, shards);
      },
      success: async (receipt, hash) => {
        if (currentVault) {
          setReceiptTickets(tickets => ({ ...tickets, [`${currentVault.contractAddress}/${currentVault.id}`]: mintedTickets(receipt, currentVault.contractAddress) }));
          setEditId('');
          focusHeading();
          return 'Plan updated. New claim tickets were issued.';
        }
        const activeAddress = CHAINS.baseSepolia.vaultAddress;
        let created;
        const confirmedHash = receipt.hash || hash;
        try {
          created = creationFromReceipt(receipt, activeAddress);
        } catch {
          created = await resolveCreationFromTxHash(confirmedHash, activeAddress);
        }
        setReceiptTickets(tickets => ({ ...tickets, [`${activeAddress}/${created.id}`]: created.tickets }));
        recordActivity({ hash: confirmedHash, action: 'createVault', vaultAddress: activeAddress, vaultId: String(created.id) });
        navigate('vault', { id: String(created.id), contractAddress: activeAddress, keepNotice: true });
        return `Vault #${created.id} created. Your first check-in clock has started.`;
      },
      after: currentVault ? refresh : undefined,
      fallback: currentVault ? 'The wallet could not save these changes.' : 'The wallet could not complete the vault transaction.',
    });
  }

  async function handleResolveRecentTx(entry) {
    if (entry?.action !== 'createVault' || !entry.hash || resolutionLock.current || txLock.current || switchLock.current || walletRequest.current) return;
    resolutionLock.current = true;
    setResolvingTx(entry.hash);
    setNotice({ kind: 'loading', text: 'Looking up the vault in your receipt…', hash: entry.hash });
    try {
      const activeAddress = deploymentFor(entry.vaultAddress)?.baseSepolia.vaultAddress;
      if (!activeAddress) throw new UserInputError('This receipt is for an unsupported vault contract.');
      const created = await resolveCreationFromTxHash(entry.hash, activeAddress);
      setReceiptTickets(tickets => ({ ...tickets, [`${activeAddress}/${created.id}`]: created.tickets }));
      recordActivity({ ...entry, vaultAddress: activeAddress, vaultId: String(created.id) });
      navigate('vault', { id: String(created.id), contractAddress: activeAddress, keepNotice: true });
      setNotice({ kind: 'success', text: `Vault #${created.id} found.`, hash: entry.hash });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof UserInputError ? err.message : toUserError(err, 'Couldn’t find a vault in this receipt yet.'), hash: entry.hash });
    } finally {
      setResolvingTx('');
      resolutionLock.current = false;
    }
  }

  const heading = editing
    ? { title: 'Edit your vault', description: 'Change when you check in, who receives your funds, or what you leave them.' }
    : { title: 'Create a vault', description: 'Set a check-in schedule, choose who gets a share, and leave a private note if you’d like.' };
  const cancelEdit = () => { setEditId(''); setNotice(previous => previous?.scope === 'setup' ? null : previous); focusHeading(); };
  const walletBusy = connecting || switching || busy || Boolean(resolvingTx);
  const needsBase = Boolean(account) && walletChain !== null && walletChain !== CHAINS.baseSepolia.chainId;
  const locked = walletBusy || (vault && load.kind !== 'ready');
  const showVaultExtras = route.view === 'vault' && !editing && release?.canManage;
  const submissionIssue = notice?.scope === 'setup' && ['warning', 'error'].includes(notice.kind) && (route.view === 'setup' || editing) ? notice : null;
  const unsupportedLink = Boolean(route.id && !deployment);
  const unresolvedNotice = notice?.hash && recentTxs.find(entry => entry.hash === notice.hash && entry.action === 'createVault' && !entry.vaultId);

  const visiblePlan = route.view === 'setup' ? 'new' : `${contractAddress}/${route.id}`;
  const progress = busy && notice?.kind === 'loading' && notice.signedFor === visiblePlan ? notice : null;
  return <WalletProgress.Provider value={progress}><div className="app-shell">
      <div className="ok-backdrop" aria-hidden="true">
        <img src="/vault-bg.jpg" alt="" className="ok-backdrop__img" />
        <div className="ok-backdrop__scrim" />
      </div>
    <a className="skip-link" href="#main-content">Skip to content</a>
    <header className="site-header">
      <div className="shell header-inner">
        <AppLink className="wordmark" aria-label="OmniKey home" route={{ view: 'vault', id: '', contractAddress: '' }} onNavigate={navigate}><Mark/><span>OmniKey<small>Test network</small></span></AppLink>
        <nav className="site-nav" aria-label="Main">{navigation.map(([view, label]) => <AppLink key={view} route={{ view, ...vaultRoute }} onNavigate={navigate} aria-current={route.view === view ? 'page' : undefined}>{label}<i className="nav-indicator" aria-hidden="true"/></AppLink>)}</nav>
        <div className="wallet-area">
          <span className="network-context"><i aria-hidden="true"/> Test network</span>
          {needsBase ? <Button icon="wallet" className="connect-button network-switch" onClick={handleSwitchNetwork} disabled={walletBusy} aria-label="Switch to Base Sepolia">{switching ? 'Switching…' : 'Switch network'}</Button>
            : account ? <span className="wallet-connected wallet-badge" role="status" title={account}><Icon name="check" size={16}/>{`${account.slice(0, 6)}…${account.slice(-4)}`}</span>
              : <Button icon="wallet" className="connect-button" onClick={handleConnect} disabled={walletBusy}>{connecting ? 'Connecting…' : 'Connect wallet'}</Button>}
        </div>
      </div>
    </header>

    <main className="shell main-content" id="main-content" tabIndex={-1}>
      <ViewErrorBoundary key={`${route.view}-${editing ? 'edit' : 'main'}`}>
      {notice && !submissionIssue && <InlineMessage kind={notice.kind} className="tx-message" action={notice.kind !== 'loading' && <button className="icon-button" type="button" aria-label="Dismiss message" onClick={() => setNotice(null)}><Icon name="close" size={16}/></button>}>
        {notice.title && <strong className="tx-title">{notice.title}</strong>}
        {notice.text}
        {notice.hash && <div className="button-row notice-tools"><ReceiptLink hash={notice.hash}/>
          {notice.kind !== 'loading' && unresolvedNotice && <Button variant="quiet" onClick={() => void handleResolveRecentTx(unresolvedNotice)} disabled={Boolean(resolvingTx)}>Find created vault</Button>}
        </div>}
      </InlineMessage>}
      {(route.view === 'setup' || editing) && <PageHeader {...heading} enter action={editing && <Button icon="left" variant="quiet" onClick={cancelEdit}>Back to vault</Button>}/>}
      {route.view === 'vault' && !editing && <VaultView id={route.id} vault={vault} watcher={watcher} needsBase={needsBase} onSwitchNetwork={handleSwitchNetwork} load={load} refresh={refresh} onOpen={openVault} onSetup={() => navigate('setup')} onBeneficiary={() => navigate('beneficiary')} account={account} busy={locked} runTx={runTx} unsupportedLink={unsupportedLink} onEdit={() => { setEditId(route.id); focusHeading(); }}/>}
      {(route.view === 'setup' || editing) && <Setup key={editing ? `edit-${route.id}` : 'new'} vault={editing ? vault : null}
        onSave={fields => save(fields, editing ? vault : null)} onCancel={cancelEdit} busy={editing ? locked : walletBusy} account={account}
        creationAvailable={creationAvailable} needsBase={needsBase} onSwitchNetwork={handleSwitchNetwork} submissionIssue={submissionIssue}
        onResolveCreation={submissionIssue && unresolvedNotice ? () => handleResolveRecentTx(unresolvedNotice) : undefined}
        onDismissIssue={() => setNotice(previous => previous?.scope === 'setup' ? null : previous)}/>}
      {route.view === 'beneficiary' && <BeneficiaryView id={route.id} watcher={watcher} person={route.person} ticket={route.ticket} tickets={receiptTickets[`${contractAddress}/${route.id}`] || []} vault={vault} load={load} refresh={refresh} onOpen={openVault} onSelect={person => navigate('beneficiary', { person, scroll: false })} account={account} runTx={runTx} busy={locked} unsupportedLink={unsupportedLink}/>}
      <WalletActivity entries={recentTxs} resolving={resolvingTx || (busy ? 'busy' : '')} onResolve={handleResolveRecentTx}
        onOpen={entry => navigate('vault', { id: entry.vaultId, contractAddress: entry.vaultAddress || CHAINS.baseSepolia.vaultAddress })}/>
      {showVaultExtras && vault && <>
        {vault.releaseVersion === 1 && <AlertReminders vaultId={route.id} intervalSeconds={vault.intervalSeconds} graceSeconds={vault.graceSeconds}/>}
        <VaultSharePass vaultId={route.id} intervalSeconds={vault.intervalSeconds} graceSeconds={vault.graceSeconds}
          statusLabel={release.kind === 'grace' ? 'Grace buffer' : release.warningVisible ? '80% warning' : 'Active'}/>
      </>}
          </ViewErrorBoundary>
    </main>

    <footer className="shell footer">
      <TechnicalDrawer id={route.view === 'setup' || !contractAddress ? '' : route.id} vault={vault} account={account} watcher={watcher}
        contractAddress={route.view === 'setup' ? undefined : contractAddress}/>
      <div className="footer-line ok-glass">
        <div className="footer-brand"><Mark size={20}/> <strong>OmniKey</strong></div>
        <div className="footer-chains"><span>{CHAINS.baseSepolia.name} vault</span><span aria-hidden="true">·</span><span>{CHAINS.reactiveLasna.name} watcher</span></div>
      </div>
    </footer>
  </div></WalletProgress.Provider>;
}
