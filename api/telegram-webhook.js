import { redisCmd } from './_redis.js';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const WEBHOOK_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET || '';

async function sendTelegram(chatId, text) {
  if (!BOT_TOKEN || !chatId) return;
  await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      disable_web_page_preview: true,
    }),
  });
}


async function sendTelegramReply(chatId, text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || !chatId) return;
  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
  }).catch(() => {});
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  if (WEBHOOK_SECRET) {
    const headerSecret = req.headers['x-telegram-bot-api-secret-token'];
    if (headerSecret !== WEBHOOK_SECRET) {
      return res.status(401).json({ ok: false, error: 'Invalid webhook secret' });
    }
  }

  try {
    const update = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const msg = update.message;
    const chatId = msg?.chat?.id ? String(msg.chat.id) : '';
    const text = typeof msg?.text === 'string' ? msg.text.trim() : '';

    if (!chatId || !text.startsWith('/start')) {
      return res.status(200).json({ ok: true });
    }

    const payload = text.split(/\s+/)[1] || '';
    const match = /^vault_([a-zA-Z0-9_-]+)$/.exec(payload);

    if (!match) {
      await sendTelegram(
        chatId,
        `Your Telegram Chat ID is ${chatId}.\n\nOpen your vault in OmniKey and tap "Connect on Telegram" to automatically link reminders for that vault.`
      );
      return res.status(200).json({ ok: true, linked: false });
    }

    const vaultId = match[1];
    await redisCmd('SADD', `omnikey:vault:${vaultId}:chats`, chatId);
    await redisCmd('SADD', 'omnikey:tracked_vaults', vaultId);

    await sendTelegram(
      chatId,
      `OmniKey connected.\n\nYou will automatically receive a Telegram reminder when Vault #${vaultId} reaches 80% of its check-in window.`
    );

    return res.status(200).json({ ok: true, linked: true, vaultId });
  } catch (err) {
    console.error('[telegram-webhook] error:', err);
    return res.status(200).json({ ok: false, error: err.message });
  }
}
