import React, { useEffect, useId, useRef, useState } from 'react';
import { readTicket, toUserError, verifyVaultPassphrase } from './chain';
import { parseId, percent } from './model';
import { normalizePassphrase } from './passphrase';
import { decryptPassphraseNote, decryptShardNote, noteMode } from './recovery';
import { vaultReleaseState } from './release.js';
import { Button, FactList, Icon, InlineMessage, PassphraseField, SectionHeader, SignalPlot, VaultLookup } from './ui';
import BeneficiaryCard from './BeneficiaryCard';
import { baseClockFacts, ReleaseControl, VaultReadState } from './Vault';

function TicketStatus({ vault, person, initialTicket, onVerified }) {
  const label = useId();
  const [value, setValue] = useState(initialTicket || '');
  const [state, setState] = useState({ kind: 'idle' });
  const attempt = useRef(0);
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

  return <section className="claim-section">
    <SectionHeader title="Claim ticket">A non-transferable record issued when you’re listed. It isn’t a withdrawal pass, and it can still exist after release or closure.</SectionHeader>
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
      <SectionHeader title="Vault passphrase">Use the phrase the owner shared to confirm this vault. It doesn’t release funds.</SectionHeader>
      <form onSubmit={confirmPhrase}>
        <PassphraseField label="Passphrase" value={phrase} onChange={e => {
          setPhrase(e.target.value);
          setVerification({ kind: 'idle' });
          if (mode === 'passphrase') { setPrivateNote(null); setLocal({ kind: 'idle' }); }
        }} placeholder="Enter the phrase you received" disabled={phraseBusy}
          note="The words stay on this device."/>
        <div className="note-open"><Button type="submit" icon="lock" disabled={phraseBusy}>
          {mode === 'passphrase' ? 'Confirm vault & open note' : 'Confirm vault'}
        </Button></div>
      </form>
      {verification.kind !== 'idle' && <InlineMessage kind={verification.kind}>{verification.text}</InlineMessage>}
    </section>
    <section className="claim-section">
      <SectionHeader title="Private note">{mode === 'passphrase' ? 'Use the phrase above to open the note on this device.' : 'Opening a note does not affect who receives the funds.'}</SectionHeader>
    {mode === 'none' && <p className="microcopy">There’s no private note saved for this vault.</p>}
    {mode === 'unknown' && <InlineMessage>A note is present, but its format isn’t supported by this app.</InlineMessage>}
    {mode === 'shards' && <div className="note-open">
      <div className="field"><label htmlFor={`${id}-shares`}>Recovery shares</label><textarea id={`${id}-shares`} rows={4} placeholder="One share per line" value={shares} onChange={e => { setShares(e.target.value); setLocal({ kind: 'idle' }); setPrivateNote(null); }} disabled={opening} maxLength={8_000} spellCheck="false" autoCapitalize="none"/><small>Find the required number of distinct shares from the same set. They stay on this device.</small></div>
      <label className="file-label">Add saved share files<input type="file" accept=".txt,text/plain" multiple disabled={opening} onChange={importFiles}/></label>
      <Button icon="lock" disabled={opening} onClick={() => openNote(() => decryptShardNote(vault.encryptedNote, shares.split(/\r?\n/).map(line => line.trim()).filter(Boolean)))}>Combine shares & open note</Button>
    </div>}
    {local.kind !== 'idle' && <InlineMessage kind={local.kind}>{local.text}</InlineMessage>}
    {privateNote !== null && <div className="opened-note"><div className="minor-label"><Icon name="lock" size={16}/> OPEN ON THIS DEVICE</div><pre>{privateNote}</pre><Button variant="quiet" onClick={() => { setPrivateNote(null); setPhrase(''); setShares(''); setLocal({ kind: 'idle' }); }}>Hide & clear</Button></div>}
    </section>
  </>;
}

