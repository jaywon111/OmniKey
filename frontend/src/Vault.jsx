import React, { useEffect, useId, useState } from 'react';
import { parseUnits } from 'ethers';
import { CHAINS } from './config';
import { readWatcher, requireToken, toUserError } from './chain';
import { UserInputError, durationText, ethText, horizon, isTerminal, parseEth, percent, VAULT_STATUSES, walletAddress } from './model';
import { Button, Disclosure, FactList, Icon, InlineMessage, SectionHeader, SignalPlot, Time, VaultLookup } from './ui';
import BeneficiaryCard from './BeneficiaryCard';

export function VaultReadState({ load, refresh }) {
  if (load.kind === 'loading') return <InlineMessage kind="loading">Opening the vault…</InlineMessage>;
  if (load.kind === 'missing') return <InlineMessage kind="error">There’s no vault with that number on the test network. Check the number and try again.</InlineMessage>;
  if (load.kind === 'error') return <InlineMessage kind="error" action={<Button variant="quiet" onClick={refresh}>Try again</Button>}>{load.text} {load.vault && 'Showing the last confirmed read.'}</InlineMessage>;
  return null;
}

export function TimeGuide({ onSimulate }) {
  return <section className="time-guide" aria-labelledby="guide-heading">
    <div className="section-heading"><div><h2 id="guide-heading">If you miss a check-in</h2><p>As long as your vault is open and funds haven’t been released, you can check in to restart the clock.</p></div><Button className="text-link" variant="quiet" trailing="arrow" onClick={onSimulate}>Try the simulator</Button></div>
    <ol className="guide-steps">
      <li><span className="step-marker">AT 80%</span><h3>Warning point</h3><p>The timer reaches its warning threshold. This watcher checks for a warning when someone requests release, not on a reminder schedule.</p></li>
      <li><span className="step-marker">WHEN A CHECK-IN IS DUE</span><h3>Grace buffer</h3><p>If you’ve set a buffer, it gives you extra time to check in before anyone can request release.</p></li>
      <li><span className="step-marker">AFTER THE BUFFER</span><h3>Request & release</h3><p>Anyone can request release on Base Sepolia. For vaults it tracks, the Reactive Lasna watcher can respond. Funds move only if its authorized callback completes.</p></li>
    </ol>
  </section>;
}

function VaultHero({ vault, account, locked, onSetup, onCheckIn }) {
  if (!vault) return <section className="vault-hero">
    <SignalPlot/>
    <div className="vault-hero-content">
      <h2>You check in.<br/>Your plan waits.</h2>
      <p>Give yourself time to check in before anyone can request release to your beneficiaries.</p>
      <Button variant="primary" trailing="arrow" onClick={onSetup}>Set up a vault</Button>
    </div>
    <span className="hero-caption" aria-hidden="true"><i/> Check-in signal</span>
  </section>;

  const terminal = isTerminal(vault);
  const times = horizon(vault.lastActiveAt, vault.intervalSeconds, vault.graceSeconds);
  const eligible = vault.blockTime >= times.eligible;
  const grace = vault.blockTime >= times.grace;
  const owns = !account || account === vault.owner;
  const status = VAULT_STATUSES[vault.status] || 'Unknown status';
  const heading = terminal ? status : eligible ? vault.settlementRequested ? 'Release requested' : 'Release can be requested' : grace ? 'Grace buffer is open' : durationText(times.grace - vault.blockTime);
  return <section className="vault-hero vault-hero--live">
    <SignalPlot/>
    <div className="vault-hero-content">
      <div className="hero-label"><span className={`signal-dot ${terminal ? 'signal-dot--muted' : ''}`}/><span className="break-anywhere">Vault #{String(vault.id)}</span>{!terminal && <><span className="hero-label-divide"/><span>Recorded: {status}</span></>}</div>
      <h2>{heading}</h2>
      <p>{terminal ? vault.status === 3 ? 'Base Sepolia recorded a completed distribution.' : 'This vault is closed and can’t accept changes.' : vault.settlementRequested ? 'Base Sepolia recorded the request. The funds stay put until an authorized callback completes.' : eligible ? 'Anyone can request release. The owner can still check in until funds move.' : grace ? `About ${durationText(times.eligible - vault.blockTime)} until release can be requested.` : 'Until your next check-in is due, as of the last network read.'}</p>
      {!terminal && <Button variant="primary" icon="wave" disabled={locked || !owns} onClick={onCheckIn}>I’m still here</Button>}
      {!terminal && !owns && <small className="hero-hint">Only the vault owner can check in.</small>}
    </div>
  </section>;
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
          const allowance = await token.token.allowance(await signer.getAddress(), CHAINS.baseSepolia.vaultAddress);
          if (allowance < amount) throw new UserInputError('Approve this amount in Token options before you deposit it.');
        }
        return contract.depositAssets(vault.id, address ? [address] : [], address ? [amount] : [], { value });
      },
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
        const accepted = await token.approve.staticCall(CHAINS.baseSepolia.vaultAddress, amount);
        if (!accepted) throw new Error('This token did not accept the approval.');
        return token.approve(CHAINS.baseSepolia.vaultAddress, amount);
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

