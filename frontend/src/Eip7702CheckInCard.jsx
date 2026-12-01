import React, { useState } from 'react';
import { CHAINS } from './config';
import { sendDelegatedCheckInTx } from './eip7702-checkin';

export default function Eip7702CheckInCard({ vault, account }) {
  const [delegateAddress, setDelegateAddress] = useState('');
  const [recipient, setRecipient] = useState('');
  const [amountEth, setAmountEth] = useState('0');
  const [busy, setBusy] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [errorText, setErrorText] = useState('');

  if (!vault) return null;

  const handleSendAndCheckIn = async (e) => {
    e.preventDefault();
    setErrorText('');
    setStatusText('');

    if (!account) {
      setErrorText('Connect your wallet first to use EIP-7702 bundled check-in.');
      return;
    }

    setBusy(true);
    try {
      const txHash = await sendDelegatedCheckInTx({
        ethereum: globalThis.window?.ethereum,
        fromAddress: account,
        delegateAddress: delegateAddress.trim(),
        vaultAddress: vault.contractAddress || CHAINS.baseSepolia.vaultAddress,
        vaultId: vault.id,
        target: recipient.trim(),
        valueEth: amountEth.trim() || '0',
        chainIdHex: CHAINS.baseSepolia.hexChainId,
      });
      setStatusText(`Bundled transaction sent: ${txHash}`);
    } catch (err) {
      setErrorText(err?.shortMessage || err?.message || 'Could not complete EIP-7702 check-in.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="ok-glass plan-summary" aria-label="Auto-Check-In (EIP-7702)">
      <h3>Auto-Check-In (EIP-7702)</h3>
      <p className="page-description">
        Keep your existing address and bundle an action on Base Sepolia with a vault check-in (<code>ping</code>).
        Sending ETH directly from a basic wallet screen outside this smart flow will not reset your timer automatically.
      </p>
      <form onSubmit={handleSendAndCheckIn} className="stack-gap">
        <label className="field">
          <span>HeartbeatDelegate contract address (Base Sepolia)</span>
          <input
            type="text"
            placeholder="0x..."
            value={delegateAddress}
            onChange={(e) => setDelegateAddress(e.target.value)}
            autoComplete="off"
          />
        </label>
        <label className="field">
          <span>Target / recipient address</span>
          <input
            type="text"
            placeholder="0x..."
            value={recipient}
            onChange={(e) => setRecipient(e.target.value)}
            autoComplete="off"
          />
        </label>
        <label className="field">
          <span>ETH value (optional)</span>
          <input
            type="text"
            inputMode="decimal"
            placeholder="0"
            value={amountEth}
            onChange={(e) => setAmountEth(e.target.value)}
          />
        </label>
        <button type="submit" className="button primary" disabled={busy}>
          {busy ? 'Sending bundled check-in…' : 'Send & Auto-Check-In'}
        </button>
      </form>
      {statusText && <p className="desk-helper">{statusText}</p>}
      {errorText && <p className="desk-helper" role="alert">{errorText}</p>}
    </section>
  );
}
