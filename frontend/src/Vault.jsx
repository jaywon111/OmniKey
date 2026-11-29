import React, { useEffect, useId, useState } from 'react';
import { parseUnits } from 'ethers';
import { deploymentFor } from './config.js';
import { listOwnerVaults, readWatcher, requireToken, submitVaultAction, toUserError } from './chain';
import { STANDARD_TIMING, UserInputError, durationText, ethText, isTerminal, parseEth, percent, validateTiming, VAULT_STATUSES, walletAddress } from './model';
import { vaultReleaseState } from './release.js';
import { Button, Disclosure, FactList, Icon, InlineMessage, PageHeader, SectionHeader, Time, VaultLookup } from './ui';
import BeneficiaryCard from './BeneficiaryCard';
import TimelinePreview from './TimelinePreview';

const exampleClock = validateTiming(STANDARD_TIMING);

export function VaultReadState({ load, refresh }) {
  if (load.kind === 'loading') return <InlineMessage kind="loading">Opening the vault…</InlineMessage>;
  if (load.kind === 'missing') return <InlineMessage kind="error">There’s no vault with that number on the test network. Check the number and try again.</InlineMessage>;
  if (load.kind === 'error') return <InlineMessage kind="error" action={<Button variant="quiet" onClick={refresh}>Try again</Button>}>{load.text} {load.vault && 'Showing the last confirmed read.'}</InlineMessage>;
  return null;
}

export function baseClockFacts(vault, release = vaultReleaseState(vault)) {
  return [
    [vault.releaseVersion === 1 ? 'Last owner activity' : 'Last check-in', <Time seconds={vault.lastActiveAt}/>],
    ['Latest Base block', <Time seconds={vault.blockTime}/>],
    ...(!isTerminal(vault) ? [['80% warning', release.warningRecorded ? 'Recorded on Base' : 'Not recorded on Base']] : []),
  ];
}

export function ReleaseControl({ vault, release, locked, runTx, refresh, primary = false }) {
  const { kind, times, canRequest } = release;
  if (kind === 'grace' || kind === 'waiting') return <p>Anyone can request release from <Time seconds={times.eligible}/> if the owner hasn’t checked in.</p>;
  if (kind !== 'pending' && kind !== 'eligible') return null;

  const pending = kind === 'pending';
  const request = () => {
    if (locked || !canRequest) return;
    return runTx({
      action: 'requestSettlement',
      send: (signer, contract) => submitVaultAction(signer, contract.requestSettlement, vault.id),
      success: 'Release request confirmed on Base. This does not confirm a payout.',
      after: refresh,
    });
  };
  return <>
    <p>{pending ? 'Base Sepolia recorded the request, but has not confirmed a payout.' : 'Anyone can queue the automated payout. Requesting release does not itself move funds.'}</p>
    {pending && !canRequest && vault.retryAt > 0 && <p>Retry available from <Time seconds={vault.retryAt}/> on Base.</p>}
    <Button variant={primary ? 'primary' : 'secondary'} trailing={primary ? 'arrow' : undefined} disabled={locked || !canRequest} onClick={request}>{pending ? 'Retry release' : 'Request release'}</Button>
  </>;
}

