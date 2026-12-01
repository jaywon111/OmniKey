const STORAGE_KEY = 'omnikey.alertPrefs.v1';

export function loadAlertPrefs() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveVaultAlertPref(vaultKey, pref) {
  const current = loadAlertPrefs();
  const next = {
    ...current,
    [String(vaultKey || 'default')]: {
      telegramChatId: String(pref?.telegramChatId || '').trim(),
      email: String(pref?.email || '').trim(),
      updatedAt: new Date().toISOString(),
    },
  };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
  return next;
}

export function buildTelegramDeepLink(botUsername, vaultId) {
  const cleanBot = String(botUsername || '').replace(/^@/, '').trim();
  if (!cleanBot) return '';
  const payload = vaultId ? `vault_${encodeURIComponent(String(vaultId))}` : 'checkin';
  return `https://t.me/${cleanBot}?start=${payload}`;
}
