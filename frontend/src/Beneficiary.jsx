import React, { useEffect, useId, useRef, useState } from 'react';
import { readTicket, toUserError, verifyVaultPassphrase } from './chain';
import { parseId, percent } from './model';
import { normalizePassphrase } from './passphrase';
import { decryptPassphraseNote, decryptShardNote, noteMode } from './recovery';
import { vaultReleaseState } from './release.js';
import { Button, FactList, Icon, InlineMessage, PageHeader, PassphraseField, SectionHeader, Time, VaultLookup } from './ui';
import BeneficiaryCard from './BeneficiaryCard';
import { ReleaseControl, VaultReadState } from './Vault';
import ReleaseRoute from './ReleaseRoute';

function TicketStatus({ vault, person, initialTicket, onVerified, revision }) {
  const label = useId();
  const [value, setValue] = useState(initialTicket || '');
  const [state, setState] = useState({ kind: 'idle' });
  const attempt = useRef(0);
  const lastRevision = useRef(revision);
  const vaultId = vault.id;
  const vaultAddress = vault.contractAddress;
  const beneficiaryAddress = person.account;
  const check = React.useCallback(async (input) => {
    const request = ++attempt.current;
    onVerified('');
    let ticketId;
    try { ticketId = parseId(input, 'claim ticket number'); }
    catch (err) { setState({ kind: 'error', text: err.message }); return; }
    setState({ kind: 'loading', text: 'Checking the ticket on the test network…' });
    try {
      const ticket = await readTicket(ticketId, vaultId, vaultAddress);
      if (request !== attempt.current) return;
      if (ticket.status === 'issued' && ticket.owner === beneficiaryAddress) {
        setState({ kind: 'success', text: `Ticket #${ticketId} is issued to this beneficiary’s wallet.` });
        onVerified(String(ticketId));
      } else if (ticket.status === 'issued') {
        setState({ kind: 'error', text: 'That ticket belongs to a different beneficiary wallet.' });
      } else {
        setState({ kind: 'error', text: {
          burned: 'That ticket was removed. Editing the plan replaces old tickets with new ones.',
          missing: 'No claim ticket was found with that number.',
          'wrong-vault': 'That ticket is from a different vault.',
        }[ticket.status] || 'This ticket could not be verified.' });
      }
    } catch (err) {
      if (request === attempt.current) setState({ kind: 'error', text: toUserError(err, 'Couldn’t read the ticket. Try again.') });
    }
  }, [vaultId, vaultAddress, beneficiaryAddress, onVerified]);

  useEffect(() => {
    setValue(initialTicket);
    if (initialTicket) void check(initialTicket);
    else { onVerified(''); setState({ kind: 'idle' }); }
    return () => { attempt.current += 1; };
  }, [initialTicket, check, onVerified]);

  useEffect(() => {
    if (lastRevision.current === revision) return;
    lastRevision.current = revision;
    if (value) void check(value);
  }, [revision, value, check]);

  return <section className="claim-section">
    <SectionHeader title="2. Check your claim ticket">A ticket records which wallet is listed. It can’t be transferred or used to withdraw funds.</SectionHeader>
    <form onSubmit={e => { e.preventDefault(); void check(value); }} noValidate>
      <label htmlFor={label} className="field-label">Ticket number</label>
      <div className="lookup-input"><input id={label} inputMode="numeric" maxLength={78} placeholder="If you received one" value={value} onChange={e => { attempt.current += 1; setValue(e.target.value); onVerified(''); setState({ kind: 'idle' }); }}/><Button type="submit" disabled={state.kind === 'loading'}>Check ticket</Button></div>
    </form>
    {state.kind !== 'idle' && <InlineMessage kind={state.kind}>{state.text}</InlineMessage>}
    <p className="microcopy">The ticket number is separate from the vault number. Ask the owner for the number from their setup or edit receipt. Editing the plan replaces old tickets.</p>
  </section>;
}