function VaultIntro({ id, vault, release, account, locked, load, refresh, discovery, onOpen, onSetup, onCheckIn, unsupportedLink }) {
  if (!vault) {
    const count = discovery.items.length;
    return <PageHeader className="desk-intro" title="Your check-in vault" enter
      description="Set aside test funds for people you choose. Each time you check in, your vault’s clock starts again.">
      {unsupportedLink && <InlineMessage kind="error">This link points to an unsupported vault contract. You can open a vault by number below.</InlineMessage>}
      {id && <VaultReadState load={load} refresh={refresh}/>}
      <div className="desk-actions">
        {count === 1 ? <Button variant="primary" trailing="arrow" onClick={() => onOpen(String(discovery.items[0].id))}>Open my vault</Button>
          : count ? <a className="button button--primary" href="#open-a-vault">See my vaults <Icon name="arrow" size={16}/></a>
            : <Button variant="primary" trailing="arrow" onClick={onSetup}>Create vault</Button>}
        {count ? <Button variant="quiet" onClick={onSetup}>Create vault</Button>
          : <a className="text-action" href="#open-a-vault">Find a vault <Icon name="arrow" size={16}/></a>}
      </div>
      <p className="desk-helper" role="status">{discovery.pending ? 'Looking for vaults owned by your wallet…'
        : count > 0 ? `${count} ${count === 1 ? 'vault' : 'vaults'} found in your wallet.`
          : account ? 'You can also open a vault by number.' : 'Connect your wallet to find vaults you already own.'}</p>
    </PageHeader>;
  }

  const { kind, times } = release;
  const terminal = isTerminal(vault);
  const owns = !account || account === vault.owner;
  const waiting = vault.blockTime < times.grace;
  const [state, description] = {
    distributed: ['Funds released', 'The network confirmed a payout to the listed beneficiaries.'],
    closed: ['Vault closed', 'The owner closed this vault. It can no longer accept changes.'],
    unavailable: [waiting ? 'Check-in window open' : 'Check-in overdue', waiting ? 'A check-in restarts your schedule.' : 'You can still check in to restart your schedule.'],
    pending: ['Release pending', 'The request is recorded. The owner can still check in before funds move.'],
    eligible: ['Release can be requested', 'Anyone can request release. The owner can still check in before funds move.'],
    grace: ['Grace buffer open', `${durationText(times.eligible - vault.blockTime)} until release can be requested.`],
    waiting: ['Check-in window open', 'A check-in restarts your schedule.'],
  }[kind];
  return <PageHeader className="desk-intro desk-intro--live" title={`Vault #${vault.id}`} enter>
    <div className="vault-state" data-state={kind}>
      <span><i aria-hidden="true"/>{state}</span>
      {waiting && !terminal && <p className="next-checkin">Check in by <Time seconds={times.grace} local/></p>}
      <p className="page-description">{description}</p>
    </div>
    <VaultReadState load={load} refresh={refresh}/>
    {release.warningVisible && <InlineMessage kind="warning">
      <strong>80% of the check-in window has passed</strong>
      <p>{release.warningRecorded ? 'Base recorded this warning. ' : 'The latest vault time crossed this mark; no warning is recorded on Base. '}
        Anyone who opens the vault can see this alert. No email, text, or wallet notification is sent.</p>
      <p>{vault.releaseVersion === 1
        ? 'The owner can restart the clock by checking in, saving plan changes, or adding funds.'
        : 'The owner can select “I’m still here” to restart the clock.'}</p>
    </InlineMessage>}
    {!terminal && <div className="desk-actions"><Button variant="primary" icon="wave" disabled={locked || !owns} onClick={onCheckIn}>I’m still here</Button></div>}
    {!terminal && <p className="desk-helper">{!owns ? 'Switch to the vault owner’s wallet to check in.' : account ? 'Confirm the check-in in your wallet.' : 'The vault owner’s wallet is needed to check in.'}</p>}
  </PageHeader>;
}

