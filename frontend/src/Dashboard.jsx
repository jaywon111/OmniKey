import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getAddress } from 'ethers';
import { CHAINS } from './config';
import { creationFromReceipt, getVaultSigner, mintedTickets, readVault, requireToken, toUserError, vaultFor } from './chain';
import { UserInputError, isTerminal, readRoute, routeUrl } from './model';
import { Button, Icon, InlineMessage, Mark, PageHeader } from './ui';
import Setup from './Setup';
import VaultView, { TechnicalDrawer } from './Vault';
import Simulation from './Simulation';
import BeneficiaryView from './Beneficiary';
import './styles.css';

const navigation = [
  ['vault', 'My vault'], ['setup', 'Set up'], ['simulator', 'Simulator'], ['beneficiary', 'Beneficiary'],
];
const headings = {
  vault: { title: 'Your vault', description: 'Set aside test funds for the people you choose. A check-in keeps your plan on hold.' },
  setup: { title: 'Set up a vault', description: 'Choose when to check in, who gets your funds, and what to leave them.' },
  simulator: { title: 'Time horizon', description: 'Explore a check-in cycle and see when a release could be requested.' },
  beneficiary: { title: 'Beneficiary details', description: 'Find your listed share, check a claim ticket, or open a note left for you.' },
};

function NetworkNote() {
  return <div className="network-note">
    <span className="network-caption"><i aria-hidden="true"/>Testnet deployment</span>
    <dl>
      <div><dt>Vault</dt><dd>{CHAINS.baseSepolia.name}</dd></div>
      <div><dt>Watcher</dt><dd>{CHAINS.reactiveLasna.name}</dd></div>
    </dl>
  </div>;
}

