import React, { useMemo, useState } from 'react';

function formatThresholdDuration(seconds) {
  const sec = Math.max(0, Number(seconds) || 0);
  if (sec <= 0) return 'your configured check-in window';
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  if (days >= 1) {
    return hours > 0 ? `${days}d ${hours}h` : `${days} day${days === 1 ? '' : 's'}`;
  }
  if (hours >= 1) {
    return mins > 0 ? `${hours}h ${mins}m` : `${hours} hour${hours === 1 ? '' : 's'}`;
  }
  return `${Math.max(1, mins)} minute${mins === 1 ? '' : 's'}`;
}

export default function AlertReminders({
  vaultId,
  intervalSeconds = 0,
  graceSeconds = 0,
  chatId: initialChatId = '',
  onSave,
}) {
  const [expanded, setExpanded] = useState(false);
  const [chatId, setChatId] = useState(initialChatId);
  const [savedNotice, setSavedNotice] = useState('');

  if (!vaultId) return null;

  const warningAt = useMemo(
    () => formatThresholdDuration(Math.floor((Number(intervalSeconds) || 0) * 0.8)),
    [intervalSeconds]
  );
  const cycleLabel = useMemo(
    () => formatThresholdDuration(intervalSeconds),
    [intervalSeconds]
  );
  const graceLabel = useMemo(
    () => formatThresholdDuration(graceSeconds),
    [graceSeconds]
  );

  const botUrl = `https://t.me/Omnikey_alerts_bot?start=vault_${encodeURIComponent(vaultId)}`;

  async function handleSave(e) {
    e.preventDefault();
    const trimmed = String(chatId || '').trim();
    if (typeof onSave === 'function') {
      await onSave({ vaultId, chatId: trimmed });
    }
    setSavedNotice(
      trimmed
        ? `Saved Chat ID ${trimmed} for Vault #${vaultId}.`
        : `Updated reminder settings for Vault #${vaultId}.`
    );
  }

  return (
    <section className="ok-glass reminder-tuck" aria-label="Check-in reminder">
      <button
        type="button"
        className="reminder-tuck-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded(prev => !prev)}
      >
        <span className="reminder-tuck-main">
          <strong>Telegram Reminder · Vault #{vaultId}</strong>
          <small>
            {Number(intervalSeconds) > 0
              ? `Alerts at 80% (${warningAt} of ${cycleLabel})`
              : '80% window alert via @Omnikey_alerts_bot'}
          </small>
        </span>
        <span className="reminder-tuck-cta">{expanded ? 'Hide' : 'Set up'}</span>
      </button>

      {expanded && (
        <div className="reminder-tuck-body">
          <p className="reminder-copy">
            {Number(intervalSeconds) > 0 ? (
              <>
                Cycle is <strong>{cycleLabel}</strong>; heads-up triggers at <strong>{warningAt}</strong> (80%).
                {Number(graceSeconds) > 0 ? <> Grace buffer is <strong>{graceLabel}</strong>.</> : null}
              </>
            ) : (
              <>Automatic Telegram alert when 80% of this vault’s check-in window passes.</>
            )}
          </p>

          <div className="reminder-tg-box">
            <p>
              Tap below to open <strong>@Omnikey_alerts_bot</strong> and press <strong>Start</strong> to link Vault #{vaultId}.
            </p>
            <a
              className="ok-btn ok-btn-primary"
              href={botUrl}
              target="_blank"
              rel="noreferrer"
            >
              Connect on Telegram →
            </a>
          </div>

          <form onSubmit={handleSave} className="reminder-form">
            <label className="reminder-label" htmlFor="omnikey-tg-chat-id">
              Telegram Chat ID (optional if linked via bot)
            </label>
            <div className="reminder-row">
              <input
                id="omnikey-tg-chat-id"
                type="text"
                inputMode="numeric"
                placeholder="e.g. 6875262333"
                value={chatId}
                onChange={e => setChatId(e.target.value)}
              />
              <button type="submit" className="ok-btn ok-btn-strong">
                Save reminder
              </button>
            </div>
            {savedNotice && <p className="reminder-saved">{savedNotice}</p>}
          </form>
        </div>
      )}
    </section>
  );
}
