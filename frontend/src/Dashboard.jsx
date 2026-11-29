import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getAddress, ZeroHash } from 'ethers';
import { CHAINS, LEGACY_DEPLOYMENT, deploymentFor } from './config';
import { creationFromReceipt, describeTransactionError, resolveCreationFromTxHash, getVaultSigner, mintedTickets, readVault, readWalletChainId, submitVaultCreation, switchVaultNetwork, toUserError, vaultFor } from './chain';
import { UserInputError, isTerminal, readRoute, routeUrl } from './model';
import { Button, Icon, InlineMessage, Mark, PageHeader } from './ui';
import Setup from './Setup';
import VaultView, { TechnicalDrawer } from './Vault';
import BeneficiaryView from './Beneficiary';
import './styles.css';

const navigation = [['vault', 'My Vault'], ['setup', 'Create Vault'], ['beneficiary', 'Claim']];
const headings = {
  vault: { title: 'My Vault', kicker: 'Check-ins & release', description: 'Check in to keep your plan waiting, or open a vault by its number.' },
  setup: { title: 'Create Vault', kicker: 'Your schedule, your people', description: 'Choose when to check in, who gets your funds, and what to leave them.' },
  beneficiary: { title: 'Claim', kicker: 'For beneficiaries', description: 'Find your share, check a claim ticket, or open a private note left for you.' },
};

const RECENT_TX_KEY = "omnikey.recentTxs.v1";
function loadRecentTxs() {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(RECENT_TX_KEY) || "[]");
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}
function persistRecentTx(entry) {
  try {
    const current = loadRecentTxs().filter((item) => item.hash !== entry.hash);
    const next = [{ ...entry, savedAt: Date.now() }, ...current].slice(0, 8);
    globalThis.localStorage?.setItem(RECENT_TX_KEY, JSON.stringify(next));
    return next;
  } catch {
    return [];
  }
}

function NetworkNote() {
  return <div className="network-note">
    <span className="network-caption"><i aria-hidden="true"/>Testnet deployment</span>
    <dl>
      <div><dt>Vault</dt><dd>{CHAINS.baseSepolia.name}</dd></div>
      <div><dt>Watcher</dt><dd>{CHAINS.reactiveLasna.name}</dd></div>
    </dl>
  </div>;
}

function useVault(id, contractAddress, enabled) {
  const [state, setState] = useState({ kind: 'idle' });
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
      if (request === serial.current && context.current === key) setState({ key, kind: 'ready', vault });
    } catch (error) {
      if (request !== serial.current || context.current !== key) return;
      if (error.code === 'VAULT_NOT_FOUND') setState({ key, kind: 'missing' });
      else setState(previous => ({ key, kind: 'error', text: toUserError(error, 'We couldn’t reach the test network. Try again in a moment.'), vault: previous.key === key ? previous.vault : null }));
    } finally { if (request === serial.current) working.current = false; }
  }, [id, contractAddress, key]);

  useEffect(() => {
    if (!key) return;
    void read();
    return () => { ++serial.current; working.current = false; };
  }, [read, key]);

  const current = !key ? { kind: 'idle' } : state.key === key ? state : { kind: 'loading' };
  const plan = current.vault;
  const done = plan && isTerminal(plan);
  const fast = plan?.releaseVersion === 1 && (plan.settlementRequested || plan.intervalSeconds <= 120);
  useEffect(() => {
    if (!key || done) return;
    const timer = window.setInterval(() => { if (!document.hidden) void read({ quiet: true }); }, fast ? 5_000 : 15_000);
    return () => window.clearInterval(timer);
  }, [read, key, done, fast]);
  return [current, read];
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

