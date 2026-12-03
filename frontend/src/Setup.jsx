import React, { useEffect, useId, useRef, useState } from 'react';
import {
  BPS, MAX_BENEFICIARIES, STANDARD_TIMING, durationField, durationText, ethText, percent, walletAddress,
} from './model';
import { CHAINS } from './config';
import { reviewDraft, suggestedThreshold, toggleQuickTiming, validateNote } from './draft';
import { decryptPassphraseNote, encryptPassphraseNote, encryptShareForBeneficiary, noteMode, prepareShardNote } from './recovery';
import { normalizePassphrase, vaultPassphraseHash } from './passphrase';
import PrivateRecovery from './PrivateRecovery';
import { Button, Disclosure, FactList, Icon, InlineMessage, PassphraseField, SectionHeader } from './ui';

const timeUnits = ['days', 'hours', 'minutes', 'seconds'];

function timingFor(vault) {
  if (!vault) return { ...STANDARD_TIMING };
  const [interval, intervalUnit] = durationField(vault.intervalSeconds);
  const [grace, graceUnit] = durationField(vault.graceSeconds);
  return { interval, intervalUnit, grace, graceUnit };
}

export function TimingFields({ timing, onChange }) {
  const id = useId();
  return <div className="two-fields">
    {[['interval', 'Check-in every', 'A check-in restarts this timer.'], ['grace', 'Grace buffer', 'Extra time after a missed check-in.']].map(([field, label, hint]) => (
      <div className="field" key={field}>
        <label htmlFor={`${id}-${field}`}>{label}</label>
        <div className="duration-field">
          <input id={`${id}-${field}`} inputMode="numeric" maxLength={10} value={timing[field]} onChange={e => onChange({ ...timing, [field]: e.target.value })} aria-describedby={`${id}-${field}-hint`}/>
          <select aria-label={`${label} unit`} value={timing[`${field}Unit`]} onChange={e => onChange({ ...timing, [`${field}Unit`]: e.target.value })}>
            {timeUnits.map(unit => <option key={unit} value={unit}>{unit}</option>)}
          </select>
        </div>
        <small id={`${id}-${field}-hint`}>{hint}</small>
      </div>
    ))}
  </div>;
}

const sectionLabels = { timing: 'timing', beneficiaries: 'beneficiaries', deposit: 'ETH deposit', tokens: 'token options', recovery: 'vault passphrase', note: 'private note' };

function SaveButton({ needsBase, onSwitchNetwork, locked, available, submitLabel, formId, className = '', txAction }) {
  if (!available) return <Button className={className} variant="primary" disabled>Creation not yet available</Button>;
  return needsBase
    ? <Button className={className} variant="primary" icon="wallet" disabled={locked} onClick={onSwitchNetwork}>{locked ? 'Working…' : 'Switch to Base Sepolia'}</Button>
    : <Button className={className} type="submit" form={formId} txAction={txAction} variant="primary" trailing="arrow" disabled={locked}>{submitLabel}</Button>;
}

function DraftSummary({ vault, review, button, summaryId, onReview }) {
  const { clock, deposit, shareTotal, sharesBalanced, issue } = review;
  const heading = !button.available ? 'Preview your plan' : issue ? `Next: review ${sectionLabels[issue.section]}` : button.needsBase ? 'Switch networks to continue' : vault ? 'Ready to save' : 'Ready to create';
  const hint = !button.available ? 'Vault creation isn’t available yet.' : issue?.text ?? (button.needsBase ? 'Select Base Sepolia in your wallet.' : 'Confirm these settings in your wallet.');
  return <aside className="plan-aside" id={summaryId} aria-labelledby={`${summaryId}-heading`}>
    <section className="plan-summary">
      <div className="summary-heading"><h2 id={`${summaryId}-heading`}>Live vault summary</h2><Icon name="vault" size={20}/></div>
      <FactList items={[
        ['Check-in every', clock ? durationText(clock.interval, 4) : '—'],
        ['Grace buffer', clock ? durationText(clock.grace, 4) : '—'],
        ['Shares assigned', <span className={sharesBalanced ? 'total-valid' : 'total-incomplete'}>{percent(shareTotal)} <small>/ 100%</small></span>],
        [vault ? 'ETH in vault' : 'ETH deposit', deposit === undefined ? 'Check amount' : `${ethText(deposit)} ETH`],
      ]}/>
      <div className="draft-ready" data-ready={button.available && !issue && !button.needsBase} aria-live="polite" aria-atomic="true">
        <Icon name={!button.available || issue || button.needsBase ? 'info' : 'check'} size={18}/>
        <div><strong>{heading}</strong><p>{hint}</p></div>
      </div>
      {issue ? <Button variant="quiet" className="summary-review text-link" trailing="arrow" disabled={button.locked} onClick={() => onReview(issue.section)}>Review {sectionLabels[issue.section]}</Button>
        : <SaveButton {...button} className="summary-submit"/>}
    </section>
    <p className="summary-note">Base Sepolia uses test ETH for deposits and network fees.</p>
  </aside>;
}