function Recovery({ vault }) {
  const id = useId();
  const mode = noteMode(vault.encryptedNote);
  const [phrase, setPhrase] = useState('');
  const [shares, setShares] = useState('');
  const [verification, setVerification] = useState({ kind: 'idle' });
  const [local, setLocal] = useState({ kind: 'idle' });
  const [privateNote, setPrivateNote] = useState(null);
  const opening = local.kind === 'loading';
  const phraseBusy = verification.kind === 'loading' || (mode === 'passphrase' && opening);

  async function openNote(decrypt) {
    if (opening) return;
    setPrivateNote(null);
    setLocal({ kind: 'loading', text: 'Opening the note on this device…' });
    try {
      setPrivateNote(await decrypt());
      if (mode === 'passphrase') setPhrase('');
      if (mode === 'shards') setShares('');
      setLocal({ kind: 'success', text: 'Note opened on this device.' });
    } catch (err) { setLocal({ kind: 'error', text: err.message || 'The note could not be opened.' }); }
  }

  async function confirmPhrase(event) {
    event.preventDefault();
    if (phraseBusy) return;
    const words = normalizePassphrase(phrase);
    if (!words) { setVerification({ kind: 'error', text: 'Enter the passphrase you received.' }); return; }
    // Open the note independently: some existing vaults have a note but no saved vault passphrase.
    if (mode === 'passphrase') void openNote(() => decryptPassphraseNote(vault.encryptedNote, words));
    setVerification({ kind: 'loading', text: 'Checking this vault on Base Sepolia…' });
    try {
      const result = await verifyVaultPassphrase(vault.id, words, vault.contractAddress);
      if (result === 'match' && mode !== 'passphrase') setPhrase('');
      setVerification({
        match: { kind: 'success', text: `This phrase matches Vault #${vault.id}.` },
        mismatch: { kind: 'error', text: 'This phrase doesn’t match the vault passphrase. Check the words and vault number.' },
        'not-set': { kind: 'info', text: 'This vault doesn’t have a passphrase saved for verification.' },
      }[result]);
    } catch {
      setVerification({ kind: 'error', text: 'Couldn’t verify the vault passphrase on Base Sepolia. Try again shortly.' });
    }
  }

  async function importFiles(event) {
    const files = Array.from(event.currentTarget.files || []);
    event.currentTarget.value = '';
    if (!files.length) return;
    try {
      if (files.length > 20 || files.some(file => file.size > 1_024)) throw new Error('Choose up to 20 small recovery share files.');
      const lines = await Promise.all(files.map(file => file.text()));
      setShares(previous => [previous.trim(), ...lines.map(line => line.trim())].filter(Boolean).join('\n').slice(0, 8_000));
      setPrivateNote(null);
      setLocal({ kind: 'idle' });
    } catch (err) { setLocal({ kind: 'error', text: err.message || 'Couldn’t open those files.' }); }
  }

  return <>
    <section className="claim-section">
      <SectionHeader title="3. Confirm with a passphrase">Use the phrase the owner shared to confirm this vault. It doesn’t release funds.</SectionHeader>
      <form onSubmit={confirmPhrase}>
        <PassphraseField label="Passphrase" value={phrase} onChange={e => {
          setPhrase(e.target.value);
          setVerification({ kind: 'idle' });
          if (mode === 'passphrase') { setPrivateNote(null); setLocal({ kind: 'idle' }); }
        }} placeholder="Enter the phrase you received" disabled={phraseBusy}
          note="At least 3 words recommended; all in small letters."/>
        <div className="note-open"><Button type="submit" icon="lock" disabled={phraseBusy}>
          {mode === 'passphrase' ? 'Confirm vault & open note' : 'Confirm vault'}
        </Button></div>
      </form>
      {verification.kind !== 'idle' && <InlineMessage kind={verification.kind}>{verification.text}</InlineMessage>}
    </section>
    <section className="claim-section">
      <SectionHeader title="4. Open the private note">{mode === 'passphrase' ? 'The passphrase above also opens this note.' : mode === 'none' ? 'No private note was left for this vault.' : mode === 'shards' ? 'Use the private shares the owner sent for this note. Never enter your wallet keys or recovery words.' : undefined}</SectionHeader>
      {mode === 'unknown' && <InlineMessage>OmniKey can’t open this note’s format. Ask the vault owner for instructions.</InlineMessage>}
      {mode === 'shards' && <form onSubmit={event => {
        event.preventDefault();
        const keys = shares.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        void openNote(() => decryptShardNote(vault.encryptedNote, keys));
      }}>
        <fieldset className="form-fields" disabled={opening}>
          <div className="field"><label htmlFor={`${id}-shares`}>Private keys</label><textarea id={`${id}-shares`} rows={3} maxLength={8_000} value={shares} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="Paste one key per line" onChange={event => { setShares(event.target.value); setPrivateNote(null); setLocal({ kind: 'idle' }); }}/></div>
          <div className="field"><label htmlFor={`${id}-key-files`}>Or add the saved key files</label><input id={`${id}-key-files`} type="file" accept="text/plain,.txt" multiple onChange={importFiles}/></div>
          <div className="note-open"><Button type="submit" icon="lock" disabled={!shares.trim() || opening}>{opening ? 'Opening note…' : 'Open private note'}</Button></div>
        </fieldset>
      </form>}
      {local.kind !== 'idle' && <InlineMessage kind={local.kind}>{local.text}</InlineMessage>}
      {privateNote !== null && <div className="opened-note"><div className="minor-label"><Icon name="lock" size={16}/> Open on this device</div><pre>{privateNote}</pre><Button variant="quiet" onClick={() => { setPrivateNote(null); setPhrase(''); setShares(''); setLocal({ kind: 'idle' }); }}>Hide & clear</Button></div>}
    </section>
  </>;
}

