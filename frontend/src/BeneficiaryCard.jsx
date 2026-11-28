import React, { useId, useState } from 'react';
import { beneficiaryHandoff } from './handoff';
import { percent } from './model';
import { noteMode } from './recovery';
import { Button, Disclosure, FactList, Mark } from './ui';

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return; } catch { /* embedded previews may block clipboard access */ }
  }
  const previous = document.activeElement;
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  field.className = 'clipboard-fallback';
  document.body.append(field);
  field.select();
  try { if (!document.execCommand('copy')) throw new Error('Clipboard unavailable'); }
  finally { field.remove(); previous?.focus({ preventScroll: true }); }
}

export default function BeneficiaryCard({ vault, index = null, ticket = '' }) {
  const headingId = useId();
  const [notice, setNotice] = useState('');
  const [manualCopy, setManualCopy] = useState(false);
  const shareBps = index !== null ? vault.beneficiaries[index].shareBps : undefined;
  const { title, summary, url, text, schedule, vaultNetwork } = beneficiaryHandoff(window.location, {
    id: vault.id,
    intervalSeconds: vault.intervalSeconds,
    graceSeconds: vault.graceSeconds,
    mode: noteMode(vault.encryptedNote),
    index,
    shareBps,
    ticket,
  });

  async function copyDetails(success) {
    try { await copyText(text); setManualCopy(false); setNotice(success); }
    catch { setManualCopy(true); setNotice('Clipboard access is unavailable. Select and copy the summary below.'); }
  }

  async function shareSummary() {
    if (typeof navigator.share === 'function') {
      try { await navigator.share({ title, text: summary, url }); setNotice('Summary shared.'); return; }
      catch (error) { if (error.name === 'AbortError') return; }
    }
    await copyDetails('Summary copied. Paste it into a message to share.');
  }

  return <section className="share-card" aria-labelledby={headingId}>
    <div className="card-face">
      <div className="card-heading"><h2 id={headingId}>Shareable Beneficiary Card</h2><Mark size={28}/></div>
      <div className="card-id">
        <div><span className="minor-label">Vault</span><strong className="break-anywhere">#{String(vault.id)}</strong></div>
        {index !== null && <div><span className="minor-label">Person {index + 1} · listed share</span><strong>{percent(shareBps)}</strong></div>}
      </div>
      <FactList items={[[ 'Vault network', vaultNetwork ], ...schedule]}/>
    </div>
    <div className="card-tools">
      <div className="button-row card-buttons">
        <Button icon="copy" onClick={() => copyDetails('Beneficiary details copied.')}>Copy Details</Button>
        <Button icon="send" variant="primary" onClick={shareSummary}>Share Summary</Button>
      </div>
      <p className="microcopy">Includes the vault link, timing, and steps for tickets and private recovery. Send passphrases and recovery shares separately, in private.</p>
      <div className="share-feedback" role="status">{notice}</div>
      {manualCopy ? <textarea rows={8} className="copy-details" readOnly aria-label="Shareable summary" value={text} onFocus={event => event.currentTarget.select()}/>
        : <Disclosure title="Preview summary" className="disclosure--compact card-preview"><pre>{summary}</pre><a href={url}>Open beneficiary view <span aria-hidden="true">↗</span></a></Disclosure>}
    </div>
  </section>;
}
