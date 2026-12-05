import { redisCmd } from './_redis.js';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const CRON_SECRET = process.env.CRON_SECRET || '';
const RPC_URL = process.env.BASE_SEPOLIA_RPC_URL || 'https://sepolia.base.org';
const VAULT_ADDRESS = (process.env.VAULT_CONTRACT_ADDRESS || "0x0F6776A36F7040c9ecc7C0A9602Bc4aE9F0D4977").trim();
const APP_URL = (process.env.APP_URL || 'https://omnikey-ten.vercel.app').replace(/\/+$/, '');
const WARNING_THRESHOLD = Number(process.env.WARNING_THRESHOLD || 0.8);
const VAULT_GETTER_SELECTOR = (process.env.VAULT_GETTER_SELECTOR || '0xa622ee7c').replace(/^0x/, '');

function encodeUint256Hex(id) {
  return BigInt(id).toString(16).padStart(64, '0');
}

function decodeWords(hexData) {
  const clean = String(hexData || '').replace(/^0x/, '');
  const words = [];
  for (let i = 0; i + 64 <= clean.length; i += 64) {
    words.push(BigInt('0x' + clean.slice(i, i + 64)));
  }
  return words;
}

async function fetchVaultTiming(vaultId) {
  const callData = `0x${VAULT_GETTER_SELECTOR}${encodeUint256Hex(vaultId)}`;
  const res = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'eth_call',
      params: [{ to: VAULT_ADDRESS, data: callData }, 'latest'],
    }),
  });
  const body = await res.json();
  if (body.error) {
    throw new Error(`RPC error for vault ${vaultId}: ${body.error.message}`);
  }
  const words = decodeWords(body.result);
  if (words.length < 4) {
    throw new Error(`Unexpected vaults(${vaultId}) return length: ${words.length}`);
  }

  // VaultConfig tuple static slots:
  // [0] owner, [1] intervalSeconds, [2] graceSeconds, [3] lastActiveAt, [4] passphraseHash, [5] encryptedNote offset...
  const intervalSeconds = Number(words[1]);
  const graceSeconds = Number(words[2] || 0);
  const lastActiveAt = Number(words[3] || 0);

  return { intervalSeconds, graceSeconds, lastActiveAt };
}

function formatRemaining(seconds) {
  const safe = Math.max(0, Math.floor(seconds));
  const days = Math.floor(safe / 86400);
  const hours = Math.floor((safe % 86400) / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

async function sendTelegram(chatId, text) {
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      disable_web_page_preview: true,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error(`Telegram sendMessage failed: ${JSON.stringify(data)}`);
  }
}

export default async function handler(req, res) {
  if (CRON_SECRET) {
    const auth = req.headers.authorization || '';
    if (auth !== `Bearer ${CRON_SECRET}`) {
      return res.status(401).json({ ok: false, error: 'Unauthorized' });
    }
  }

  try {
    const vaultIds = (await redisCmd('SMEMBERS', 'omnikey:tracked_vaults')) || [];
    const nowSec = Math.floor(Date.now() / 1000);
    const summary = [];

    for (const vaultId of vaultIds) {
      try {
      const chats = (await redisCmd('SMEMBERS', `omnikey:vault:${vaultId}:chats`)) || [];
      if (!chats.length) continue;

      const { intervalSeconds, lastActiveAt } = await fetchVaultTiming(vaultId);
      if (intervalSeconds <= 0 || lastActiveAt <= 0) {
        summary.push({ vaultId, skipped: true, reason: 'uninitialized_or_inactive' });
        continue;
      }

      const elapsed = Math.max(0, nowSec - lastActiveAt);
      const ratio = elapsed / intervalSeconds;
      if (ratio < WARNING_THRESHOLD) {
        summary.push({ vaultId, pct: Math.floor(ratio * 100), sent: false });
        continue;
      }

      const cycleSentKey = `omnikey:sent:${vaultId}:${lastActiveAt}`;
      const alreadySent = await redisCmd('GET', cycleSentKey);
      if (alreadySent) {
        summary.push({ vaultId, pct: Math.floor(ratio * 100), sent: false, reason: 'already_notified' });
        continue;
      }

      const remainingSec = Math.max(0, lastActiveAt + intervalSeconds - nowSec);
      const pct = Math.floor(ratio * 100);
      const vaultLink = `${APP_URL}/?view=vault&id=${encodeURIComponent(vaultId)}`;

      const text = [
        `OmniKey Check-In Reminder (${pct}% of your check-in window has passed)`,
        `Vault: #${vaultId}`,
        `Time remaining to check in: ${formatRemaining(remainingSec)}`,
        `Check in now: ${vaultLink}`,
      ].join('\n');

      for (const chatId of chats) {
        await sendTelegram(chatId, text);
      }

      await redisCmd('SET', cycleSentKey, '1', 'EX', String(intervalSeconds + 604800));
      summary.push({ vaultId, pct, sent: true, recipients: chats.length });
      } catch (vaultErr) {
        summary.push({ vaultId, skipped: true, error: vaultErr?.message || 'vault check failed' });
      }
    }

    return res.status(200).json({ ok: true, checked: vaultIds.length, summary });
  } catch (err) {
    console.error('[check-alerts] error:', err);
    return res.status(500).json({ ok: false, error: err.message });
  }
}