export default function App() {
  const [route, setRoute] = useState(() => readRoute(window.location));
  const [recentTxs, setRecentTxs] = useState(() => loadRecentTxs());
  const [account, setAccount] = useState('');
  const [walletChain, setWalletChain] = useState(null);
  const [connecting, setConnecting] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [editId, setEditId] = useState('');
  const [receiptTickets, setReceiptTickets] = useState({});
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  const txLock = useRef(false);
  const switchLock = useRef(false);
  const walletRequest = useRef(null);
  const walletAccount = useRef('');
  // Unqualified links shared before the cutover still open the original plan.
  const deployment = deploymentFor(route.contractAddress || (route.id ? LEGACY_DEPLOYMENT?.baseSepolia.vaultAddress : undefined));
  const contractAddress = deployment?.baseSepolia.vaultAddress;
  const vaultRoute = { id: route.id, contractAddress };
  const creationAvailable = true;
  const [load, refresh] = useVault(route.id, contractAddress, route.view !== 'setup');
  const vault = load.vault;
  const editing = route.view === 'vault' && !!vault && editId === route.id && !isTerminal(vault) && (!account || account === vault.owner);

  useEffect(() => {
    const updateRoute = () => { setRoute(readRoute(window.location)); setEditId(''); setNotice(previous => previous?.kind === 'loading' ? previous : null); };
    window.addEventListener('popstate', updateRoute);
    return () => window.removeEventListener('popstate', updateRoute);
  }, []);

  useEffect(() => {
    const ethereum = window.ethereum;
    if (!ethereum?.request) return;
    let listening = true;
    let accountChanged = false;
    let chainChanged = false;
    const updateAccount = accounts => {
      accountChanged = true;
      if (!listening) return;
      const next = accountFrom(accounts);
      walletAccount.current = next;
      setAccount(next);
    };
    const updateChain = chain => {
      chainChanged = true;
      const id = Number(chain);
      if (listening) setWalletChain(Number.isSafeInteger(id) && id > 0 ? id : null);
    };
    const disconnected = () => { updateAccount([]); updateChain(null); };
    Promise.resolve().then(() => ethereum.request({ method: 'eth_accounts' }))
      .then(accounts => { if (!accountChanged && !walletRequest.current && !walletAccount.current) updateAccount(accounts); }).catch(() => {});
    readWalletChainId().then(id => { if (!chainChanged) updateChain(id); }).catch(() => {});
    ethereum.on?.('accountsChanged', updateAccount);
    ethereum.on?.('chainChanged', updateChain);
    ethereum.on?.('disconnect', disconnected);
    return () => {
      listening = false;
      ethereum.removeListener?.('accountsChanged', updateAccount);
      ethereum.removeListener?.('chainChanged', updateChain);
      ethereum.removeListener?.('disconnect', disconnected);
    };
  }, []);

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
    if (id === route.id && contractAddress === activeAddress && route.person === null && !route.ticket) { void refresh(); return; }
    navigate(route.view, { id, contractAddress: activeAddress, scroll: false });
  }

  async function connectWallet() {
    if (walletAccount.current) return walletAccount.current;
    if (walletRequest.current) return walletRequest.current;
    if (!window.ethereum?.request) throw new UserInputError('Open this page in a wallet browser or add a browser wallet, then try again.');
    setConnecting(true);
    walletRequest.current = (async () => {
      const accounts = await window.ethereum.request({ method: 'eth_requestAccounts' });
      const next = accountFrom(accounts);
      if (!next) throw new UserInputError('No wallet was connected. Try connecting again.');
      walletAccount.current = next;
      setAccount(next);
      return next;
    })();
    try { return await walletRequest.current; }
    finally { walletRequest.current = null; setConnecting(false); }
  }

  async function refreshWalletNetwork() {
    try { setWalletChain(await readWalletChainId()); } catch { /* The next action checks again before it sends. */ }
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
    if (switchLock.current || txLock.current || walletRequest.current) return;
    switchLock.current = true;
    setSwitching(true);
    const scope = route.view === 'setup' || editing ? 'setup' : undefined;
    setNotice({ kind: 'loading', text: 'Confirm the switch to Base Sepolia in your wallet.' });
    try {
      const chainId = await switchVaultNetwork(walletAccount.current || undefined);
      setWalletChain(chainId);
      setNotice({ kind: 'success', text: 'Base Sepolia selected.' });
    } catch (error) {
      setNotice({ kind: 'error', scope, text: describeTransactionError(error, { fallback: 'Couldn’t switch to Base Sepolia.' }) });
      void refreshWalletNetwork();
    } finally { setSwitching(false); switchLock.current = false; }
  }

  async function runTx({ send, success, after, action, scope, vaultAddress = contractAddress, fallback = 'We couldn’t send that transaction.' }) {
    if (txLock.current || switchLock.current || connecting) return false;
    txLock.current = true;
    setBusy(true);
    setNotice({ kind: 'loading', text: 'Checking your wallet and transaction. Keep your wallet open.' });
    let hash, receipt;
    try {
      const signer = await getVaultSigner(await connectWallet(), { switchNetwork: false });
      setWalletChain(CHAINS.baseSepolia.chainId);
      const response = await send(signer, vaultFor(signer, vaultAddress));
      hash = response.hash;
      setRecentTxs(persistRecentTx({ hash, action: action || 'tx', vaultAddress }));
      setNotice({ kind: 'loading', text: 'Transaction sent. Waiting for the network to confirm…', hash });
      try { receipt = await response.wait(1, 120_000); }
      catch (error) {
        if (error?.code !== 'TRANSACTION_REPLACED' || error.cancelled || !error.receipt) throw error;
        receipt = error.receipt;
        hash = receipt.hash;
      }
      if (!receipt) throw new UserInputError('No receipt is available yet.');
      if (receipt.status !== 1) throw new UserInputError('Base Sepolia recorded a failed transaction but did not provide a revert reason.');
      let text;
      try { text = typeof success === 'function' ? await success(receipt) : success; }
      catch { text = 'Transaction confirmed. We couldn’t read all the receipt details. Open the receipt before trying again.'; }
      setNotice({ kind: 'success', text: text || 'Transaction confirmed.', hash });
      void after?.();
      return true;
    } catch (error) {
      const reason = error instanceof UserInputError ? error.message : describeTransactionError(error, { fallback, action });
      const pending = hash && !receipt && !error?.receipt && error?.code !== 'TRANSACTION_REPLACED';
      const text = pending ? `Transaction sent. Check the receipt before trying again. ${reason}` : reason;
      setNotice({ kind: 'error', text, hash, scope });
      if (error?.code === 'WALLET_WRONG_CHAIN' || error?.code === 'NETWORK_ERROR') void refreshWalletNetwork();
      return false;
    } finally { setBusy(false); txLock.current = false; }
  }

  function save(fields, currentVault) {
    if (!currentVault && !creationAvailable) return false;
    const { interval, grace, passphraseHash = ZeroHash, encryptedNote, sweep, accounts, shares, shards } = fields;
    return runTx({
      vaultAddress: currentVault?.contractAddress ?? CHAINS.baseSepolia.vaultAddress,
      action: currentVault ? 'updateVaultConfig' : 'createVault',
      scope: 'setup',
      send: async (signer, contract) => {
        if (!currentVault) return submitVaultCreation(signer, fields);
        if ((await signer.getAddress()) !== currentVault.owner) throw new UserInputError('Switch to the vault owner’s wallet to save changes.');
        // The contract treats zero as “leave the existing passphrase unchanged”.
        return contract.updateVaultConfig(currentVault.id, interval, grace, passphraseHash, encryptedNote, sweep, accounts, shares, shards);
      },
      success: async receipt => {
        if (currentVault) {
          setReceiptTickets(tickets => ({ ...tickets, [`${currentVault.contractAddress}/${currentVault.id}`]: mintedTickets(receipt, currentVault.contractAddress) }));
          setEditId('');
          focusHeading();
          return 'Plan updated. New claim tickets were issued.';
        }
        const activeAddress = CHAINS.baseSepolia.vaultAddress;
        let created;
        try {
          created = creationFromReceipt(receipt);
        } catch {
          created = await resolveCreationFromTxHash(receipt.hash || hash, activeAddress);
        }
        setReceiptTickets(tickets => ({ ...tickets, [`${activeAddress}/${created.id}`]: created.tickets }));
        setRecentTxs(persistRecentTx({ hash: receipt.hash || hash, action: 'createVault', vaultAddress: activeAddress, vaultId: String(created.id) }));
        navigate('vault', { id: String(created.id), contractAddress: activeAddress, keepNotice: true });
        return `Vault #${created.id} created. Your first check-in clock has started.`;
      },
      after: currentVault ? refresh : undefined,
      fallback: currentVault ? 'The wallet could not save these changes.' : 'The wallet could not complete the vault transaction.',
    });
  }

  const [resolvingTx, setResolvingTx] = useState(false);
  async function handleResolveRecentTx(entry) {
    if (!entry?.hash || resolvingTx) return;
    setResolvingTx(true);
    try {
      const activeAddress = entry.vaultAddress || CHAINS.baseSepolia.vaultAddress;
      const created = await resolveCreationFromTxHash(entry.hash, activeAddress);
      setReceiptTickets(tickets => ({ ...tickets, [`${activeAddress}/${created.id}`]: created.tickets }));
      setRecentTxs(persistRecentTx({ ...entry, vaultAddress: activeAddress, vaultId: String(created.id) }));
      navigate('vault', { id: String(created.id), contractAddress: activeAddress, keepNotice: true });
      setNotice({ kind: 'success', text: `Found Vault #${created.id} from your transaction.`, hash: entry.hash });
    } catch (err) {
      setNotice({ kind: 'error', text: toUserError(err, 'Could not read a VaultCreated event from that receipt yet.'), hash: entry.hash });
    } finally {
      setResolvingTx(false);
    }
  }

  const heading = editing ? { title: 'Edit your vault', kicker: 'Plan settings', description: 'Update the timing, beneficiaries, or recovery instructions.' } : headings[route.view];
  const cancelEdit = () => { setEditId(''); setNotice(previous => previous?.scope === 'setup' ? null : previous); focusHeading(); };
  const walletBusy = connecting || switching || busy;
  const needsBase = Boolean(account) && walletChain !== null && walletChain !== CHAINS.baseSepolia.chainId;
  const locked = walletBusy || (vault && load.kind !== 'ready');
  const submissionIssue = notice?.scope === 'setup' && notice.kind === 'error' && (route.view === 'setup' || editing) ? notice : null;

  return <div className="app-shell">
    <a className="skip-link" href="#main-content">Skip to content</a>
    <div className="site-header">
      <div className="shell header-inner">
        <AppLink className="wordmark" aria-label="OmniKey home" route={{ view: 'vault', ...vaultRoute }} onNavigate={navigate}><Mark/><span>OmniKey</span></AppLink>
        <nav className="site-nav" aria-label="Main">{navigation.map(([view, label]) => <AppLink key={view} route={{ view, ...vaultRoute }} onNavigate={navigate} aria-current={route.view === view ? 'page' : undefined}>{label}</AppLink>)}</nav>
        <div className="wallet-area">
          {needsBase ? <Button icon="wallet" className="connect-button network-switch" onClick={handleSwitchNetwork} disabled={walletBusy} aria-label="Switch to Base Sepolia">{switching ? 'Switching…' : 'Switch network'}</Button>
            : account ? <span className="wallet-connected"><span/> Wallet connected</span>
              : <Button icon="wallet" className="connect-button" onClick={handleConnect} disabled={walletBusy}>{connecting ? 'Connecting…' : 'Connect wallet'}</Button>}
        </div>
      </div>
    </div>

    <main className="shell main-content" id="main-content" tabIndex="-1">
      <PageHeader {...heading} action={editing ? <Button icon="left" variant="quiet" onClick={cancelEdit}>Back to vault</Button> : <NetworkNote/>}/>
      {notice && !submissionIssue && <InlineMessage kind={notice.kind} className="tx-message" action={notice.kind !== 'loading' && <button className="icon-button" type="button" aria-label="Dismiss message" onClick={() => setNotice(null)}><Icon name="close" size={16}/></button>}>
        {notice.text}{notice.hash && <> <a href={`${CHAINS.baseSepolia.explorer}/tx/${notice.hash}`} target="_blank" rel="noreferrer">View receipt <span aria-hidden="true">↗</span></a></>}
      </InlineMessage>}
      {recentTxs.length > 0 && !notice?.hash && <InlineMessage kind="info" className="tx-message">
        Recent sent tx: <code>{recentTxs[0].hash.slice(0, 10)}…{recentTxs[0].hash.slice(-6)}</code>
        {' '}<a href={`${CHAINS.baseSepolia.explorer}/tx/${recentTxs[0].hash}`} target="_blank" rel="noreferrer">View receipt <span aria-hidden="true">↗</span></a>
        {recentTxs[0].vaultId
          ? <> · <button type="button" className="link-button" onClick={() => navigate('vault', { id: recentTxs[0].vaultId, contractAddress: recentTxs[0].vaultAddress || CHAINS.baseSepolia.vaultAddress })}>Open Vault #{recentTxs[0].vaultId}</button></>
          : <> · <button type="button" className="link-button" disabled={resolvingTx} onClick={() => void handleResolveRecentTx(recentTxs[0])}>{resolvingTx ? 'Checking…' : 'Find vault'}</button></>}
      </InlineMessage>}
      {route.view !== 'setup' && route.id && !deployment && <InlineMessage kind="error">This link does not identify a supported OmniKey vault contract. Open another vault using its number.</InlineMessage>}
      {route.view === 'vault' && !editing && <VaultView id={route.id} vault={vault} load={load} refresh={refresh} onOpen={openVault} onSetup={() => navigate('setup')} onBeneficiary={() => navigate('beneficiary')} account={account} busy={locked} runTx={runTx} onEdit={() => { setEditId(route.id); focusHeading(); }}/>}
      {(route.view === 'setup' || editing) && <Setup key={editing ? `edit-${route.id}` : 'new'} vault={editing ? vault : null}
        onSave={fields => save(fields, editing ? vault : null)} onCancel={cancelEdit} busy={editing ? locked : walletBusy} account={account}
        creationAvailable={creationAvailable} needsBase={needsBase} onSwitchNetwork={handleSwitchNetwork} submissionIssue={submissionIssue}
        onDismissIssue={() => setNotice(previous => previous?.scope === 'setup' ? null : previous)}/>}
      {route.view === 'beneficiary' && <BeneficiaryView id={route.id} person={route.person} ticket={route.ticket} tickets={receiptTickets[`${contractAddress}/${route.id}`] || []} vault={vault} load={load} refresh={refresh} onOpen={openVault} onSelect={person => navigate('beneficiary', { person, scroll: false })} account={account} runTx={runTx} busy={locked}/>}
    </main>

    <footer className="shell footer">
      <TechnicalDrawer id={route.view === 'setup' || !contractAddress ? '' : route.id} vault={vault} account={account}
        contractAddress={route.view === 'setup' ? undefined : contractAddress}/>
      <div className="footer-line"><span><Mark size={20}/> OmniKey</span><p>Check-ins, release, and recovery on test networks.</p></div>
    </footer>
  </div>;
}
