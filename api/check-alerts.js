import deployment from '../deployments-v1.json' with { type: 'json' };
import { redisCmd } from './_redis.js';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const CRON_SECRET = process.env.CRON_SECRET || '';
const RPC_URL = process.env.BASE_SEPOLIA_RPC_URL || 'https://sepolia.base.org';
const VAULT_ADDRESS = deployment.baseSepolia.vaultAddress;
const APP_URL = (process.env.APP_URL || 'https://omnikey-ten.vercel.app').replace(/\/+$/, '');
const WARNING_THRESHOLD = Number(process.env.WARNING_THRESHOLD || 0.8);
const REQUEST_TIMEOUT_MS = 5000;
const MAX_UINT256 = (1n << 256n) - 1n;
// solc evm.methodIdentifiers for OmniLegacyVault.getVaultSummary(uint256).
const GET_VAULT_SUMMARY_SELECTOR = '0xdfeb7092';
const WARNING_STATUS = 1n;
const CLOSED_STATUS = 4n;

function encodeVaultId(vaultId) {
  if (typeof vaultId !== 'string' || !vaultId || vaultId.length > 78 || /[^0-9]/.test(vaultId)) {
    throw new Error('Invalid vault ID');
  }
  const id = BigInt(vaultId);
  if (id === 0n || id > MAX_UINT256) throw new Error('Invalid vault ID');
  return id.toString(16).padStart(64, '0');
}

function decodeVaultTiming(result) {
  if (typeof result !== 'string' || result.length !== 514 || !/^0x[0-9a-f]{512}$/i.test(result)) {
    throw new Error('Invalid getVaultSummary result');
  }
  // Eight static ABI words: owner, interval, grace, last activity, sweep flag,
  // VaultStatus, ETH escrowed, and beneficiary count.
  const [owner, interval, grace, lastActive, sweepFlag, status] = result.slice(2)
    .match(/.{64}/g).map((word) => BigInt(`0x${word}`));
  const intervalSeconds = Number(interval);
  const lastActiveAt = Number(lastActive);
  if ((owner >> 160n) !== 0n || (grace >> 64n) !== 0n || sweepFlag > 1n || status > CLOSED_STATUS ||
      !Number.isSafeInteger(intervalSeconds) || !Number.isSafeInteger(lastActiveAt)) {
    throw new Error('Invalid getVaultSummary fields');
  }
  return { intervalSeconds, lastActiveAt, status };
}

async function fetchVaultTiming(encodedVaultId) {
  const res = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'eth_call',
      params: [{ to: VAULT_ADDRESS, data: `${GET_VAULT_SUMMARY_SELECTOR}${encodedVaultId}` }, 'latest'],
    }),
  });
  if (!res.ok) throw new Error(`Vault RPC HTTP ${res.status}`);
  const body = await res.json();
  if (body?.error) throw new Error('Vault RPC eth_call failed');
  return decodeVaultTiming(body?.result);
}

async function redisMembers(key) {
  const members = await redisCmd('SMEMBERS', key);
  if (!Array.isArray(members)) throw new Error('Invalid Redis set response');
  return members;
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
  if (!BOT_TOKEN) throw new Error('Missing TELEGRAM_BOT_TOKEN');
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    body: JSON.stringify({
      chat_id: chatId,
      text,
      disable_web_page_preview: true,
    }),
  });
  if (!res.ok) throw new Error(`Telegram sendMessage HTTP ${res.status}`);
  const data = await res.json();
  if (data?.ok !== true) throw new Error('Telegram sendMessage failed');
}

export default async function handler(req, res) {
  if (CRON_SECRET && req.headers?.authorization !== `Bearer ${CRON_SECRET}`) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }

  let vaultIds;
  try {
    vaultIds = await redisMembers('omnikey:tracked_vaults');
  } catch (err) {
    console.error('[check-alerts] could not load tracked vaults:', err);
    return res.status(200).json({ ok: false, checked: 0, summary: [], error: 'Could not load tracked vaults' });
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const summary = [];

  for (const vaultId of vaultIds) {
    try {
      const encodedVaultId = encodeVaultId(vaultId);
      const chats = await redisMembers(`omnikey:vault:${vaultId}:chats`);
      if (!chats.length) continue;

      const { intervalSeconds, lastActiveAt, status } = await fetchVaultTiming(encodedVaultId);
      // Only Active (0) and Warning80 (1) are eligible for check-in reminders.
      if (status > WARNING_STATUS || intervalSeconds <= 0 || lastActiveAt <= 0) {
        summary.push({ vaultId, skipped: true, reason: 'uninitialized_or_inactive' });
        continue;
      }

      const elapsed = Math.max(0, nowSec - lastActiveAt);
      const ratio = elapsed / intervalSeconds;
      const pct = Math.floor(ratio * 100);
      if (ratio < WARNING_THRESHOLD) {
        summary.push({ vaultId, pct, sent: false });
        continue;
      }

      const cycleSentKey = `omnikey:sent:${vaultId}:${lastActiveAt}`;
      const alreadySent = await redisCmd('GET', cycleSentKey);
      if (alreadySent) {
        summary.push({ vaultId, pct, sent: false, reason: 'already_notified' });
        continue;
      }

      const remainingSec = Math.max(0, lastActiveAt + intervalSeconds - nowSec);
      const vaultLink = `${APP_URL}/?vault=${encodeURIComponent(vaultId)}&contract=${encodeURIComponent(VAULT_ADDRESS)}`;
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
    } catch (err) {
      summary.push({ vaultId, skipped: true, error: err?.message || 'vault check failed' });
    }
  }

  return res.status(200).json({ ok: true, checked: vaultIds.length, summary });
}