function DepositForm({ vault, runTx, locked, account, refresh }) {
  const fields = useId();
  const [eth, setEth] = useState('');
  const [tokenAddr, setTokenAddr] = useState('');
  const [tokenAmount, setTokenAmount] = useState('');
  const [listOnly, setListOnly] = useState(false);
  const [problem, setProblem] = useState('');

  async function readAmount(address, signer) {
    const token = await requireToken(address, signer);
    const decimals = Number(await token.decimals());
    const text = tokenAmount.trim();
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) throw new UserInputError('Enter a positive token amount.');
    let amount;
    try { amount = parseUnits(text, decimals); } catch { throw new UserInputError('That token amount has too many digits or decimal places.'); }
    if (amount <= 0n || amount >= (1n << 256n)) throw new UserInputError('Enter a valid positive token amount.');
    return { token, amount };
  }

  async function deposit(event) {
    event.preventDefault();
    if (locked) return;
    setProblem('');
    let value, address;
    try {
      value = parseEth(eth);
      address = tokenAddr.trim() ? walletAddress(tokenAddr, 'token address') : null;
      if (!address && (listOnly || tokenAmount.trim())) throw new Error('Enter the token’s address.');
      if (!value && !address) throw new Error('Enter ETH to add, or choose a token.');
    } catch (err) { setProblem(err.message); return; }
    const ok = await runTx({
      send: async (signer, contract) => {
        let amount = 0n;
        if (address && listOnly) await requireToken(address, signer);
        if (address && !listOnly) {
          const token = await readAmount(address, signer);
          amount = token.amount;
          const allowance = await token.token.allowance(await signer.getAddress(), vault.contractAddress);
          if (allowance < amount) throw new UserInputError('Approve this amount in Token options before you deposit it.');
        }
        return submitVaultAction(signer, contract.depositAssets, vault.id, address ? [address] : [], address ? [amount] : [], { value });
      },
      action: 'depositAssets',
      success: address && listOnly ? value ? 'ETH added and token listed.' : 'Token listed. No tokens were moved.' : 'Deposit confirmed.',
      after: refresh,
      fallback: 'Couldn’t add these funds to the vault.',
    });
    if (ok) { setEth(''); setTokenAddr(''); setTokenAmount(''); setListOnly(false); }
  }

  async function approve() {
    if (locked) return;
    setProblem('');
    let address;
    try { address = walletAddress(tokenAddr, 'token address'); } catch (err) { setProblem(err.message); return; }
    await runTx({
      send: async (signer) => {
        const { token, amount } = await readAmount(address, signer);
        const accepted = await token.approve.staticCall(vault.contractAddress, amount);
        if (!accepted) throw new Error('This token did not accept the approval.');
        return submitVaultAction(signer, token.approve, vault.contractAddress, amount);
      },
      success: 'Token approval recorded. No tokens were deposited.',
      fallback: 'Couldn’t approve this token. Check its address and approval rules.',
    });
  }

  return <form className="deposit-form" onSubmit={deposit} noValidate>
    <p>Deposits are set aside for this vault. Only the owner can close it and recover remaining deposits.</p>
    {account && account !== vault.owner && <InlineMessage>You’re not the owner. If you add funds here, they go into someone else’s vault.</InlineMessage>}
    <fieldset className="form-fields" disabled={locked}>
      <div className="field field--short"><label htmlFor={`${fields}-deposit-eth`}>Amount to add</label><div className="input-suffix"><input id={`${fields}-deposit-eth`} value={eth} maxLength={79} onChange={e => setEth(e.target.value)} inputMode="decimal" placeholder="0.00"/><span aria-hidden="true">ETH</span></div></div>
      <Disclosure title="Token options" hint="List, approve, or deposit a token" icon="layers" className="disclosure--compact">
        <div className="field"><label htmlFor={`${fields}-token`}>Token address</label><input id={`${fields}-token`} value={tokenAddr} onChange={e => setTokenAddr(e.target.value)} placeholder="0x…" spellCheck="false" autoCapitalize="none" maxLength={64}/></div>
        <label className="check-field"><input type="checkbox" checked={listOnly} onChange={e => setListOnly(e.target.checked)}/><span>List this token without moving it</span></label>
        {!listOnly && <>
          <div className="field field--short"><label htmlFor={`${fields}-token-amount`}>Token amount</label><input id={`${fields}-token-amount`} value={tokenAmount} onChange={e => setTokenAmount(e.target.value)} placeholder="0.00" inputMode="decimal" maxLength={100}/></div>
          <p>Allow the vault to move this amount before you deposit it. Approval alone doesn’t deposit anything. If approved wallet tokens are enabled and this token is listed, the owner’s unused approval may also be used at release.</p>
          <Button onClick={approve} icon="lock">Approve token amount</Button>
        </>}
      </Disclosure>
      {problem && <InlineMessage kind="error">{problem}</InlineMessage>}
      <Button variant="primary" type="submit" icon="plus">{listOnly ? eth.trim() ? 'Add ETH & list token' : 'List token' : 'Add to vault'}</Button>
    </fieldset>
  </form>;
}

