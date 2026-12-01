import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const DEFAULT_CHAT_ID = process.env.TELEGRAM_CHAT_ID || '';
const APP_URL = (process.env.APP_URL || 'http://127.0.0.1:5173').replace(/\/+$/, '');
const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS || 60_000);
const WARNING_THRESHOLD = Number(process.env.WARNING_THRESHOLD || 0.8);

const VAULTS_FILE = path.join(__dirname, 'vaults.json');
const EXAMPLE_VAULTS_FILE = path.join(__dirname, 'vaults.example.json');
const STATE_FILE = path.join(__dirname, 'state.json');

function loadJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    console.error(`[alerts] Failed reading ${filePath}:`, err.message);
    return fallback;
  }
}

function saveJson(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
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

async function sendTelegramAlert(chatId, text) {
  if (!BOT_TOKEN || !chatId) return { skipped: true, reason: 'missing_telegram_config' };
  const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      disable_web_page_preview: true,
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.ok) {
    throw new Error(`Telegram API error (${res.status}): ${JSON.stringify(body)}`);
  }
  return { ok: true };
}

async function syncTelegramSubscribers(vaults, state) {
  if (!BOT_TOKEN) return vaults;
  const offset = Number(state.tgUpdateOffset || 0);
  const url = `https://api.telegram.org/bot${BOT_TOKEN}/getUpdates?offset=${offset}&timeout=5`;
  const res = await fetch(url);
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.ok || !Array.isArray(body.result)) return vaults;

  let changed = false;
  let maxUpdateId = offset - 1;

  for (const upd of body.result) {
    if (typeof upd.update_id === 'number' && upd.update_id > maxUpdateId) {
      maxUpdateId = upd.update_id;
    }
    const msg = upd.message;
    const chatId = msg?.chat?.id ? String(msg.chat.id) : '';
    const text = typeof msg?.text === 'string' ? msg.text.trim() : '';
    if (!chatId || !text.startsWith('/start')) continue;

    const parts = text.split(/\s+/);
    const payload = parts[1] || '';
    const match = /^vault_(.+)$/.exec(payload);
    if (!match) {
      await sendTelegramAlert(
        chatId,
        `Your Telegram Chat ID is ${chatId}. Open your vault in OmniKey and tap "Connect on Telegram" to link a specific vault automatically.`
      ).catch(() => {});
      continue;
    }

    const targetVaultId = match[1];
    const existingVault = vaults.find((v) => String(v.id) === String(targetVaultId));
    if (existingVault) {
      if (String(existingVault.telegramChatId || '') !== chatId) {
        existingVault.telegramChatId = chatId;
        changed = true;
      }
    } else {
      vaults.push({
        id: targetVaultId,
        label: `Vault #${targetVaultId}`,
        intervalSeconds: 2592000,
        lastCheckInUnix: Math.floor(Date.now() / 1000),
        telegramChatId: chatId,
      });
      changed = true;
    }

    await sendTelegramAlert(
      chatId,
      `OmniKey linked: you will get a reminder here at the 80% mark for Vault #${targetVaultId} (Chat ID: ${chatId}).`
    ).catch(() => {});
  }

  if (maxUpdateId >= offset) {
    state.tgUpdateOffset = maxUpdateId + 1;
    saveJson(STATE_FILE, state);
  }
  if (changed) {
    saveJson(VAULTS_FILE, vaults);
    console.log(`[alerts] Synced Telegram subscribers into ${VAULTS_FILE}`);
  }
  return vaults;
}

function computeProgress(vault, nowSec) {
  const interval = Number(vault.intervalSeconds || 0);
  const lastCheckIn = Number(vault.lastCheckInUnix || 0);
  if (interval <= 0 || lastCheckIn <= 0) {
    return { ratio: 0, remainingSec: 0, dueAtUnix: 0 };
  }
  const elapsed = Math.max(0, nowSec - lastCheckIn);
  const ratio = elapsed / interval;
  const dueAtUnix = lastCheckIn + interval;
  const remainingSec = Math.max(0, dueAtUnix - nowSec);
  return { ratio, remainingSec, dueAtUnix };
}

async function evaluateVault(vault, state, { force = false } = {}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const { ratio, remainingSec, dueAtUnix } = computeProgress(vault, nowSec);
  const vaultId = String(vault.id);
  const cycleKey = `${vaultId}:${Number(vault.lastCheckInUnix || 0)}`;
  const pct = Math.floor(ratio * 100);

  if (!force && ratio < WARNING_THRESHOLD) return;
  if (!force && state.sentCycles?.[cycleKey]) return;

  const label = vault.label ? `${vault.label} (#${vaultId})` : `Vault #${vaultId}`;
  const vaultLink = `${APP_URL}/?view=vault&id=${encodeURIComponent(vaultId)}`;
  const remainingText = formatRemaining(remainingSec);
  const dueIso = dueAtUnix ? new Date(dueAtUnix * 1000).toISOString() : 'N/A';

  const messageText = [
    `OmniKey Check-In Reminder (${pct}% of check-in window used)`,
    `Vault: ${label}`,
    `Time left before window closes: ${remainingText}`,
    `Check-in due (UTC): ${dueIso}`,
    `Check in now: ${vaultLink}`,
  ].join('\n');

  const chatId = vault.telegramChatId || DEFAULT_CHAT_ID;
  const tgResult = await sendTelegramAlert(chatId, messageText);

  if (tgResult?.ok) {
    console.log(`[alerts] Telegram reminder sent for ${label}`);
    if (!force) {
      state.sentCycles = state.sentCycles || {};
      state.sentCycles[cycleKey] = { sentAt: new Date().toISOString(), pct };
      saveJson(STATE_FILE, state);
    }
  } else {
    console.log(`[alerts] Skipped ${label} (${tgResult?.reason || 'no chatId'})`);
  }
}

async function runOnce({ force = false, syncOnly = false } = {}) {
  const sourcePath = fs.existsSync(VAULTS_FILE) ? VAULTS_FILE : EXAMPLE_VAULTS_FILE;
  let vaults = loadJson(sourcePath, []);
  const state = loadJson(STATE_FILE, { sentCycles: {}, tgUpdateOffset: 0 });

  if (!Array.isArray(vaults)) vaults = [];
  vaults = await syncTelegramSubscribers(vaults, state);

  if (syncOnly) return;
  if (vaults.length === 0) {
    console.log('[alerts] No vaults configured yet.');
    return;
  }

  for (const vault of vaults) {
    await evaluateVault(vault, state, { force });
  }
}

const args = new Set(process.argv.slice(2));
const isTest = args.has('--test');
const isSync = args.has('--sync-tg');
const isOnce = args.has('--once') || isTest || isSync;

if (isOnce) {
  await runOnce({ force: isTest, syncOnly: isSync });
} else {
  console.log(`[alerts] Watching vaults every ${POLL_INTERVAL_MS}ms at ${Math.round(WARNING_THRESHOLD * 100)}%...`);
  await runOnce({ force: false, syncOnly: false });
  setInterval(() => {
    void runOnce({ force: false, syncOnly: false });
  }, POLL_INTERVAL_MS);
}
