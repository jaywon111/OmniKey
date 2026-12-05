import React, { useId, useState } from 'react';
import { noteByteLimit } from './draft';
import { Button, Icon, InlineMessage, SectionHeader } from './ui';

function saveShare(share, person) {
  const url = URL.createObjectURL(new Blob([`${share}\n`], { type: 'text/plain' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `omnikey-person-${person}-share.txt`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function PrivateShareCard({ share, index }) {
  const [feedback, setFeedback] = useState('');
  const person = index + 1;
  const title = `OmniKey private key share for person ${person}`;

  async function sharePrivately() {
    if (typeof navigator.share === 'function') {
      try { await navigator.share({ title, text: share }); setFeedback('Share handed off. Send it only to this person.'); return; }
      catch (error) { if (error.name === 'AbortError') return; }
    }
    setFeedback('Sharing isn’t available in this browser. Save the file and send it privately.');
  }

  return <li className="private-share-card">
    <div><h3>Person {person}</h3><p>Private key share {person}</p></div>
    <div className="button-row">
      <Button icon="send" aria-label={`Share key privately with person ${person}`} onClick={sharePrivately}>Share privately</Button>
      <Button icon="download" variant="quiet" aria-label={`Save key file for person ${person}`} onClick={() => saveShare(share, person)}>Save file</Button>
    </div>
    {feedback && <p className="share-feedback" role="status">{feedback}</p>}
  </li>;
}

export default function PrivateRecovery({ sectionId, editing, hasRecoveryData, choice, onChoice, note, onNote, people, needed, onNeeded, onReviewPeople, makeCards, preparing, prepared, sharesSaved, onSharesSaved, error }) {
  const id = useId();
  const canSplit = people >= 2;
  const options = [
    ...(hasRecoveryData ? [{ value: 'keep', icon: 'check', label: 'Keep current note', hint: 'Leave the existing recovery details in place.' }] : []),
    { value: 'skip', icon: 'close', label: 'None', hint: hasRecoveryData ? 'Don’t attach a note to the updated plan.' : 'Create the vault without a note.' },
    { value: 'passphrase', icon: 'lock', label: 'Unlock with Passphrase', hint: 'The vault passphrase also opens this note.' },
    { value: 'shards', icon: 'layers', label: 'Split Key Across Beneficiaries', hint: canSplit ? `${needed} of ${people} people needed to open the note.` : 'Add at least two people to split the key.' },
  ];
  const noteTooLarge = new TextEncoder().encode(note).length > noteByteLimit(choice);

  return <section className="form-section" id={sectionId}>
    <SectionHeader title="Private note & beneficiary keys" step="05">Leave a message or instructions, then choose how your beneficiaries can open it.</SectionHeader>
    <fieldset className="recovery-choices">
      <legend className="sr-only">How to open the private note</legend>
      <div className="recovery-options">{options.map(option => <label className="recovery-option" key={option.value}>
        <input type="radio" name={`${id}-note-mode`} value={option.value} checked={choice === option.value} onChange={() => onChoice(option.value)}/>
        <Icon name={option.icon}/><span className="recovery-option-text"><strong>{option.label}</strong><small>{option.hint}</small></span>
      </label>)}</div>
    </fieldset>
    {choice === 'keep' && <p className="microcopy note-settings">Your current note and keys stay as they are. People with existing keys can still open a copy of the old note even if you replace it.</p>}
    {choice === 'skip' && editing && hasRecoveryData && <p className="microcopy note-settings">This clears the note from the current plan. It can’t remove copies of data already saved on the network.</p>}
    {(choice === 'passphrase' || choice === 'shards') && <div className="note-settings">
      <div className="field">
        <label htmlFor={`${id}-note`}>Private note</label>
        <textarea id={`${id}-note`} rows={4} value={note} onChange={event => onNote(event.target.value)} placeholder="Write a message for the people you chose" autoComplete="off" aria-describedby={`${id}-note-help`} aria-invalid={noteTooLarge || undefined}/>
        <small id={`${id}-note-help`} className={noteTooLarge ? 'error-text' : ''}>{noteTooLarge ? 'Shorten the note so it fits in the vault.' : 'Encrypted here before it’s saved. Someone with the key can open it at any time. Never include wallet keys or recovery words.'}</small>
      </div>
      {choice === 'shards' && <div className="share-setup">
        {!canSplit ? <><p className="microcopy">Add another person to divide the note key into parts.</p><Button variant="quiet" className="text-link" trailing="arrow" onClick={onReviewPeople}>Review beneficiaries</Button></> : <>
          <div className="field field--short"><label htmlFor={`${id}-threshold`}>People needed to open the note</label>
            <select id={`${id}-threshold`} value={needed} onChange={event => onNeeded(Number(event.target.value))}>
              {Array.from({ length: people - 1 }, (_, i) => i + 2).map(number => <option key={number} value={number}>{number} of {people} people</option>)}
            </select>
          </div>
          <p className="share-rule">Any {needed} of these private keys can open the note together. The vault stores the encrypted note, not the keys.</p>
          <Button icon={prepared ? 'check' : 'lock'} onClick={makeCards} disabled={preparing || !!prepared}>{prepared ? 'Recovery cards ready' : preparing ? 'Making cards…' : 'Make recovery cards'}</Button>
          {error && <InlineMessage kind="error">{error}</InlineMessage>}
          {prepared && <>
            <p className="microcopy">Send each person only their own key, in private. Save the files before creating or updating the vault.</p>
            <ol className="private-share-cards" aria-label="Private recovery cards">{prepared.shares.map((share, index) => <PrivateShareCard key={index} share={share} index={index}/>)}</ol>
            <label className="check-field"><input type="checkbox" checked={sharesSaved} onChange={event => onSharesSaved(event.target.checked)}/><span>I’ve saved each key privately.</span></label>
          </>}
        </>}
      </div>}
    </div>}
  </section>;
}