function toHexShard(value) {
  if (typeof value === "string" && /^0x[0-9a-fA-F]*$/.test(value) && value.length % 2 === 0) {
    return value;
  }
  const bytes = new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value));
  return "0x" + Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

export default function Setup({ vault = null, onSave, busy, account, needsBase, onSwitchNetwork, submissionIssue, onResolveCreation, onDismissIssue, onCancel, creationAvailable }) {
  const editing = !!vault;
  const available = editing || creationAvailable;
  const previousMode = noteMode(vault?.encryptedNote);
  const hasRecoveryData = previousMode !== 'none' || vault?.beneficiaries.some(row => row.encryptedShard !== '0x');
  const [clockDraft, setClockDraft] = useState(() => ({ timing: timingFor(vault), beforeQuick: null }));
  const [previewStart] = useState(() => vault?.releaseVersion === 0 ? vault.lastActiveAt : vault?.blockTime ?? Math.floor(Date.now() / 1_000));
  const rowCounter = useRef(vault?.beneficiaries.length ?? 1);
  const [beneficiaries, setBeneficiaries] = useState(() => vault?.beneficiaries.map((row, key) => ({ key, account: row.account, share: String(row.shareBps / 100) })) ?? [{ key: 0, account: '', share: '100' }]);
  const [deposit, setDeposit] = useState('');
  const [tokens, setTokens] = useState('');
  const [sweep, setSweep] = useState(vault?.sweepAllApproved ?? false);
  const [phrase, setPhrase] = useState('');
  const [noteChoice, setNoteChoice] = useState(hasRecoveryData ? 'keep' : 'skip');
  const [note, setNote] = useState('');
  const [threshold, setThreshold] = useState(null);
  const [prepared, setPrepared] = useState(null);
  const [sharesSaved, setSharesSaved] = useState(false);
  const [working, setWorking] = useState('');
  const [error, setError] = useState('');
  const [shareError, setShareError] = useState('');
  const errorRef = useRef(null);
  const id = useId();
  const formId = `${id}-form`;
  const summaryId = `${id}-summary`;
  const { timing, beforeQuick } = clockDraft;
  const needed = threshold ?? suggestedThreshold(beneficiaries.length);
  const review = reviewDraft({ vault, timing, beneficiaries, deposit, tokens, phrase, noteChoice, previousMode, note, prepared, sharesSaved });
  const locked = busy || !!working;
  const submitLabel = working === 'shares' ? 'Making recovery cards…' : working === 'save' ? 'Preparing your plan…' : locked ? 'Please wait…' : editing ? 'Save changes' : account ? 'Create vault' : 'Connect & create vault';
  const saveButton = { formId, needsBase, onSwitchNetwork, locked, available, submitLabel, txAction: editing ? 'updateVaultConfig' : 'createVault' };
  const formError = error || submissionIssue?.text;

  useEffect(() => { if (formError) errorRef.current?.focus(); }, [formError, submissionIssue]);

    function reviewSection(section, issueObj = null) {
    const target = document.getElementById(`${id}-${section}`);
    if (!target) return;
    if (target instanceof HTMLDetailsElement) target.open = true;
    target.scrollIntoView({ block: 'start' });
    let field = null;
    if (issueObj?.field?.startsWith('share-')) {
      const idx = Number(issueObj.field.slice('share-'.length));
      const row = beneficiaries[idx];
      if (row) field = document.getElementById(`${id}-share-${row.key}`);
    }
    if (!field && !issueObj?.field?.startsWith('share-')) field = target.querySelector('input, select, textarea');
    if (field instanceof HTMLElement) field.focus({ preventScroll: true });
  }

  function updateRow(key, field, value) {
    if (field === 'account') invalidateShares();
    setBeneficiaries(rows => rows.map(row => row.key === key ? { ...row, [field]: value } : row));
  }

  function updatePeople(update) {
    setBeneficiaries(update);
    setThreshold(null);
    invalidateShares();
  }

  function distributeShares() {
    const floor = Math.floor(BPS / beneficiaries.length);
    const spare = BPS % beneficiaries.length;
    setBeneficiaries(rows => rows.map((row, i) => ({ ...row, share: String((floor + (i < spare ? 1 : 0)) / 100) })));
  }

  function invalidateShares() {
    setPrepared(null);
    setSharesSaved(false);
    setShareError('');
  }

  async function makeShares() {
    setWorking('shares');
    invalidateShares();
    try {
      validateNote(note, 'shards');
      const recipients = beneficiaries.map((row, i) => walletAddress(row.account, `wallet address for person ${i + 1}`));
      if (new Set(recipients).size !== recipients.length) throw new Error('Each person who gets a share needs a different receiving wallet.');
      setPrepared(await prepareShardNote(note, needed, recipients.length));
    } catch (err) {
      setShareError(err.message || 'Could not make the shares.');
    } finally { setWorking(''); }
  }

  async function submit(event) {
    event.preventDefault();
    if (locked || !available) return;
    if (needsBase) { await onSwitchNetwork(); return; }
    if (!review.fields) { reviewSection(review.issue.section, review.issue); return; }
    setError('');
    onDismissIssue();
    setWorking('save');
    try {
      const { accounts } = review.fields;
      const words = normalizePassphrase(phrase);
      const passphraseHash = words ? vaultPassphraseHash(words) : undefined;
      let encryptedNote = '0x';
      if (noteChoice === 'keep') {
        encryptedNote = vault.encryptedNote;
        if (words && previousMode === 'passphrase') {
          // Don’t silently assign a new phrase that can’t open the retained note.
          try { await decryptPassphraseNote(encryptedNote, words); }
          catch { throw new Error('To keep the current note, use the phrase that opens it. To change the phrase, write a new note.'); }
        }
      }
      if (noteChoice === 'passphrase') encryptedNote = await encryptPassphraseNote(note, words);
      if (noteChoice === 'shards') encryptedNote = prepared.encryptedNote;
      // Fresh key shares are exported privately, never posted as calldata.
      // Keep legacy encrypted shard bytes only for the matching recipients.
      const vaultSeed = [account || "", review.fields.interval, review.fields.grace, accounts.join(",")].join(":");
      const shards = await Promise.all(beneficiaries.map(async (row, i) => {
        const old = vault?.beneficiaries[row.key];
        if (noteChoice === 'keep' && old?.account === accounts[i]) return old.encryptedShard;
        const rawShare = prepared?.shares?.[i];
        if (noteChoice === 'shards' && rawShare && accounts[i]) {
          return toHexShard(await encryptShareForBeneficiary(rawShare, accounts[i], vaultSeed));
        }
        return '0x';
      }));
      const saved = await onSave({ ...review.fields, passphraseHash, encryptedNote, sweep, shards });
      if (saved) { setPhrase(''); setNote(''); invalidateShares(); }
    } catch (err) {
      setError(err.message || 'Please check your vault settings.');
    } finally { setWorking(''); }
  }

  return <div className="work-grid">
    <DraftSummary vault={vault} review={review} button={saveButton} summaryId={summaryId} onReview={reviewSection}/>
    <form className="plan-form" id={formId} onSubmit={submit} noValidate>
      <fieldset disabled={locked} className="form-fields">
        <section className="form-section" id={`${id}-timing`}>
          <SectionHeader title="Check-in schedule" step="01">Check in before the window ends to restart the clock. The grace buffer gives you extra time if you miss it.</SectionHeader>
          <div className="timing-tools">
            <label className="quick-test">
              <span><strong id={`${id}-quick`}>Quick Test</strong><small id={`${id}-quick-hint`}>60s check-in / 30s grace</small></span>
              <input className="switch" type="checkbox" role="switch" aria-labelledby={`${id}-quick`} aria-describedby={`${id}-quick-hint`} checked={!!beforeQuick} onChange={() => setClockDraft(toggleQuickTiming)}/>
            </label>
            <a className="plan-summary-link" href={`#${summaryId}`}>Back to summary</a>
          </div>
          <TimingFields timing={timing} onChange={timing => setClockDraft({ timing, beforeQuick: null })}/>
          {review.timingIssue && <InlineMessage kind="error">{review.timingIssue.text}</InlineMessage>}
</section>

        <section className="form-section" id={`${id}-beneficiaries`}>
          <SectionHeader title="Beneficiaries & shares" step="02">Ask each person for their wallet address. The shares must add up to 100%.</SectionHeader>
          <div className="people-editor">
            {beneficiaries.map((row, index) => <div className="person-row" key={row.key}>
              <div className="field person-address"><label htmlFor={`${id}-person-${row.key}`}>Person {index + 1} · wallet address</label><input id={`${id}-person-${row.key}`} placeholder="0x…" value={row.account} onChange={e => updateRow(row.key, 'account', e.target.value)} autoCapitalize="none" spellCheck="false" maxLength={64}/></div>
              {(() => {
    const isZeroShare = review.zeroShareIndex === index;
    return <div className={`field person-share${isZeroShare ? ' share-field--invalid' : ''}`}>
      <label htmlFor={`${id}-share-${row.key}`}>Share<span className="sr-only"> for person {index + 1}</span></label>
      <div className="input-suffix">
        <input id={`${id}-share-${row.key}`} placeholder="0" value={row.share} onChange={e => updateRow(row.key, 'share', e.target.value)} inputMode="decimal" maxLength={6} aria-invalid={isZeroShare || undefined}/>
        <span aria-hidden="true">%</span>
      </div>
      {isZeroShare && <small className="share-error-note" role="alert">Shares cannot be 0%.</small>}
    </div>;
  })()}
              {beneficiaries.length > 1 && <button className="icon-button remove-person" aria-label={`Remove person ${index + 1}`} type="button" onClick={() => updatePeople(rows => rows.filter(person => person.key !== row.key))}><Icon name="close"/></button>}
            </div>)}
          </div>
          <div className="people-tools">
            <Button icon="plus" variant="quiet" disabled={beneficiaries.length >= MAX_BENEFICIARIES} onClick={() => { const key = rowCounter.current++; updatePeople(rows => [...rows, { key, account: '', share: '' }]); }}>Add person</Button>
            {beneficiaries.length > 1 && <Button variant="quiet" onClick={distributeShares}>Split evenly</Button>}
            <output className={`share-total ${review.sharesBalanced ? 'share-total--ok' : ''}`}>{review.sharesBalanced && <Icon name="check" size={14}/>} {percent(review.shareTotal)} of 100%</output>
          </div>
        </section>

        <section className="form-section" id={`${id}-deposit`}>
          <SectionHeader title={editing ? 'Token settings' : 'Test funds'} step="03">{editing ? 'Add funds or list more tokens from My Vault.' : 'Add test ETH now, or leave this blank and add funds later.'}</SectionHeader>
          {!editing && <div className="field field--short">
            <label htmlFor={`${id}-eth`}>ETH deposit</label>
            <div className="input-suffix"><input id={`${id}-eth`} inputMode="decimal" value={deposit} onChange={e => setDeposit(e.target.value)} placeholder="0.00" maxLength={79} aria-invalid={!!review.depositIssue} aria-describedby={`${id}-eth-help`}/><span aria-hidden="true">ETH</span></div>
            <small id={`${id}-eth-help`} className={review.depositIssue ? 'error-text' : ''}>{review.depositIssue?.text || 'Your wallet needs test ETH for the fee, even without a deposit.'}</small>
          </div>}
          <Disclosure id={`${id}-tokens`} title="Token options" hint="Optional" icon="layers" className="disclosure--compact">
            {!editing && <div className="field"><label htmlFor={`${id}-token-list`}>Tokens to list</label><textarea id={`${id}-token-list`} rows={2} value={tokens} onChange={e => setTokens(e.target.value)} placeholder="One token address per line" autoCapitalize="none" spellCheck="false"/><small>Listing a token doesn’t approve it or move it into the vault.</small></div>}
            <label className="check-field"><input type="checkbox" checked={sweep} onChange={e => setSweep(e.target.checked)}/><span><strong>Allow approved wallet tokens at release</strong><small>Only listed tokens with no deposited balance qualify. You must separately approve each token. The vault can’t pull more than the remaining approval or wallet balance, and it recalculates that amount for each person. Shares of these wallet tokens can differ from the listed percentages.</small></span></label>
          </Disclosure>
        </section>

        <section className="form-section" id={`${id}-recovery`}>
          <SectionHeader title="Vault passphrase" step="04">Choose words to share privately. They let beneficiaries confirm the vault and won’t move funds.</SectionHeader>
          <PassphraseField label={review.phraseRequired ? 'Passphrase' : 'Passphrase (optional)'} value={phrase} placeholder="Enter three or more words"
            onChange={e => setPhrase(e.target.value)} aria-invalid={review.wordCount > 0 && !review.phraseReady ? true : undefined}
            note={<><span className="phrase-feedback" data-ready={review.wordCount >= 3} aria-live="polite">
              {review.wordCount >= 3 ? '3+ words ready' : review.wordCount > 0 ? `${review.wordCount} of 3 words. Add ${3 - review.wordCount} more.` : review.phraseRequired ? 'Use at least 3 words.' : 'Leave blank to keep the current setting.'}
            </span><span>{noteChoice === 'passphrase' ? 'This also opens your private note. ' : noteChoice === 'keep' && previousMode === 'passphrase' ? 'If you enter a phrase, use the one that already opens your note. ' : ''}Choose uncommon words, not a password or your wallet’s recovery words.</span></>}/>
        </section>

        <PrivateRecovery sectionId={`${id}-note`} editing={editing} hasRecoveryData={hasRecoveryData}
          choice={noteChoice} onChoice={choice => { setNoteChoice(choice); invalidateShares(); }}
          note={note} onNote={value => { setNote(value); invalidateShares(); }}
          people={beneficiaries.length} needed={needed} onNeeded={value => { setThreshold(value); invalidateShares(); }}
          onReviewPeople={() => reviewSection('beneficiaries')} makeCards={makeShares} preparing={working === 'shares'}
          prepared={prepared} sharesSaved={sharesSaved} onSharesSaved={setSharesSaved} error={shareError}/>

        {editing && <InlineMessage>Saving replaces all claim tickets, even if the people stay the same. {vault.releaseVersion === 1
          ? 'It restarts the check-in clock and clears any release request.'
          : 'It doesn’t change when you last checked in.'}</InlineMessage>}
        {needsBase && <div className="wallet-check"><Icon name="wallet"/><div className="wallet-check-info"><strong>Your wallet is on a different network.</strong><p>Switch to Base Sepolia, then continue with this plan. Your settings won’t change.</p></div></div>}
        {formError && <div className="submit-error" ref={errorRef} tabIndex={-1}>
          <InlineMessage kind={submissionIssue?.kind || 'error'} action={<button type="button" className="icon-button" aria-label="Dismiss message" onClick={() => { setError(''); onDismissIssue(); }}><Icon name="close" size={16}/></button>}>
            {formError}{submissionIssue?.hash && <div className="button-row notice-tools">
              <a className="receipt-link" href={`${CHAINS.baseSepolia.explorer}/tx/${submissionIssue.hash}`} target="_blank" rel="noreferrer">View receipt <Icon name="upRight" size={15}/></a>
              {onResolveCreation && <Button variant="quiet" onClick={onResolveCreation}>Find created vault</Button>}
            </div>}
          </InlineMessage>
        </div>}
        <div className="form-submit"><SaveButton {...saveButton}/>{editing && <Button variant="quiet" onClick={onCancel}>Cancel</Button>}</div>
      </fieldset>
    </form>
  </div>;
}