function VaultActions({ vault, account, busy, stale, runTx, refresh, onEdit }) {
  const [confirmClose, setConfirmClose] = useState(false);
  const ownerCan = !account || account === vault.owner;
  const eligibleAt = horizon(vault.lastActiveAt, vault.intervalSeconds, vault.graceSeconds).eligible;
  const eligible = vault.blockTime >= eligibleAt;
  const locked = busy || stale;
  const action = (fn, success, ownerOnly = false) => runTx({
    send: async (signer, contract) => {
      if (ownerOnly && (await signer.getAddress()) !== vault.owner) throw new Error('Switch to the vault owner’s wallet to continue.');
      return contract[fn](vault.id);
    },
    success,
    after: refresh,
  });
  return <section className="vault-actions" aria-label="Manage the vault">
    <SectionHeader title="Manage your plan">Update your settings or add funds while the vault is open.</SectionHeader>
    <div className="actions-list">
      <div className="action-row"><Icon name="timer"/><div><h3>Plan settings</h3><p>Change the clock, beneficiaries, or recovery details.</p></div><Button onClick={onEdit} disabled={locked || !ownerCan} trailing="arrow">Edit plan</Button></div>
      <Disclosure title="Add funds" hint="Test ETH or a listed token" icon="plus"><DepositForm vault={vault} runTx={runTx} locked={locked} account={account} refresh={refresh}/></Disclosure>
      <Disclosure title="Request release" hint={vault.settlementRequested ? 'Request recorded' : eligible ? 'Eligible on the latest block' : 'Available after the grace buffer'} icon="upRight">
        <p>{eligible ? 'A settlement request tells the watcher that the check-in and grace buffer have passed. Funds move only if the authorized callback completes.' : <>Anyone can request release from <Time seconds={eligibleAt}/> if the owner hasn’t checked in.</>}</p>
        {vault.settlementRequested && <p>A request is already recorded. A new request does not guarantee a callback retry.</p>}
        <Button disabled={!eligible || locked} onClick={() => action('requestSettlement', 'Release requested. This does not confirm a distribution.')}>{vault.settlementRequested ? 'Request again' : 'Request release'}</Button>
      </Disclosure>
      <Disclosure title="Close vault" hint="End the plan and refund deposited funds" icon="close" className="disclosure--danger">
        <p>Closing stops the plan and returns any remaining deposits to the owner’s wallet. It does not revoke token approvals. It can’t be undone.</p>
        {confirmClose ? <div className="button-row"><Button variant="danger" disabled={locked || !ownerCan} onClick={async () => { if (await action('closeVault', 'Vault closed. Remaining deposits were refunded to the owner.', true)) setConfirmClose(false); }}>Confirm close</Button><Button onClick={() => setConfirmClose(false)}>Keep vault open</Button></div> : <Button variant="danger-outline" onClick={() => setConfirmClose(true)} disabled={locked || !ownerCan}>Review closure</Button>}
        {!ownerCan && <p>Only the vault owner can close it.</p>}
      </Disclosure>
    </div>
  </section>;
}

export default function VaultView({ id, vault, load, refresh, onOpen, onSetup, onBeneficiary, onSimulate, account, busy, runTx, onEdit }) {
  const stale = load.kind === 'error';
  const checkIn = () => runTx({
    send: async (signer, contract) => {
      if ((await signer.getAddress()) !== vault.owner) throw new Error('Switch to the vault owner’s wallet to check in.');
      return contract.ping(vault.id);
    },
    success: 'You’re checked in. The clock has restarted.',
    after: refresh,
    fallback: 'We couldn’t record that check-in.',
  });

  return <>
    {id && <VaultReadState load={load} refresh={refresh}/>}
    <div className="overview-grid">
      <VaultHero vault={vault} account={account} locked={busy || stale} onCheckIn={checkIn} onSetup={onSetup}/>
      <div className="vault-utility">
        {vault ? <section className="vault-funds"><div className="minor-label"><Icon name="wallet" size={17}/> SET ASIDE</div><h2>{ethText(vault.ethEscrowed)} <span>ETH</span></h2><FactList items={[
          ['Beneficiaries', vault.beneficiaries.length],
          ['Check-in every', durationText(vault.intervalSeconds, 4)],
          ['Grace buffer', durationText(vault.graceSeconds, 4)],
          ['Last check-in', <Time seconds={vault.lastActiveAt}/>],
        ]}/><Button variant="quiet" className="text-link" trailing="arrow" onClick={onBeneficiary}>Beneficiary details</Button></section> : <VaultLookup key={id} currentId={id} onOpen={onOpen}>
          <span>Received a vault from someone?</span><Button variant="quiet" className="text-link" trailing="arrow" onClick={onBeneficiary}>Go to beneficiary view</Button>
        </VaultLookup>}
      </div>
    </div>
    {vault && <div className="live-work-grid">
      <div>
        {!isTerminal(vault) ? <VaultActions key={id} vault={vault} account={account} busy={busy} stale={stale} runTx={runTx} refresh={refresh} onEdit={onEdit}/> : <section className="vault-actions"><SectionHeader title="Plan complete">{vault.status === 3 ? 'This vault distributed its funds.' : 'This vault was closed. Claim tickets may still be listed.'}</SectionHeader></section>}
        <div className="live-lookup"><VaultLookup key={id} currentId={id} onOpen={onOpen} heading="Open another vault" compact/><Button variant="quiet" icon="refresh" onClick={refresh} disabled={load.kind === 'refreshing'}>{load.kind === 'refreshing' ? 'Refreshing…' : 'Refresh vault'}</Button></div>
      </div>
      <BeneficiaryCard key={id} vault={vault}/>
    </div>}
    <TimeGuide onSimulate={onSimulate}/>
  </>;
}