function useVault(id, enabled) {
  const [state, setState] = useState({ kind: 'idle' });
  const serial = useRef(0);
  const working = useRef(false);
  const context = useRef({ id, enabled });
  context.current = { id, enabled };

  const read = useCallback(async ({ quiet = false } = {}) => {
    if (!enabled || !id || !context.current.enabled || context.current.id !== id || (quiet && working.current)) return;
    const request = ++serial.current;
    working.current = true;
    if (!quiet) setState(previous => previous.id === id && previous.vault ? { ...previous, kind: 'refreshing' } : { id, kind: 'loading' });
    try {
      const vault = await readVault(BigInt(id));
      if (request === serial.current) setState({ id, kind: 'ready', vault });
    } catch (error) {
      if (request !== serial.current) return;
      if (error.code === 'VAULT_NOT_FOUND') setState({ id, kind: 'missing' });
      else setState(previous => ({ id, kind: 'error', text: toUserError(error, 'We couldn’t reach the test network. Try again in a moment.'), vault: previous.id === id ? previous.vault : null }));
    } finally { if (request === serial.current) working.current = false; }
  }, [id, enabled]);

  useEffect(() => {
    if (!id || !enabled) return;
    void read();
    const timer = window.setInterval(() => { if (!document.hidden) void read({ quiet: true }); }, 15_000);
    return () => { ++serial.current; working.current = false; window.clearInterval(timer); };
  }, [read, id, enabled]);

  return [!id || !enabled ? { kind: 'idle' } : state.id === id ? state : { kind: 'loading' }, read];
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
  const [account, setAccount] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [editId, setEditId] = useState('');
  const [receiptTickets, setReceiptTickets] = useState({});
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  const txLock = useRef(false);
  const walletRequest = useRef(null);
  const walletAccount = useRef('');
  const [load, refresh] = useVault(route.id, route.view !== 'setup');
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
    const updateAccount = accounts => {
      if (!listening) return;
      const next = accountFrom(accounts);
      walletAccount.current = next;
      setAccount(next);
    };
    const disconnected = () => updateAccount([]);
    ethereum.request({ method: 'eth_accounts' }).then(updateAccount).catch(() => {});
    ethereum.on?.('accountsChanged', updateAccount);
    ethereum.on?.('disconnect', disconnected);
    return () => {
      listening = false;
      ethereum.removeListener?.('accountsChanged', updateAccount);
      ethereum.removeListener?.('disconnect', disconnected);
    };
  }, []);

  function navigate(view, { id = route.id, person = null, ticket = '', keepNotice = false, scroll = true } = {}) {
    const next = { view, id, person, ticket };
    const url = routeUrl(window.location, next);
    if (url !== window.location.href) window.history.pushState(null, '', url);
    setEditId('');
    if ((view !== route.view || id !== route.id) && !keepNotice) {
      setNotice(previous => previous?.kind === 'loading' ? previous : null);
    }
    setRoute(next);
    if (scroll) focusHeading();
  }

  function openVault(id) {
    if (id === route.id && route.person === null && !route.ticket) { void refresh(); return; }
    navigate(route.view, { id, scroll: false });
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

  async function handleConnect() {
    try {
      await connectWallet();
      setNotice({ kind: 'success', text: 'Wallet connected.' });
    } catch (error) { setNotice({ kind: 'error', text: error instanceof UserInputError ? error.message : toUserError(error, 'Couldn’t connect your wallet.') }); }
  }

  async function runTx({ send, success, after, fallback = 'We couldn’t send that transaction.' }) {
    if (txLock.current || connecting) return false;
    txLock.current = true;
    setBusy(true);
    setNotice({ kind: 'loading', text: 'Open your wallet to review and confirm.' });
    let hash, receipt;
    try {
      const signer = await getVaultSigner(await connectWallet());
      const response = await send(signer, vaultFor(signer));
      hash = response.hash;
      setNotice({ kind: 'loading', text: 'Transaction sent. Waiting for the network to confirm…', hash });
      try { receipt = await response.wait(1, 120_000); }
      catch (error) {
        if (error?.code !== 'TRANSACTION_REPLACED' || error.cancelled || !error.receipt) throw error;
        receipt = error.receipt;
        hash = receipt.hash;
      }
      if (!receipt || receipt.status !== 1) throw new Error('The network did not confirm a successful transaction.');
      let text;
      try { text = typeof success === 'function' ? await success(receipt) : success; }
      catch { text = 'Transaction confirmed. We couldn’t read all the receipt details. Open the receipt before trying again.'; }
      setNotice({ kind: 'success', text: text || 'Transaction confirmed.', hash });
      void after?.();
      return true;
    } catch (error) {
      const text = hash && !receipt && !error.receipt && error.code !== 'TRANSACTION_REPLACED'
        ? 'The transaction was sent, but confirmation couldn’t be read yet. Check the receipt before trying again.'
        : error instanceof UserInputError ? error.message : toUserError(error, fallback);
      setNotice({ kind: 'error', text, hash });
      return false;
    } finally { setBusy(false); txLock.current = false; }
  }

  function save(fields, currentVault) {
    const { interval, grace, passphraseHash, encryptedNote, sweep, accounts, shares, shards, listedTokens, value } = fields;
    const config = [interval, grace, passphraseHash, encryptedNote, sweep, accounts, shares, shards];
    return runTx({
      send: async (signer, contract) => {
        if (currentVault) {
          if ((await signer.getAddress()) !== currentVault.owner) throw new Error('Switch to the vault owner’s wallet to save changes.');
          return contract.updateVaultConfig(currentVault.id, ...config);
        }
        await Promise.all(listedTokens.map(address => requireToken(address, signer)));
        return contract.createVault(...config, listedTokens, { value });
      },
      success: receipt => {
        if (currentVault) {
          setReceiptTickets(tickets => ({ ...tickets, [currentVault.id]: mintedTickets(receipt) }));
          setEditId('');
          focusHeading();
          return 'Plan updated. New claim tickets were issued.';
        }
        const created = creationFromReceipt(receipt);
        setReceiptTickets(tickets => ({ ...tickets, [created.id]: created.tickets }));
        navigate('vault', { id: String(created.id), keepNotice: true });
        return `Vault #${created.id} created. Your first check-in clock has started.`;
      },
      after: currentVault ? refresh : undefined,
      fallback: currentVault ? 'Couldn’t save these changes.' : 'Couldn’t create the vault.',
    });
  }

  const heading = editing ? { title: 'Edit your vault', description: 'Update the timing, beneficiaries, or recovery instructions.' } : headings[route.view];
  const cancelEdit = () => { setEditId(''); focusHeading(); };
  const walletBusy = connecting || busy;
  const locked = walletBusy || (vault && load.kind !== 'ready');

  return <div className="app-shell">
    <a className="skip-link" href="#main-content">Skip to content</a>
    <div className="site-header">
      <div className="shell header-inner">
        <AppLink className="wordmark" aria-label="OmniKey home" route={{ view: 'vault', id: route.id }} onNavigate={navigate}><Mark/><span>OmniKey</span></AppLink>
        <nav className="site-nav" aria-label="Main">{navigation.map(([view, label]) => <AppLink key={view} route={{ view, id: route.id }} onNavigate={navigate} aria-current={route.view === view ? 'page' : undefined}>{label}</AppLink>)}</nav>
        <div className="wallet-area">{account ? <span className="wallet-connected"><span/> Wallet connected</span> : <Button icon="wallet" className="connect-button" onClick={handleConnect} disabled={walletBusy}>{connecting ? 'Connecting…' : 'Connect wallet'}</Button>}</div>
      </div>
    </div>

    <main className="shell main-content" id="main-content" tabIndex="-1">
      <PageHeader {...heading} action={editing ? <Button icon="left" variant="quiet" onClick={cancelEdit}>Back to vault</Button> : <NetworkNote/>}/>
      {notice && <InlineMessage kind={notice.kind} className="tx-message" action={notice.kind !== 'loading' && <button className="icon-button" type="button" aria-label="Dismiss message" onClick={() => setNotice(null)}><Icon name="close" size={16}/></button>}>
        {notice.text}{notice.hash && <> <a href={`${CHAINS.baseSepolia.explorer}/tx/${notice.hash}`} target="_blank" rel="noreferrer">View receipt <span aria-hidden="true">↗</span></a></>}
      </InlineMessage>}
      {route.view === 'vault' && !editing && <VaultView id={route.id} vault={vault} load={load} refresh={refresh} onOpen={openVault} onSetup={() => navigate('setup')} onBeneficiary={() => navigate('beneficiary')} onSimulate={() => navigate('simulator')} account={account} busy={locked} runTx={runTx} onEdit={() => { setEditId(route.id); focusHeading(); }}/>}
      {(route.view === 'setup' || editing) && <Setup key={editing ? `edit-${route.id}` : 'new'} vault={editing ? vault : null} onSave={fields => save(fields, editing ? vault : null)} onCancel={cancelEdit} busy={editing ? locked : walletBusy} account={account}/>}
      {route.view === 'simulator' && <Simulation vault={vault} load={load}/>}
      {route.view === 'beneficiary' && <BeneficiaryView id={route.id} person={route.person} ticket={route.ticket} tickets={receiptTickets[route.id] || []} vault={vault} load={load} refresh={refresh} onOpen={openVault} onSelect={person => navigate('beneficiary', { person, scroll: false })} account={account} runTx={runTx} busy={locked}/>}
    </main>

    <footer className="shell footer">
      <TechnicalDrawer id={route.id} vault={vault} account={account}/>
      <div className="footer-line"><span><Mark size={20}/> OmniKey</span><p>Test the timing and release flow with test funds.</p><AppLink className="footer-link" route={{ view: 'simulator', id: route.id }} onNavigate={navigate}>Explore the timeline <Icon name="upRight" size={15}/></AppLink></div>
    </footer>
  </div>;
}