function ClaimProgress({ vault, release, runTx, locked, refresh, refreshing }) {
  const [title, description] = {
    distributed: ['Funds released', 'Base recorded a distribution to the listed wallets. There’s no separate claim to submit.'],
    closed: ['Vault closed', 'The owner closed the vault. No release can be requested.'],
    unavailable: ['Automated release unavailable', 'The owner can close this vault to withdraw remaining deposits.'],
    triggered: ['Settlement started', 'The vault has started release. Wait for Base to confirm the payout.'],
    pending: ['Release pending'],
    eligible: ['Release can be requested'],
    grace: ['Grace buffer is open'],
    waiting: [release.warningVisible ? '80% check-in warning' : 'Check-in window open'],
  }[release.kind];
  return <section className="claim-progress" aria-label="Release status">
    <div className="claim-status-line"><Icon name="wave" size={19}/><h2>{title}</h2></div>
    {description ? <p>{description}</p> : <ReleaseControl vault={vault} release={release} runTx={runTx} locked={locked} refresh={refresh} primary/>}
    <FactList items={[[ vault.releaseVersion === 1 ? 'Last owner activity' : 'Last check-in', <Time seconds={vault.lastActiveAt} local/> ]]}/>
    <Button variant="quiet" className="text-link" icon="refresh" onClick={refresh} disabled={refreshing}>{refreshing ? 'Refreshing…' : 'Refresh status'}</Button>
  </section>;
}

