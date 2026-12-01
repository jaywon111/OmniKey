import { horizon, phaseAt } from './model.js';

// A second hand between reads is useful. An indefinitely extrapolated block isn't.
export const MAX_SAMPLE_AGE = 45;

/** @param {number} seconds */
export function clockDigits(seconds) {
  const n = Math.max(0, Math.floor(seconds));
  return [Math.floor(n / 86400), Math.floor(n / 3600) % 24, Math.floor(n / 60) % 60, n % 60]
    .map(value => String(value).padStart(2, '0'));
}

/** Read-only clock face. No value from this model can authorize a transaction.
 * @param {{blockTime:number, lastActiveAt:number, intervalSeconds:number, graceSeconds:number, status:number, retryAt?:number}} vault
 * @param {{kind:string, warningRecorded:boolean}} release
 * @param {number} [age] Seconds since observing this Base timestamp (monotonic, not the device's calendar).
 * @param {boolean} [readFailed]
 */
export function clockReading(vault, release, age = 0, readFailed = false) {
  const times = horizon(vault.lastActiveAt, vault.intervalSeconds, vault.graceSeconds);
  const schedule = phaseAt(times, vault.blockTime);
  /** @type {'active'|'warning'|'grace'|'eligible'|'pending'|'triggered'|'distributed'|'closed'} */
  let phase = schedule;
  if (release.kind === 'closed' || release.kind === 'distributed') phase = release.kind;
  else if (release.kind === 'triggered') phase = 'triggered';
  else if (release.kind === 'pending') phase = 'pending';
  else if (release.warningRecorded && schedule === 'active') phase = 'warning';
  const phaseLabel = {
    active: 'Active', warning: 'Warning · 80%', grace: 'Grace buffer', eligible: release.kind === 'unavailable' ? 'Window ended' : 'Release eligible',
    pending: 'Release requested', triggered: 'Settlement started', distributed: 'Funds released', closed: 'Closed',
  }[phase];
  const terminal = phase === 'closed' || phase === 'distributed';
  const paused = !terminal && (readFailed || age >= MAX_SAMPLE_AGE);
  const now = vault.blockTime + (paused || terminal ? 0 : Math.max(0, Math.floor(age)));
  const deadline = phase === 'active' || phase === 'warning' ? times.grace : phase === 'grace' ? times.eligible : null;
  const seconds = deadline === null ? null : Math.max(0, deadline - now);
  const caption = {
    active: 'Until check-in is due', warning: 'Until check-in is due', grace: 'Left in the grace buffer',
    eligible: release.kind === 'unavailable' ? 'Check-in window and grace buffer have ended' : 'The grace buffer has ended',
    pending: 'Waiting for a payout on Base', triggered: 'Waiting for a payout on Base',
    distributed: 'Payout confirmed on Base', closed: 'Closed by the owner',
  }[phase];
  // Let the second hand reach a boundary, not cross into an unconfirmed stage.
  const handTime = Math.min(now, phase === 'active' ? times.warning : deadline ?? times.eligible);
  return { phase, phaseLabel, caption, seconds, paused, terminal, boundary: seconds === 0,
    progress: Math.min(1, Math.max(0, (handTime - times.active) / (vault.intervalSeconds + vault.graceSeconds))),
  };
}