export function TechnicalDrawer({ id, vault, account }) {
  const [open, setOpen] = useState(false);
  const [watch, setWatch] = useState({ kind: 'idle' });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!open || !id) return;
    let live = true;
    setWatch({ kind: 'loading', id });
    readWatcher(BigInt(id)).then(data => {
      if (live) setWatch({ kind: 'ready', id, data });
    }).catch(err => {
      if (live) setWatch({ kind: 'error', id, text: toUserError(err, 'The watcher’s network is not responding.') });
    });
    return () => { live = false; };
  }, [open, id, revision]);
  const base = CHAINS.baseSepolia;
  const lasna = CHAINS.reactiveLasna;
  const watcher = watch.id === id ? watch : { kind: 'idle' };
  const techAddress = (address, chain) => <a href={`${chain.explorer}/address/${address}`} target="_blank" rel="noreferrer" className="break-anywhere">{address}</a>;
  return <Disclosure className="technical-drawer" icon="terminal" title="Technical details" onToggle={e => setOpen(e.currentTarget.open)}>
    <div className="technical-grid">
      <section><h3>Base Sepolia · {base.chainId}</h3><FactList items={[
        ['Vault contract', techAddress(base.vaultAddress, base)],
        ...(account ? [['Connected wallet', techAddress(account, base)]] : []),
        ...(vault ? [
          ['Vault owner', techAddress(vault.owner, base)],
          ['Status', `${vault.status} · ${VAULT_STATUSES[vault.status]}`],
          ['Last check-in', <Time seconds={vault.lastActiveAt}/>],
          ['Latest read', <Time seconds={vault.blockTime}/>],
          ['Interval / buffer', `${vault.intervalSeconds}s / ${vault.graceSeconds}s`],
          ['Approved sweep', vault.sweepAllApproved ? 'Enabled for eligible listed tokens' : 'Off'],
          ['Settlement requested', vault.settlementRequested ? 'Yes' : 'No'],
          ...vault.beneficiaries.map((b, i) => [`Person ${i + 1} · ${percent(b.shareBps)}`, techAddress(b.account, base)]),
        ] : []),
      ]}/></section>
      <section><h3>Reactive Lasna · {lasna.chainId}</h3><FactList items={[[ 'Watcher contract', techAddress(lasna.reactiveAddress, lasna) ]]}/>
        {id && watcher.kind === 'loading' && <InlineMessage kind="loading">Reading watcher telemetry…</InlineMessage>}
        {id && watcher.kind === 'error' && <InlineMessage kind="error">{watcher.text}</InlineMessage>}
        {id && watcher.kind === 'ready' && <FactList items={[
          ['Route', `${watcher.data.originChainId} → ${watcher.data.destinationChainId}`],
          ['Gas balance', `${ethText(watcher.data.balance)} lREACT`],
          ['Lasna getter', watcher.data.monitored.active ? 'Tracked' : 'Not tracked in this getter'],
          ['Warning flag / settled flag', `${watcher.data.monitored.warning80Emitted} / ${watcher.data.monitored.settled}`],
        ]}/>}
        {id && <Button variant="quiet" icon="refresh" onClick={() => setRevision(i => i + 1)}>Refresh watcher</Button>}
      </section>
    </div>
    <p><strong>Callbacks.</strong> On <code>SettlementRequested</code>, the watcher checks a tracked vault’s timing. An authorized <code>onFlagWarning80</code> can emit <code>TimerWarning80</code> if the Base vault is still active and has crossed 80%. An authorized <code>onExecuteDistribution</code> rechecks the current Base deadline before it can emit <code>VaultDistributed</code>. A warning is not required for distribution.</p>
    <p><strong>Deployment diagnostics.</strong> The watcher doesn’t subscribe to <code>VaultUpdated</code>. Its <code>VaultCreated</code> decoder expects the owner in the event data, but Base puts the owner in an indexed topic. That mismatch can prevent tracking. Treat watcher readings or a recorded request as diagnostics, not proof of a release.</p>
  </Disclosure>;
}
