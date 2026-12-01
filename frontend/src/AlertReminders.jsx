import React, { useEffect, useMemo, useState } from 'react';
import { loadAlertPrefs, saveVaultAlertPref, buildTelegramDeepLink } from './alertPrefs.js';

const BOT_USERNAME =
  (import.meta?.env?.VITE_TELEGRAM_BOT_USERNAME || 'Omnikey_alerts_bot').replace(/^@/, '').trim();

function formatDays(seconds) {
  const sec = Math.max(0, Number(seconds) || 0);
  if (sec === 0) return '0 days';
  const days = sec / 86400;
  if (Number.isInteger(days)) return `${days} ${days === 1 ? 'day' : 'days'}`;
  const rounded = Math.round(days * 10) / 10;
  return `${rounded} days`;
}

export default function AlertReminders({
  vaultId = '1',
  intervalSeconds = 2592000,
  graceSeconds = 604800,
  lastCheckInUnix = 0,
}) {
  const vaultKey = String(vaultId || '1');
  const [prefsMap, setPrefsMap] = useState(() => loadAlertPrefs());
  const existing = prefsMap[vaultKey] || { telegramChatId: '' };

  const [chatId, setChatId] = useState(existing.telegramChatId || '');
  const [statusMsg, setStatusMsg] = useState('');

  useEffect(() => {
    const current = loadAlertPrefs()[vaultKey] || { telegramChatId: '' };
    setPrefsMap(loadAlertPrefs());
    setChatId(current.telegramChatId || '');
    setStatusMsg('');
  }, [vaultKey]);

  const schedule = useMemo(() => {
    const interval = Math.max(0, Number(intervalSeconds) || 0);
    const grace = Math.max(0, Number(graceSeconds) || 0);
    const warnAtSec = Math.floor(interval * 0.8);
    const releaseAtSec = interval + grace;
    return {
      windowText: formatDays(interval),
      warnText: formatDays(warnAtSec),
      graceText: formatDays(grace),
      releaseText: formatDays(releaseAtSec),
    };
  }, [intervalSeconds, graceSeconds]);

  const botLink = useMemo(
    () => buildTelegramDeepLink(BOT_USERNAME, vaultKey),
    [vaultKey]
  );

  const watcherSnippet = useMemo(() => {
    const entry = {
      id: vaultKey,
      label: `Vault #${vaultKey}`,
      intervalSeconds: Number(intervalSeconds) || 2592000,
      lastCheckInUnix: Number(lastCheckInUnix) || Math.floor(Date.now() / 1000),
      telegramChatId: chatId.trim(),
    };
    return JSON.stringify([entry], null, 2);
  }, [vaultKey, intervalSeconds, lastCheckInUnix, chatId]);

  function handleSave(event) {
    event.preventDefault();
    const updated = saveVaultAlertPref(vaultKey, {
      telegramChatId: chatId,
      email: '',
    });
    setPrefsMap(updated);
    setStatusMsg('Saved Telegram reminder for this vault.');
  }

  async function handleCopyConfig() {
    try {
      await navigator.clipboard.writeText(watcherSnippet);
      setStatusMsg('Copied vault entry for alerts/vaults.json.');
    } catch {
      setStatusMsg('Copy the JSON block below into alerts/vaults.json.');
    }
  }

  return (
    <section className="ok-alert-panel ok-glass" aria-label="Check-in reminder">
      <div className="ok-alert-head">
        <div>
          <span className="ok-eyebrow">Check-In Reminder</span>
          <h3>Get a Telegram heads-up before time runs out</h3>
        </div>
        <span className="ok-alert-pill">Ping at {schedule.warnText}</span>
      </div>

      <p className="ok-alert-copy">
        Your check-in cycle is <strong>{schedule.windowText}</strong>. You will get a Telegram
        message at <strong>{schedule.warnText}</strong> (80% mark) so you have plenty of time to
        check in. If you miss the window and the <strong>{schedule.graceText}</strong> grace
        buffer, release can be requested at <strong>{schedule.releaseText}</strong>.
      </p>

      <div className="ok-alert-step">
        <p className="ok-alert-copy" style={{ margin: 0 }}>
          <strong>1-tap Telegram setup:</strong> Open <strong>@Omnikey_alerts_bot</strong> and tap{' '}
          <strong>Start</strong>—it automatically links your account to{' '}
          <strong>Vault #{vaultKey}</strong>, or paste a Chat ID manually below.
        </p>
        <a className="ok-btn-primary" href={botLink} target="_blank" rel="noreferrer">
          Connect on Telegram →
        </a>
      </div>

      <form className="ok-alert-form" onSubmit={handleSave}>
        <label className="ok-field">
          <span>Telegram Chat ID (optional if linked via bot)</span>
          <input
            type="text"
            inputMode="numeric"
            placeholder="e.g. 6875262333"
            value={chatId}
            onChange={(e) => setChatId(e.target.value)}
          />
        </label>

        <div className="ok-alert-actions">
          <button type="submit" className="ok-btn-primary">Save reminder</button>
          <button type="button" className="ok-btn-ghost" onClick={handleCopyConfig}>
            Copy watcher entry
          </button>
        </div>
      </form>

      {statusMsg && <p className="ok-alert-status" role="status">{statusMsg}</p>}

      <details className="ok-alert-details">
        <summary>Watcher JSON for alerts/vaults.json</summary>
        <pre className="ok-alert-code"><code>{watcherSnippet}</code></pre>
      </details>
    </section>
  );
}
