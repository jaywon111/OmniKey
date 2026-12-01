import React, { useMemo, useState } from 'react';

function shortDays(seconds, fallbackDays = 30) {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s <= 0) return `${fallbackDays}d`;
  const days = s / 86400;
  return Number.isInteger(days) ? `${days}d` : `${Math.round(days * 10) / 10}d`;
}

export default function VaultSharePass({
  vaultId = '1',
  networkLabel = 'Base Sepolia · Reactive Lasna',
  intervalSeconds = 2592000,
  graceSeconds = 604800,
  statusLabel = 'ACTIVE',
}) {
  const [copied, setCopied] = useState(false);
  const idStr = String(vaultId || '1');
  const windowShort = shortDays(intervalSeconds, 30);
  const graceShort = shortDays(graceSeconds, 7);

  const shareUrl = useMemo(() => {
    try {
      const u = new URL(window.location.href);
      u.searchParams.set('view', 'vault');
      u.searchParams.set('id', idStr);
      return u.toString();
    } catch {
      return `/?view=vault&id=${encodeURIComponent(idStr)}`;
    }
  }, [idStr]);

  async function handleCopyLink() {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  function handleDownloadPng() {
    const canvas = document.createElement('canvas');
    canvas.width = 1080;
    canvas.height = 640;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const bg = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
    bg.addColorStop(0, '#0a0f1c');
    bg.addColorStop(0.55, '#131d34');
    bg.addColorStop(1, '#261b2c');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const roseGlow = ctx.createRadialGradient(860, 140, 20, 860, 140, 420);
    roseGlow.addColorStop(0, 'rgba(224, 154, 164, 0.25)');
    roseGlow.addColorStop(1, 'rgba(224, 154, 164, 0)');
    ctx.fillStyle = roseGlow;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const blueGlow = ctx.createRadialGradient(220, 520, 20, 220, 520, 440);
    blueGlow.addColorStop(0, 'rgba(92, 134, 214, 0.22)');
    blueGlow.addColorStop(1, 'rgba(92, 134, 214, 0)');
    ctx.fillStyle = blueGlow;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
    for (let x = 64; x < canvas.width - 48; x += 28) {
      for (let y = 64; y < canvas.height - 48; y += 28) {
        ctx.beginPath();
        ctx.arc(x, y, 1.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.strokeStyle = 'rgba(226, 236, 255, 0.22)';
    ctx.lineWidth = 2;
    ctx.strokeRect(44, 44, canvas.width - 88, canvas.height - 88);

    ctx.fillStyle = 'rgba(235, 242, 255, 0.7)';
    ctx.font = '600 20px system-ui, -apple-system, sans-serif';
    ctx.fillText('OMNIKEY · LIVENESS VAULT PASS', 84, 104);

    ctx.fillStyle = '#a6e3c5';
    ctx.textAlign = 'right';
    ctx.fillText(String(statusLabel).toUpperCase(), canvas.width - 84, 104);
    ctx.textAlign = 'left';

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(84, 132);
    ctx.lineTo(canvas.width - 84, 132);
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 76px system-ui, -apple-system, sans-serif';
    ctx.fillText(`VAULT #${idStr}`, 84, 240);

    ctx.fillStyle = 'rgba(218, 228, 248, 0.76)';
    ctx.font = '400 26px system-ui, -apple-system, sans-serif';
    ctx.fillText(networkLabel, 84, 286);

    const metrics = [
      { label: 'CHECK-IN CYCLE', value: windowShort },
      { label: 'GRACE BUFFER', value: graceShort },
      { label: 'TELEGRAM PING', value: 'AT 80%' },
    ];
    metrics.forEach((m, idx) => {
      const x = 84 + idx * 305;
      ctx.fillStyle = 'rgba(200, 214, 240, 0.62)';
      ctx.font = '600 16px system-ui, -apple-system, sans-serif';
      ctx.fillText(m.label, x, 392);

      ctx.fillStyle = '#ffffff';
      ctx.font = '700 38px system-ui, -apple-system, sans-serif';
      ctx.fillText(m.value, x, 440);
    });

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.beginPath();
    ctx.moveTo(84, 496);
    ctx.lineTo(canvas.width - 84, 496);
    ctx.stroke();

    ctx.fillStyle = 'rgba(215, 226, 248, 0.65)';
    ctx.font = '500 20px system-ui, -apple-system, sans-serif';
    ctx.fillText(shareUrl, 84, 540);

    const a = document.createElement('a');
    a.download = `omnikey-vault-${idStr}-pass.png`;
    a.href = canvas.toDataURL('image/png');
    a.click();
  }

  return (
    <article className="ok-pass ok-glass" aria-label={`Vault ${idStr} pass`}>
      <div className="ok-pass__top">
        <span className="ok-eyebrow">OmniKey · Vault Pass</span>
        <span className="ok-pass__badge">{statusLabel}</span>
      </div>

      <div className="ok-pass__hero">
        <div className="ok-pass__id">Vault #{idStr}</div>
        <div className="ok-pass__net">{networkLabel}</div>
      </div>

      <dl className="ok-pass__stats">
        <div>
          <dt>Check-in cycle</dt>
          <dd>{windowShort}</dd>
        </div>
        <div>
          <dt>Grace buffer</dt>
          <dd>{graceShort}</dd>
        </div>
        <div>
          <dt>Reminder</dt>
          <dd>At 80%</dd>
        </div>
      </dl>

      <div className="ok-pass__footer">
        <span className="ok-pass__url" title={shareUrl}>{shareUrl}</span>
        <div className="ok-alert-actions" style={{ marginTop: 0 }}>
          <button type="button" className="ok-btn-primary" onClick={handleCopyLink}>
            {copied ? 'Link copied' : 'Copy share link'}
          </button>
          <button type="button" className="ok-btn-ghost" onClick={handleDownloadPng}>
            Save PNG pass
          </button>
        </div>
      </div>
    </article>
  );
}
