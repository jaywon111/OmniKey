import React, { useId, useRef, useState } from 'react';
import { keccak256, toUtf8Bytes, ZeroHash } from 'ethers';
import {
  BPS, MAX_BENEFICIARIES, QUICK_TIMING, STANDARD_TIMING, durationField, durationText, ethText, percent,
} from './model';
import { NOTE_MAX_BYTES, reviewDraft, validateNote } from './draft';
import { encryptPassphraseNote, noteMode, prepareShardNote } from './recovery';
import { Button, Disclosure, FactList, Icon, InlineMessage, PasswordField, SectionHeader } from './ui';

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

const sectionLabels = { timing: 'timing', beneficiaries: 'beneficiaries', deposit: 'ETH deposit', tokens: 'token options', recovery: 'recovery settings' };

function DraftSummary({ vault, review, quick, onToggleQuick, locked, formId, submitLabel, onReview }) {
  const { clock, deposit, shareTotal, sharesBalanced, issue } = review;
  const id = useId();
  return <aside className="plan-aside" aria-labelledby={`${id}-summary`}>
    <section className="plan-summary">
      <div className="summary-heading"><h2 id={`${id}-summary`}>Live vault summary</h2><span>Updates as you edit</span></div>
      <label className="quick-test">
        <span><strong id={`${id}-quick`}>Quick Test</strong><small id={`${id}-hint`}>60s check-in / 30s grace preset</small></span>
        <input className="switch" type="checkbox" role="switch" aria-labelledby={`${id}-quick`} aria-describedby={`${id}-hint`} checked={quick} disabled={locked} onChange={onToggleQuick}/>
      </label>
      <FactList items={[
        ['Check-in every', clock ? durationText(clock.interval, 4) : '—'],
        ['Grace buffer', clock ? durationText(clock.grace, 4) : '—'],
        ['Shares assigned', <span className={sharesBalanced ? 'total-valid' : 'total-incomplete'}>{percent(shareTotal)} <small>/ 100%</small></span>],
        [vault ? 'ETH in vault' : 'ETH deposit', deposit === undefined ? 'Check amount' : `${ethText(deposit)} ETH`],
      ]}/>
      <div className="draft-ready" data-ready={!issue} aria-live="polite" aria-atomic="true">
        <Icon name={issue ? 'info' : 'check'} size={18}/>
        <div><strong>{issue ? 'Not ready yet' : vault ? 'Ready to save' : 'Ready to create'}</strong><p>{issue?.text || 'Your settings pass the form checks. Confirm in your wallet to continue.'}</p></div>
      </div>
      {issue ? <Button variant="quiet" className="summary-review text-link" trailing="arrow" disabled={locked} onClick={() => onReview(issue.section)}>Review {sectionLabels[issue.section]}</Button>
        : <Button type="submit" form={formId} variant="primary" trailing="arrow" className="summary-submit" disabled={locked}>{submitLabel}</Button>}
    </section>
    <p className="summary-note">Use test ETH to try setup and check-ins on Base Sepolia.</p>
  </aside>;
}