function VaultActions({ vault, release, account, locked, runTx, refresh, onEdit }) {
  const [confirmClose, setConfirmClose] = useState(false);
  const ownerCan = !account || account === vault.owner;
  const closeVault = () => runTx({
    action: 'closeVault',
    send: async (signer, contract) => {
      if ((await signer.getAddress()) !== vault.owner) throw new UserInputError('Switch to the vault owner’s wallet to continue.');
      return submitVaultAction(signer, contract.closeVault, vault.id);
    },
    success: 'Vault closed. Remaining deposits were refunded to the owner.',
    after: refresh,
  });
  const pending = release.kind === 'pending';
  const releaseHint = pending ? (release.canRequest ? 'Retry available' : 'Waiting for payout')
    : release.canRequest ? 'Eligible on the latest Base block' : 'Available after the grace buffer';
  return <section className="vault-actions" aria-label="Manage the vault">
    <SectionHeader title="Manage your plan">Update your settings or add funds while the vault is open.</SectionHeader>
    <div className="actions-list">
      <div className="action-row"><Icon name="timer"/><div><h3>Plan settings</h3><p>Change the clock, beneficiaries, or recovery details.</p></div><Button onClick={onEdit} disabled={locked || !ownerCan} trailing="arrow">Edit plan</Button></div>
      <Disclosure title="Add funds" hint="Test ETH or a listed token" icon="plus"><DepositForm vault={vault} runTx={runTx} locked={locked} account={account} refresh={refresh}/></Disclosure>
      {release.kind !== 'unavailable' && <Disclosure title={pending ? 'Release pending' : 'Request release'} hint={releaseHint} icon="upRight">
        <ReleaseControl vault={vault} release={release} runTx={runTx} locked={locked} refresh={refresh}/>
      </Disclosure>}
      <Disclosure title="Close vault" hint="End the plan and refund deposited funds" icon="close" className="disclosure--danger">
        <p>Closing stops the plan and returns any remaining deposits to the owner’s wallet. It does not revoke token approvals. It can’t be undone.</p>
        {confirmClose ? <div className="button-row"><Button variant="danger" disabled={locked || !ownerCan} onClick={async () => { if (await closeVault()) setConfirmClose(false); }}>Confirm close</Button><Button onClick={() => setConfirmClose(false)}>Keep vault open</Button></div> : <Button variant="danger-outline" onClick={() => setConfirmClose(true)} disabled={locked || !ownerCan}>Review closure</Button>}
        {!ownerCan && <p>Only the vault owner can close it.</p>}
      </Disclosure>
    </div>
  </section>;
}

function useOwnerDiscovery(account) {
  const [result, setResult] = useState(null);
  const [revision, setRevision] = useState(0);
  const request = `${account}/${revision}`;
  useEffect(() => {
    if (!account) return;
    let current = true;
    listOwnerVaults(account).then(items => {
      if (current) setResult({ request, items });
    }).catch(() => {
      if (current) setResult({ request, error: true });
    });
    return () => { current = false; };
  }, [account, request]);
  const fresh = Boolean(account && result?.request === request);
  return { pending: Boolean(account && !fresh), items: fresh ? result.items ?? [] : [],
    error: fresh && result.error, retry: () => setRevision(value => value + 1) };
}

function OwnerVaults({ account, discovery: { pending, items, error, retry }, onOpen }) {
  return <section className="owned-section" aria-labelledby="my-wallet-vaults" aria-busy={pending}>
    <h2 id="my-wallet-vaults">Vaults in your wallet</h2>
    {!account ? <p>Connect your wallet and we’ll look for vaults you own.</p>
      : pending ? <><p>Looking for your vaults…</p><div className="skeleton-line" aria-hidden="true"/></>
        : error ? <><p role="alert">We couldn’t look up your vaults. Try again or open one by number.</p><Button variant="quiet" icon="refresh" onClick={retry}>Search again</Button></>
          : items.length ? <ul className="owned-vault-list">{items.map(item => <li key={`${item.contractAddress}/${item.id}`}>
              <button type="button" onClick={() => onOpen(String(item.id))}>
                <Icon name="vault"/><span><strong>Vault #{String(item.id)}</strong><small>{ethText(item.ethEscrowed)} ETH · {item.beneficiaries.length} {item.beneficiaries.length === 1 ? 'beneficiary' : 'beneficiaries'}</small></span><Icon name="arrow"/>
              </button>
            </li>)}</ul> : <p>No recent vaults found for this wallet. Older vaults can be opened by number.</p>}
  </section>;
}