function ClaimProgress({ vault, release, runTx, locked, refresh, refreshing }) {
  const [title, description] = {
    distributed: ['Funds released', 'Base recorded a distribution to the listed wallets. There’s no separate claim to submit.'],
    closed: ['Vault closed', 'The owner closed the vault. No release can be requested.'],
    unavailable: ['Automated release unavailable', 'The owner can close this vault to withdraw remaining deposits.'],
    pending: ['Release pending'],
    eligible: ['Release can be requested'],
    grace: ['Grace buffer is open'],
    waiting: ['Waiting for a check-in'],
  }[release.kind];
  return <section className="claim-progress" aria-label="Release status">
    <div className="minor-label"><Icon name="wave" size={17}/> Release status</div><h2 aria-live="polite">{title}</h2>
    {description ? <p>{description}</p> : <ReleaseControl vault={vault} release={release} runTx={runTx} locked={locked} refresh={refresh} primary/>}
    <FactList items={baseClockFacts(vault, release)}/>
    <Button variant="quiet" icon="refresh" onClick={refresh} disabled={refreshing}>{refreshing ? 'Refreshing…' : 'Refresh status'}</Button>
  </section>;
}

function BeneficiaryDetails({ vault, index, ticket, tickets, onSelect, account, runTx, busy, stale, refresh, refreshing }) {
  const [verified, setVerified] = useState('');
  const release = vaultReleaseState(vault);
  const person = vault.beneficiaries[index];
  const fromReceipt = tickets.length === vault.beneficiaries.length && tickets[index]?.account === person.account ? String(tickets[index].id) : '';
  const suggestedTicket = ticket || fromReceipt;
  return <div className="claim-grid">
    <div className="claim-sidebar">
      <div className="field claim-person-select"><label htmlFor="beneficiary-slot">Beneficiary</label>
        <select id="beneficiary-slot" value={index} onChange={e => onSelect(Number(e.target.value))}>{vault.beneficiaries.map((row, i) => <option key={i} value={i}>Person {i + 1} · {percent(row.shareBps)} share</option>)}</select>
        {account && account !== person.account && <small>This share is listed for a different wallet than the one you connected.</small>}
      </div>
      <BeneficiaryCard vault={vault} index={index} ticket={verified}/>
      <ClaimProgress vault={vault} release={release} runTx={runTx} locked={busy || stale || refreshing} refresh={refresh} refreshing={refreshing}/>
    </div>
    <div className="claim-body">
      {release.kind !== 'unavailable' && release.kind !== 'closed' && <section className="claim-section claim-person"><SectionHeader title="Receiving your share">When Base completes a payout, the vault sends funds to the listed wallets. There’s no separate transaction to collect your share.</SectionHeader></section>}
      <TicketStatus vault={vault} person={person} initialTicket={suggestedTicket} onVerified={setVerified}/>
      <Recovery key={vault.encryptedNote} vault={vault}/>
    </div>
  </div>;
}

export default function BeneficiaryView({ id, person, ticket, tickets, vault, load, refresh, onOpen, onSelect, account, runTx, busy }) {
  const preferred = vault?.beneficiaries.findIndex(row => row.account === account) ?? -1;
  const validPerson = vault?.beneficiaries[person ?? -1] ? person : null;
  const index = validPerson ?? Math.max(preferred, 0);
  return <>
    {id && <VaultReadState load={load} refresh={refresh}/>}
    {!vault ? <div className="overview-grid claim-empty">
      <section className="vault-hero"><SignalPlot/><div className="vault-hero-content"><h2>Start with the vault number.</h2><p>If someone shared a beneficiary card with you, it includes the number and a link to the plan.</p></div></section>
      <div className="vault-utility"><VaultLookup key={id} currentId={id} onOpen={onOpen}/></div>
    </div> : <>
      <div className="claim-switch"><div className="vault-ref"><Icon name="lock" size={17}/> <strong className="break-anywhere">Vault #{id}</strong></div><VaultLookup key={id} currentId={id} onOpen={onOpen} heading="Open another vault" compact/></div>
      {person !== null && validPerson === null && <InlineMessage>The beneficiary in this link is no longer listed at that position. Confirm the current details with the vault owner.</InlineMessage>}
      <BeneficiaryDetails key={`${vault.contractAddress}/${id}/${index}/${vault.beneficiaries[index]?.account}`} vault={vault} index={index} ticket={validPerson === null && person !== null ? '' : ticket} tickets={tickets} onSelect={onSelect} account={account} runTx={runTx} busy={busy} stale={load.kind === 'error'} refresh={refresh} refreshing={load.kind === 'refreshing'}/>
    </>}
  </>;
}
