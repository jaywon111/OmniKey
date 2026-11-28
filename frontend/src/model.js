import { formatEther, getAddress, parseEther, ZeroAddress } from 'ethers';

export const DAY = 86_400;
export const MAX_BENEFICIARIES = 20;
export const BPS = 10_000;
export const VAULT_STATUSES = ['Active', 'Warning recorded', 'Release started', 'Distributed', 'Closed'];

export class UserInputError extends Error {}

const uintMax = (1n << 256n) - 1n;
const units = { days: DAY, hours: 3600, minutes: 60, seconds: 1 };

export const STANDARD_TIMING = { interval: '30', intervalUnit: 'days', grace: '7', graceUnit: 'days' };
export const QUICK_TIMING = { interval: '60', intervalUnit: 'seconds', grace: '30', graceUnit: 'seconds' };

export function parseId(value, label = 'vault number') {
  const text = String(value).trim();
  if (!/^\d{1,78}$/.test(text) || BigInt(text) < 1n || BigInt(text) > uintMax) {
    throw new Error(`Enter a valid ${label}, using digits only.`);
  }
  return BigInt(text);
}

export function durationField(seconds) {
  for (const [unit, scale] of Object.entries(units)) {
    if (seconds && seconds % scale === 0) return [String(seconds / scale), unit];
  }
  return [String(seconds), 'seconds'];
}

export function durationSeconds(value, unit) {
  const text = String(value).trim();
  if (!/^\d{1,10}$/.test(text) || !Object.hasOwn(units, unit)) return NaN;
  return Number(text) * units[unit];
}

export function validateTiming(timing) {
  const interval = durationSeconds(timing.interval, timing.intervalUnit);
  const grace = durationSeconds(timing.grace, timing.graceUnit);
  if (!Number.isSafeInteger(interval) || interval < 60 || interval > 3650 * DAY) {
    throw new Error('Set a check-in interval from 60 seconds to 3,650 days. Use whole numbers.');
  }
  if (!Number.isSafeInteger(grace) || grace < 0 || grace > 365 * DAY) {
    throw new Error('Set a grace buffer from zero to 365 days. Use whole numbers.');
  }
  return { interval, grace };
}

export function parsePercent(value) {
  const text = String(value).trim();
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(text)) return null;
  const [whole, decimal = ''] = text.split('.');
  const bps = Number(whole) * 100 + Number(decimal.padEnd(2, '0'));
  return bps <= BPS ? bps : null;
}

export function percent(bps) {
  return `${bps / 100}%`;
}

export function walletAddress(value, label = 'wallet address') {
  try {
    const address = getAddress(String(value).trim());
    if (address !== ZeroAddress) return address;
  } catch { /* show a plain field error */ }
  throw new Error(`Enter a valid ${label}.`);
}

export function validateBeneficiaries(rows) {
  if (!rows.length || rows.length > MAX_BENEFICIARIES) throw new Error('Add between 1 and 20 beneficiaries.');
  const accounts = rows.map((row, i) => walletAddress(row.account, `wallet address for person ${i + 1}`));
  const shares = rows.map((row) => parsePercent(row.share));
  if (shares.some((share) => !share)) throw new Error('Give each person a share above 0%, with at most two decimal places.');
  if (shares.reduce((sum, share) => sum + share, 0) !== BPS) throw new Error('Beneficiary shares must add up to exactly 100%.');
  return { accounts, shares };
}

export function parseEth(value) {
  const text = String(value).trim();
  if (!text) return 0n;
  if (/^(?:\d{1,78}(?:\.\d{0,18})?|\.\d{1,18})$/.test(text)) {
    try {
      const wei = parseEther(text);
      if (wei <= uintMax) return wei;
    } catch { /* Replace numeric parser details with the field error below. */ }
  }
  throw new Error('Enter a valid ETH amount with up to 18 decimal places.');
}

export function ethText(wei) {
  return formatEther(wei).replace(/\.0$/, '');
}

export function horizon(lastActiveAt, interval, grace) {
  return {
    active: lastActiveAt,
    warning: lastActiveAt + Math.ceil((interval * 80) / 100),
    grace: lastActiveAt + interval,
    eligible: lastActiveAt + interval + grace,
  };
}

export function phaseAt(timestamps, time) {
  if (time >= timestamps.eligible) return 'eligible';
  if (time >= timestamps.grace) return 'grace';
  if (time >= timestamps.warning) return 'warning';
  return 'active';
}

export function payouts(total, shares) {
  const amounts = shares.map((share) => (total * BigInt(share)) / BigInt(BPS));
  return { amounts, remainder: total - amounts.reduce((sum, amount) => sum + amount, 0n) };
}

export function dateTime(seconds) {
  return new Intl.DateTimeFormat('en', {
    dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC',
  }).format(seconds * 1000) + ' UTC';
}

export function machineTime(seconds) {
  return new Date(seconds * 1000).toISOString();
}

export function durationText(value, maxParts = 2) {
  let seconds = Math.max(0, Math.floor(value));
  const parts = [];
  for (const [unit, scale] of Object.entries(units)) {
    const count = Math.floor(seconds / scale);
    seconds -= count * scale;
    if (count) parts.push(`${count} ${count === 1 ? unit.slice(0, -1) : unit}`);
  }
  return parts.slice(0, maxParts).join(' ') || '0 seconds';
}

export function isTerminal(vault) {
  return vault.status === 3 || vault.status === 4;
}

export const VIEWS = ['vault', 'setup', 'beneficiary'];

export function readRoute(location) {
  const params = new URLSearchParams(location.search);
  const view = params.get('view');
  let id = '', ticket = '';
  try { id = parseId(params.get('vault') ?? '').toString(); } catch { /* no vault selected */ }
  try { ticket = parseId(params.get('ticket') ?? '', 'ticket number').toString(); } catch { /* optional */ }
  const personText = params.get('person');
  const person = personText !== null && /^\d{1,2}$/.test(personText) && Number(personText) < MAX_BENEFICIARIES
    ? Number(personText) : null;
  // Old simulator links still land on a timeline, now alongside the plan.
  const current = VIEWS.includes(view) ? view : view === 'simulator' && !id ? 'setup' : 'vault';
  const contractAddress = params.get('contract');
  return { view: current, id, person, ticket, ...(contractAddress ? { contractAddress } : {}) };
}

export function routeUrl(location, { view = 'vault', id = '', person = null, ticket = '', contractAddress = '' }) {
  const url = new URL(location.origin);
  url.pathname = location.pathname;
  if (view !== 'vault') url.searchParams.set('view', view);
  if (id) {
    url.searchParams.set('vault', id);
    if (contractAddress) url.searchParams.set('contract', contractAddress);
  }
  if (view === 'beneficiary' && id) {
    if (person !== null) url.searchParams.set('person', String(person));
    if (ticket) url.searchParams.set('ticket', String(ticket));
  }
  return url.toString();
}