export default function VaultView({ id, vault, load, refresh, onOpen, onSetup, onBeneficiary, account, busy, runTx, onEdit, unsupportedLink }) {
  const [exampleStart] = useState(() => Math.floor(Date.now() / 1_000));
  const discovery = useOwnerDiscovery(account);
  const stale = load.kind === 'error';
  const locked = busy || stale || load.kind === 'refreshing';
  const release = vault ? vaultReleaseState(vault) : null;
  const vaultKey = vault ? `${vault.contractAddress}/${vault.id}` : id;
  const checkIn = () => runTx({
    send: async (signer, contract) => {
      if ((await signer.getAddress()) !== vault.owner) throw new UserInputError('Switch to the vault owner’s wallet to check in.');
      return submitVaultAction(signer, contract.ping, vault.id);
    },
    action: 'ping',
    success: 'You’re checked in. The clock has restarted.',
    after: refresh,
    fallback: 'We couldn’t record that check-in.',
  });

  return <>
    <div className="desk-stage">
      <VaultIntro {...{ id, vault, release, account, locked, load, refresh, discovery, onOpen, onSetup, unsupportedLink }} onCheckIn={checkIn}/>
      {vault ? <TimelinePreview key={vaultKey} source="vault" featured start={vault.lastActiveAt} observedAt={vault.blockTime}
        interval={vault.intervalSeconds} grace={vault.graceSeconds} releaseVersion={vault.releaseVersion}
        deposit={vault.ethEscrowed} shares={vault.beneficiaries.map(person => person.shareBps)} balanced
        terminal={isTerminal(vault)} stale={stale}/>
        : <TimelinePreview source="example" featured start={exampleStart} {...exampleClock}/>}
    </div>
    {!vault ? <div className="vault-entry" id="open-a-vault" tabIndex="-1">
      <OwnerVaults account={account} discovery={discovery} onOpen={onOpen}/>
      <VaultLookup key={id} currentId={id} onOpen={onOpen}>
        <Button variant="quiet" className="text-link" trailing="arrow" onClick={onBeneficiary}>Claim a shared vault</Button>
      </VaultLookup>
    </div> : <>
      <section className="vault-record" aria-labelledby="vault-record-title">
        <h2 id="vault-record-title">Vault details</h2>
        <FactList items={[
          ['Funds set aside', `${ethText(vault.ethEscrowed)} ETH`],
          ['Check-in every', durationText(vault.intervalSeconds, 4)],
          ['Grace buffer', vault.graceSeconds ? durationText(vault.graceSeconds, 4) : 'None'],
          [vault.releaseVersion === 1 ? 'Last owner activity' : 'Last check-in', <Time seconds={vault.lastActiveAt} local/>],
        ]}/>
      </section>
      <div className="live-work-grid">
        <div>
          {!isTerminal(vault) ? <VaultActions key={vaultKey} vault={vault} release={release} account={account} locked={locked} runTx={runTx} refresh={refresh} onEdit={onEdit}/> : <section className="vault-actions"><SectionHeader title="Plan complete">{vault.status === 3 ? 'This vault distributed its funds.' : 'This vault was closed. Claim tickets may still be listed.'}</SectionHeader></section>}
          <Disclosure title="Switch vault" hint="Pick one from your wallet or open it by number" icon="vault" className="live-switch">
            <OwnerVaults account={account} discovery={discovery} onOpen={onOpen}/>
            <div className="live-lookup"><VaultLookup key={id} onOpen={onOpen} heading="Open another vault" compact/></div>
          </Disclosure>
          <div className="button-row vault-links">
            <Button variant="quiet" icon="refresh" onClick={refresh} disabled={load.kind === 'refreshing'}>{load.kind === 'refreshing' ? 'Refreshing…' : 'Refresh vault'}</Button>
            <Button variant="quiet" trailing="arrow" onClick={onBeneficiary}>Open Claim</Button>
          </div>
        </div>
        <BeneficiaryCard key={vaultKey} vault={vault}/>
      </div>
    </>}
  </>;
}

const techAddress = (address, chain) => <a href={`${chain.explorer}/address/${address}`} target="_blank" rel="noreferrer" className="break-anywhere">{address}</a>;
const yesNo = (flag) => flag ? 'Yes' : 'No';

