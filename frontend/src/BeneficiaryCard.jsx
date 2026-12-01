import React, { useId, useState } from 'react';
import { beneficiaryHandoff } from './handoff';
import { percent } from './model';
import { noteMode } from './recovery';
import { Button, Disclosure, FactList, Icon } from './ui';
import { copyText } from './clipboard';

export default function BeneficiaryCard({ vault, index = null, ticket = '' }) {
  const headingId = useId();
  const [notice, setNotice] = useState('');
  const [manualCopy, setManualCopy] = useState(false);
  const shareBps = index !== null ? vault.beneficiaries[index].shareBps : undefined;
  const { title, summary, url, text, schedule, vaultNetwork } = beneficiaryHandoff(window.location, {
    id: vault.id,
    contractAddress: vault.contractAddress,
    releaseVersion: vault.releaseVersion,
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
      <div className="card-heading"><h2 id={headingId}>Beneficiary card</h2>
        <svg className="handoff-seal" width="46" height="38" viewBox="0 0 46 38" fill="none" aria-hidden="true" focusable="false">
          <path d="M4 19h7m24 0h7M23 2v4m0 26v4" stroke="currentColor"/>
          <circle cx="23" cy="19" r="13.5" stroke="currentColor" strokeDasharray="1 3.25"/>
          <path d="m23 9 10 10-10 10-10-10z" stroke="currentColor"/><path d="m23 15 4 4-4 4-4-4z" fill="currentColor"/>
        </svg></div>
      <div className="card-id">
        <div><span>Vault number</span><strong className="break-anywhere">#{String(vault.id)}</strong></div>
        {index !== null && <div><span>Person {index + 1} · Share</span><strong>{percent(shareBps)}</strong></div>}
      </div>
      <FactList items={[[ 'Vault network', vaultNetwork ], ...schedule]}/>
    </div>
    <div className="card-tools">
      <div className="button-row card-buttons">
        <Button icon="copy" onClick={() => copyDetails('Beneficiary details copied.')}>Copy details</Button>
        <Button icon="send" variant="primary" onClick={shareSummary}>Share summary</Button>
      </div>
      <p className="microcopy">Share the vault link and instructions. Send passphrases or recovery shares separately, in private.</p>
      <div className="share-feedback" role="status">{notice}</div>
      {manualCopy ? <textarea rows={8} className="copy-details" readOnly aria-label="Shareable summary" value={text} onFocus={event => event.currentTarget.select()}/>
        : <Disclosure title="Preview summary" className="disclosure--compact card-preview"><pre>{summary}</pre><a className="receipt-link" href={url}>Open Claim <Icon name="upRight" size={15}/></a></Disclosure>}
    </div>
  </section>;
}