function BeneficiaryDetails({ vault, index, ticket, tickets, onSelect, account, runTx, busy, stale, refresh, refreshing, watcher }) {
  const [verified, setVerified] = useState('');
  const [ticketRevision, setTicketRevision] = useState(0);
  const refreshClaim = () => {
    setVerified('');
    setTicketRevision(value => value + 1);
    return refresh();
  };
  const release = vaultReleaseState(vault);
  const person = vault.beneficiaries[index];
  const fromReceipt = tickets.length === vault.beneficiaries.length && tickets[index]?.account === person.account ? String(tickets[index].id) : '';
  const suggestedTicket = ticket || fromReceipt;
  return <div className="claim-grid">
    <div className="claim-body">
      <ClaimProgress vault={vault} release={release} runTx={runTx} locked={busy || stale || refreshing} refresh={refreshClaim} refreshing={refreshing}/>
      <div className="field claim-person-select"><label htmlFor="beneficiary-slot">1. Choose a beneficiary</label>
        <select id="beneficiary-slot" value={index} onChange={e => onSelect(Number(e.target.value))}>{vault.beneficiaries.map((row, i) => <option key={i} value={i}>Person {i + 1} · {percent(row.shareBps)} share</option>)}</select>
        {account && account !== person.account && <small>This share is listed for a different wallet than the one you connected.</small>}
      </div>
      <TicketStatus vault={vault} person={person} initialTicket={suggestedTicket} onVerified={setVerified} revision={ticketRevision}/>
      <Recovery key={vault.encryptedNote} vault={vault}/>
      <ReleaseRoute vault={vault} watcher={watcher} stale={stale}/>
    </div>
    <BeneficiaryCard vault={vault} index={index} ticket={verified}/>
  </div>;
}

const claimSteps = [
  ['Open the vault', 'Use the shared link, or enter the vault number.'],
  ['Check your ticket', 'If you received a ticket number, check which wallet it belongs to.'],
  ['Confirm the vault and open a note', 'Use the passphrase or private instructions the owner gave you.'],
];

export default function BeneficiaryView({ id, person, ticket, tickets, vault, load, refresh, onOpen, onSelect, account, runTx, busy, watcher, unsupportedLink }) {
  const people = Array.isArray(vault?.beneficiaries) ? vault.beneficiaries : [];
  const preferred = people.findIndex(row => row?.account === account);
  const validPerson = people[person ?? -1] ? person : null;
  const index = validPerson ?? Math.max(preferred, 0);
  return <>
    <PageHeader title={vault ? `Claim for Vault #${id}` : 'Beneficiary claim'} description={vault
      ? 'Check your listed share, verify a ticket, or open a private note.'
      : 'Open the vault someone shared with you. You don’t need to connect a wallet to view its details.'} enter/>
    {unsupportedLink && <InlineMessage kind="error">This link points to an unsupported vault contract. You can open a vault by number below.</InlineMessage>}
    {id && <VaultReadState load={load} refresh={refresh}/>}
    {!vault ? <div className="claim-entry">
      <VaultLookup key={id} currentId={id} onOpen={onOpen} description="You’ll find the vault number on your beneficiary card."/>
      <section className="claim-guide" aria-labelledby="claim-guide-title">
        <h2 id="claim-guide-title">What you can do in Claim</h2>
        <ol>{claimSteps.map(([title, description], index) => <li key={title}>
          <span aria-hidden="true">{index + 1}.</span><div><strong>{title}</strong><p>{description}</p></div>
        </li>)}</ol>
      </section>
    </div> : <>
      {person != null && validPerson === null && <InlineMessage>The beneficiary in this link is no longer listed at that position. Confirm the current details with the vault owner.</InlineMessage>}
      {people[index]?.account ? <BeneficiaryDetails key={`${vault.contractAddress}/${id}/${index}/${people[index].account}`} vault={vault} watcher={watcher} index={index} ticket={validPerson === null && person != null ? '' : ticket} tickets={tickets} onSelect={onSelect} account={account} runTx={runTx} busy={busy} stale={load.kind === 'error' || load.kind === 'stale'} refresh={refresh} refreshing={load.kind === 'refreshing'}/>
        : <InlineMessage kind="error">We couldn’t read the beneficiaries for this vault. <Button variant="quiet" onClick={refresh}>Try again</Button></InlineMessage>}
      <div className="claim-switch"><VaultLookup key={id} onOpen={onOpen} heading="Open another vault" compact/></div>
    </>}
  </>;
}