function WatcherFacts({ data, base, lasna, releaseVersion }) {
  const { monitored } = data;
  const syncedAt = Number(monitored.lastActiveAt);
  const displaySyncedAt = syncedAt > 0 && Number.isFinite(new Date(syncedAt * 1000).getTime());
  return <FactList items={[
    ['Route', `${data.originChainId} → ${lasna.chainId} → ${data.destinationChainId}`],
    ['Observed vault contract', techAddress(data.vaultContract, base)],
    ['Callback recipient', techAddress(data.callbackRecipient, base)],
    ['Gas balance', `${ethText(data.balance)} lREACT`],
    ['Lasna getter', monitored.active ? 'Tracked' : 'Inactive in this getter'],
    ['Settled flag', yesNo(monitored.settled)],
    ...(releaseVersion === 1 ? [
      ['Timer version', String(monitored.timerVersion)],
      ['Synced last check-in', displaySyncedAt ? <Time seconds={syncedAt}/> : '—'],
      ['Synced interval / buffer', `${monitored.intervalSeconds}s / ${monitored.graceSeconds}s`],
      ['Warning dispatched', yesNo(monitored.warningDispatched)],
      ['Closed flag', yesNo(monitored.closed)],
    ] : [['Warning flag', yesNo(monitored.warning80Emitted)]]),
  ]}/>;
}

export function TechnicalDrawer({ id, vault, account, contractAddress }) {
  const [open, setOpen] = useState(false);
  const [watch, setWatch] = useState({ kind: 'idle' });
  const [revision, setRevision] = useState(0);
  const { baseSepolia: base, reactiveLasna: lasna, releaseVersion } = deploymentFor(contractAddress || vault?.contractAddress);
  const vaultAddress = base.vaultAddress;
  useEffect(() => {
    if (!open || !id) return;
    let live = true;
    setWatch({ kind: 'loading', id, vaultAddress });
    readWatcher(BigInt(id), vaultAddress).then(data => {
      if (live) setWatch({ kind: 'ready', id, vaultAddress, data });
    }).catch(err => {
      if (live) setWatch({ kind: 'error', id, vaultAddress, text: toUserError(err, 'The watcher’s network is not responding.') });
    });
    return () => { live = false; };
  }, [open, id, vaultAddress, revision]);
  const watcher = watch.id === id && watch.vaultAddress === vaultAddress ? watch : { kind: 'idle' };
  const plan = vault?.contractAddress?.toLowerCase() === vaultAddress.toLowerCase() ? vault : null;
  return <Disclosure className="technical-drawer" icon="terminal" title="Technical details" onToggle={e => setOpen(e.currentTarget.open)}>
    <div className="technical-grid">
      <section><h3>{base.name} · {base.chainId}</h3><FactList items={[
        ['Vault contract', techAddress(vaultAddress, base)],
        ['Callback proxy', techAddress(base.callbackProxy, base)],
        ['Release protocol', releaseVersion === 1 ? 'v1 · Automated release' : 'Legacy · Automated release unavailable'],
        ...(account ? [['Connected wallet', techAddress(account, base)]] : []),
        ...(plan ? [
          ['Vault owner', techAddress(plan.owner, base)],
          ['Base status', `${plan.status} · ${VAULT_STATUSES[plan.status] || 'Unknown status'}`],
          ...baseClockFacts(plan),
          ['Interval / buffer', `${plan.intervalSeconds}s / ${plan.graceSeconds}s`],
          ['Approved sweep', plan.sweepAllApproved ? 'Enabled for eligible listed tokens' : 'Off'],
          ['Settlement requested', yesNo(plan.settlementRequested)],
          ...(plan.retryAt > 0 && !isTerminal(plan) ? [['Retry from', <Time seconds={plan.retryAt}/>]] : []),
          ...plan.beneficiaries.map((b, i) => [`Person ${i + 1} · ${percent(b.shareBps)}`, techAddress(b.account, base)]),
        ] : []),
      ]}/></section>
      <section><h3>{lasna.name} · {lasna.chainId}</h3><FactList items={[[ 'Watcher contract', techAddress(lasna.reactiveAddress, lasna) ]]}/>
        {id && watcher.kind === 'loading' && <InlineMessage kind="loading">Reading watcher telemetry…</InlineMessage>}
        {id && watcher.kind === 'error' && <InlineMessage kind="error">{watcher.text}</InlineMessage>}
        {id && watcher.kind === 'ready' && <WatcherFacts data={watcher.data} base={base} lasna={lasna} releaseVersion={releaseVersion}/>}
        {id && <Button variant="quiet" icon="refresh" onClick={() => setRevision(i => i + 1)} disabled={watcher.kind === 'loading'}>Refresh watcher</Button>}
      </section>
    </div>
    {watcher.kind === 'ready' && <p>Watcher telemetry is diagnostic. Base is the source for the recorded warning and final payout.</p>}
  </Disclosure>;
}