function downloadShare(share, index) {
  const url = URL.createObjectURL(new Blob([`${share}\n`], { type: 'text/plain' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `omnikey-recovery-share-${index + 1}.txt`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export default function Setup({ vault = null, onSave, busy, account, onCancel }) {
  const editing = !!vault;
  const previousMode = noteMode(vault?.encryptedNote);
  const hasRecoveryData = previousMode !== 'none' || vault?.beneficiaries.some(row => row.encryptedShard !== '0x');
  const [timing, setTiming] = useState(() => timingFor(vault));
  const [previousTiming, setPreviousTiming] = useState(null);
  const rowCounter = useRef(vault?.beneficiaries.length ?? 1);
  const [beneficiaries, setBeneficiaries] = useState(() => vault?.beneficiaries.map((row, key) => ({ key, account: row.account, share: String(row.shareBps / 100) })) ?? [{ key: 0, account: '', share: '100' }]);
  const [deposit, setDeposit] = useState('');
  const [tokens, setTokens] = useState('');
  const [sweep, setSweep] = useState(vault?.sweepAllApproved ?? false);
  const [phrase, setPhrase] = useState('');
  const [noteChoice, setNoteChoice] = useState(hasRecoveryData ? 'keep' : 'skip');
  const [note, setNote] = useState('');
  const [threshold, setThreshold] = useState('2');
  const [shareCount, setShareCount] = useState('3');
  const [prepared, setPrepared] = useState(null);
  const [sharesSaved, setSharesSaved] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [shareError, setShareError] = useState('');
  const errorRef = useRef(null);
  const id = useId();
  const formId = `${id}-form`;
  const review = reviewDraft({ vault, timing, beneficiaries, deposit, tokens, phrase, noteChoice, previousMode, note, prepared, sharesSaved });
  const locked = busy || working;
  const submitLabel = locked ? 'Working…' : editing ? 'Save changes' : account ? 'Create vault' : 'Connect & create vault';

  function toggleQuick() {
    if (previousTiming) {
      setTiming(previousTiming);
      setPreviousTiming(null);
    } else {
      setPreviousTiming(timing);
      setTiming({ ...QUICK_TIMING });
    }
  }

  function reviewSection(section) {
    const target = document.getElementById(`${id}-${section}`);
    if (!target) return;
    if (target.tagName === 'DETAILS') target.open = true;
    target.scrollIntoView({ block: 'start' });
    target.querySelector('input, select, textarea')?.focus({ preventScroll: true });
  }

  function updateRow(key, field, value) {
    setBeneficiaries(rows => rows.map(row => row.key === key ? { ...row, [field]: value } : row));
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
    setWorking(true);
    invalidateShares();
    try {
      validateNote(note);
      if (!/^\d{1,2}$/.test(threshold) || !/^\d{1,2}$/.test(shareCount)) throw new Error('Enter whole numbers for the shares.');
      setPrepared(await prepareShardNote(note, Number(threshold), Number(shareCount)));
    } catch (err) {
      setShareError(err.message || 'Could not make the shares.');
    } finally { setWorking(false); }
  }

  async function submit(event) {
    event.preventDefault();
    if (locked) return;
    if (!review.fields) { reviewSection(review.issue.section); return; }
    setError('');
    setWorking(true);
    try {
      const { accounts } = review.fields;
      const passphraseHash = phrase ? keccak256(toUtf8Bytes(phrase)) : ZeroHash;
      let encryptedNote = '0x';
      if (noteChoice === 'keep') encryptedNote = vault.encryptedNote;
      if (noteChoice === 'passphrase') encryptedNote = await encryptPassphraseNote(note, phrase);
      if (noteChoice === 'shards') encryptedNote = prepared.encryptedNote;
      const shards = beneficiaries.map((row, i) => {
        const old = vault?.beneficiaries[row.key];
        return noteChoice === 'keep' && old?.account === accounts[i] ? old.encryptedShard : '0x';
      });
      const saved = await onSave({ ...review.fields, passphraseHash, encryptedNote, sweep, shards });
      if (saved) { setPhrase(''); setNote(''); invalidateShares(); }
    } catch (err) {
      setError(err.message || 'Please check your vault settings.');
      requestAnimationFrame(() => errorRef.current?.focus());
    } finally { setWorking(false); }
  }

  return <div className="work-grid">
    <DraftSummary vault={vault} review={review} quick={!!previousTiming} onToggleQuick={toggleQuick} locked={locked} formId={formId} submitLabel={submitLabel} onReview={reviewSection}/>
    <form className="plan-form" id={formId} onSubmit={submit} noValidate>
      <fieldset disabled={locked} className="form-fields">
        <section className="form-section" id={`${id}-timing`}>
          <SectionHeader title="When to check in">Choose a rhythm that works for you. You can check in early.</SectionHeader>
          <TimingFields timing={timing} onChange={setTiming}/>
        </section>

        <section className="form-section" id={`${id}-beneficiaries`}>
          <SectionHeader title="Beneficiaries & shares">Who gets your funds? Ask each person for their receiving wallet address.</SectionHeader>
          <div className="people-editor">
            {beneficiaries.map((row, index) => <div className="person-row" key={row.key}>
              <div className="field person-address"><label htmlFor={`${id}-person-${row.key}`}>Person {index + 1} · wallet address</label><input id={`${id}-person-${row.key}`} placeholder="0x…" value={row.account} onChange={e => updateRow(row.key, 'account', e.target.value)} autoCapitalize="none" spellCheck="false" maxLength={64}/></div>
              <div className="field person-share"><label htmlFor={`${id}-share-${row.key}`}>Share<span className="sr-only"> for person {index + 1}</span></label><div className="input-suffix"><input id={`${id}-share-${row.key}`} placeholder="0" value={row.share} onChange={e => updateRow(row.key, 'share', e.target.value)} inputMode="decimal" maxLength={6}/><span aria-hidden="true">%</span></div></div>
              {beneficiaries.length > 1 && <button className="icon-button remove-person" aria-label={`Remove person ${index + 1}`} type="button" onClick={() => setBeneficiaries(rows => rows.filter(person => person.key !== row.key))}><Icon name="close"/></button>}
            </div>)}
          </div>
          <div className="people-tools">
            <Button icon="plus" variant="quiet" disabled={beneficiaries.length >= MAX_BENEFICIARIES} onClick={() => { const key = rowCounter.current++; setBeneficiaries(rows => [...rows, { key, account: '', share: '' }]); }}>Add person</Button>
            {beneficiaries.length > 1 && <Button variant="quiet" onClick={distributeShares}>Split evenly</Button>}
            <output className={`share-total ${review.sharesBalanced ? 'share-total--ok' : ''}`}>{review.sharesBalanced && <Icon name="check" size={14}/>} {percent(review.shareTotal)} of 100%</output>
          </div>
        </section>

        <section className="form-section" id={`${id}-deposit`}>
          <SectionHeader title={editing ? 'Token settings' : 'What to put aside'}>{editing ? 'Add deposits or list more tokens from My vault.' : 'Start with test ETH now, or leave the amount blank and add funds later.'}</SectionHeader>
          {!editing && <div className="field field--short"><label htmlFor={`${id}-eth`}>ETH deposit</label><div className="input-suffix"><input id={`${id}-eth`} inputMode="decimal" value={deposit} onChange={e => setDeposit(e.target.value)} placeholder="0.00" maxLength={79}/><span aria-hidden="true">ETH</span></div></div>}
          <Disclosure id={`${id}-tokens`} title="Token options" hint="Optional" icon="layers" className="disclosure--compact">
            {!editing && <div className="field"><label htmlFor={`${id}-token-list`}>Tokens to list</label><textarea id={`${id}-token-list`} rows={2} value={tokens} onChange={e => setTokens(e.target.value)} placeholder="One token address per line" autoCapitalize="none" spellCheck="false"/><small>Listing a token doesn’t approve it or move it into the vault.</small></div>}
            <label className="check-field"><input type="checkbox" checked={sweep} onChange={e => setSweep(e.target.checked)}/><span><strong>Allow approved wallet tokens at release</strong><small>Only listed tokens with no deposited balance qualify. You must separately approve each token. The vault can’t pull more than the remaining approval or wallet balance, and it recalculates that amount for each person. Shares of these wallet tokens can differ from the listed percentages.</small></span></label>
          </Disclosure>
        </section>

        <section className="form-section" id={`${id}-recovery`}>
          <SectionHeader title="Recovery passphrase">Choose a phrase to share privately. It can help your beneficiaries verify details or open a note. It never moves funds.</SectionHeader>
          <PasswordField label={editing ? 'New passphrase (optional)' : 'Passphrase'} value={phrase} maxLength={256} autoComplete="new-password" onChange={e => setPhrase(e.target.value)} placeholder={editing ? 'Leave blank to keep the current phrase' : 'Use a long, unique phrase'} note="Aim for five random words and at least 16 characters. A public fingerprint is stored, so don’t reuse a password or wallet recovery phrase."/>
          <Disclosure title="Private note & recovery shares" hint="Optional" icon="lock" className="disclosure--compact">
            <div className="field"><label htmlFor={`${id}-note-choice`}>Note protection</label><select id={`${id}-note-choice`} value={noteChoice} onChange={e => { setNoteChoice(e.target.value); invalidateShares(); }}>
              {hasRecoveryData && <option value="keep">Keep existing recovery data</option>}
              <option value="skip">{hasRecoveryData ? 'Remove the recovery data' : 'No note'}</option>
              <option value="passphrase">Open with the passphrase</option><option value="shards">Open with a group of recovery shares</option>
            </select></div>
            {['passphrase', 'shards'].includes(noteChoice) && <div className="field"><label htmlFor={`${id}-note`}>Private note</label><textarea id={`${id}-note`} rows={4} maxLength={NOTE_MAX_BYTES} placeholder="A message or instructions to leave behind" value={note} onChange={e => { setNote(e.target.value); invalidateShares(); }}/><small>Encrypted on this device before it’s saved. Anyone can read the encrypted bytes. Don’t include wallet keys or recovery words.</small></div>}
            {noteChoice === 'keep' && <p>Existing recovery data stays unchanged for the same recipients.</p>}
            {noteChoice === 'shards' && <div className="share-setup">
              <p>Split the note’s key into pieces. Only the chosen number of different pieces can open the note. Hand them out privately and separately; the vault and the card never store them.</p>
              <div className="two-fields">
                <div className="field"><label htmlFor={`${id}-threshold`}>Shares needed</label><input id={`${id}-threshold`} inputMode="numeric" value={threshold} maxLength={2} onChange={e => { setThreshold(e.target.value); invalidateShares(); }}/></div>
                <div className="field"><label htmlFor={`${id}-total-shares`}>Shares to make</label><input id={`${id}-total-shares`} inputMode="numeric" value={shareCount} maxLength={2} onChange={e => { setShareCount(e.target.value); invalidateShares(); }}/></div>
              </div>
              <Button icon="lock" onClick={makeShares} disabled={locked || !!prepared}>{prepared ? 'Shares ready' : working ? 'Making shares…' : 'Make recovery shares'}</Button>
              {shareError && <InlineMessage kind="error">{shareError}</InlineMessage>}
              {prepared && <>
                <div className="share-downloads">{prepared.shares.map((share, i) => <Button key={i} icon="download" onClick={() => downloadShare(share, i)}>Save share {i + 1}</Button>)}</div>
                <label className="check-field"><input type="checkbox" checked={sharesSaved} onChange={e => setSharesSaved(e.target.checked)}/><span>I’ve saved the shares somewhere private. They won’t be available here again after I leave.</span></label>
              </>}
            </div>}
          </Disclosure>
        </section>

        {editing && <InlineMessage>Saving replaces all claim tickets, even if the people stay the same. It clears any settlement request, but doesn’t restart your check-in clock.</InlineMessage>}
        {error && <div ref={errorRef} tabIndex="-1"><InlineMessage kind="error">{error}</InlineMessage></div>}
        <div className="form-submit"><Button type="submit" variant="primary" trailing="arrow" disabled={locked}>{working && !busy ? 'Preparing…' : editing ? 'Save changes' : account ? 'Create vault' : 'Connect & create vault'}</Button>{editing && <Button variant="quiet" onClick={onCancel}>Cancel</Button>}</div>
      </fieldset>
    </form>
  </div>;
}
