import { vaultReleaseState } from './release.js';

/**
 * Projection of a confirmed readVault result. All times are seconds on Base,
 * never the browser clock or the preview slider.
 * @typedef {object} BaseRouteRead
 * @property {bigint} id
 * @property {string} contractAddress
 * @property {number} releaseVersion
 * @property {number} status
 * @property {number} blockTime
 * @property {number} lastActiveAt
 * @property {number} intervalSeconds
 * @property {number} graceSeconds
 * @property {boolean} settlementRequested
 * @property {number} [requestedAt]
 * @property {number} [retryAt]
 */

/**
 * A Lasna getter snapshot. `matchesDeployment` checks the origin, destination,
 * vault and callback recipient, not the schedule or delivery.
 * @typedef {object} WatcherRead
 * @property {bigint} id
 * @property {string} vaultContract
 * @property {number} blockTime
 * @property {boolean} matchesDeployment
 * @property {{active: boolean, settled: boolean, closed?: boolean,
 * intervalSeconds: bigint, graceSeconds: bigint, lastActiveAt: bigint,
 * warningDispatched?: boolean, timerVersion?: bigint,
 * lastRequestAt?: bigint, lastRequestVersion?: bigint}} monitored
 */

/**
 * `data` may be an earlier observation if a subsequent refresh fails.
 * @typedef {object} WatcherSnapshot
 * @property {'idle'|'loading'|'ready'|'error'} kind
 * @property {WatcherRead|null} data
 * @property {boolean} stale
 * @property {boolean} refreshing
 * @property {number} checkedAt Local milliseconds, for read freshness only.
 * @property {string} text App-authored error text for technical details.
 */

/**
 * @typedef {'requested'|'eligible'|'no-request'|'legacy'|'not-checked'|'checking'|
 * 'unavailable'|'stale'|'mismatch'|'inactive'|'lagging'|'different-schedule'|
 * 'watcher-closed'|'watcher-settled'|'warning-dispatched'|'request-seen'|
 * 'request-not-seen'|'tracking'|'distributed'|'closed'|'started'|'unconfirmed'} ObservationCode
 * @typedef {object} Observation
 * @property {ObservationCode} code An evidence/reason code, not a progress percentage.
 * @property {'quiet'|'recorded'|'attention'} tone
 * @property {string} label
 * @property {string} detail
 * @typedef {object} ReleaseRouteModel
 * @property {Observation} request What Base records about the current request.
 * @property {Observation} watcher What the matching Lasna read actually shows.
 * @property {Observation} outcome What Base records about distribution or closure.
 * @property {boolean} baseStale A subsequent Base read failed; retain its last observations.
 */

// The two chains need not match block-for-block. Beyond this margin, don't
// present an older Lasna read as current.
export const WATCHER_STALE_SECONDS = 120;

/** @param {ObservationCode} code @param {string} label @param {string} detail @param {Observation['tone']} [tone] @returns {Observation} */
function fact(code, label, detail, tone = 'quiet') {
  return { code, label, detail, tone };
}

/** @param {BaseRouteRead} vault @param {string} kind @returns {Observation} */
function requestFact(vault, kind) {
  if (vault.settlementRequested === true || (vault.retryAt ?? 0) > 0) {
    return fact('requested', 'Request recorded', 'Requesting release does not move funds.', 'recorded');
  }
  if (kind === 'distributed' || kind === 'closed' || kind === 'triggered') {
    return fact('no-request', 'No open request', 'This read does not show past requests.');
  }
  if (kind === 'unavailable') return fact('legacy', 'No open request', 'This vault uses the earlier release plan.');
  if (kind === 'eligible') return fact('eligible', 'Ready to request', 'The grace buffer has ended. No request is recorded.', 'attention');
  return fact('no-request', 'No request recorded', kind === 'grace' ? 'The grace buffer is still open.' : 'The check-in window is still open.');
}

/** @param {BaseRouteRead} vault @param {WatcherSnapshot|null|undefined} watcher @returns {Observation} */
function watcherFact(vault, watcher) {
  if (vault.releaseVersion !== 1) return fact('legacy', 'Automation unavailable', 'This vault does not support the current release route.');
  if (!watcher || watcher.kind === 'idle') return fact('not-checked', 'Watcher not checked', 'There is no watcher read for this vault.');
  if (watcher.kind === 'loading') return fact('checking', 'Checking the watcher…', 'The Base record is available separately.');
  const data = watcher.data;
  if (!data?.monitored) return fact('unavailable', 'Watcher unavailable', 'Lasna could not provide a watcher update.', 'attention');
  // Even a read matching its own deployment might be for another selection.
  if (data.matchesDeployment !== true || data.id !== vault.id || typeof data.vaultContract !== 'string' ||
      data.vaultContract.toLowerCase() !== vault.contractAddress.toLowerCase()) {
    return fact('mismatch', 'Route does not match', 'The watcher points to a different vault or network.', 'attention');
  }
  if (watcher.kind === 'error' || watcher.stale) {
    return fact('stale', 'Watcher read is out of date', watcher.kind === 'error'
      ? 'The last update failed. The earlier read cannot confirm a new instruction.' : 'Check again for a current watcher update.', 'attention');
  }
  if (!Number.isSafeInteger(data.blockTime) || data.blockTime <= 0) return fact('unavailable', 'Watcher read incomplete', 'Lasna did not return its network time.', 'attention');
  if (vault.blockTime - data.blockTime >= WATCHER_STALE_SECONDS) return fact('stale', 'Watcher read is older', 'The Lasna read is behind the Base read.', 'attention');
  const row = data.monitored;
  // An inactive/default public getter is not proof that no events were processed.
  if (row.active === false) return fact('inactive', 'No active watcher record', 'This read cannot tell us whether a payout instruction was sent.');
  if (row.active !== true || typeof row.lastActiveAt !== 'bigint' || typeof row.intervalSeconds !== 'bigint' ||
      typeof row.graceSeconds !== 'bigint' || typeof row.warningDispatched !== 'boolean' ||
      typeof row.closed !== 'boolean' || typeof row.settled !== 'boolean') {
    return fact('unavailable', 'Watcher read incomplete', 'Lasna did not return the full watch for this vault.', 'attention');
  }
  if (row.lastActiveAt < vault.lastActiveAt) return fact('lagging', 'Watcher has an older clock', 'Its record does not include the latest owner activity on Base.', 'attention');
  if (row.lastActiveAt !== BigInt(vault.lastActiveAt) || row.intervalSeconds !== BigInt(vault.intervalSeconds) || row.graceSeconds !== BigInt(vault.graceSeconds)) {
    return fact('different-schedule', 'The schedules differ', 'The watcher and Base do not show the same vault timing.', 'attention');
  }
  if (row.closed) return fact('watcher-closed', 'Marked closed on Lasna', 'The watcher marks the vault closed. Base records the outcome.');
  if (row.settled) return fact('watcher-settled', 'Marked settled on Lasna', 'The watcher marks the release as settled. This is not a payout receipt.');
  const requestedAt = vault.requestedAt ?? 0;
  const seen = vault.settlementRequested === true && Number.isSafeInteger(requestedAt) && requestedAt > 0 &&
    row.lastRequestAt === BigInt(requestedAt) && typeof row.timerVersion === 'bigint' && row.timerVersion > 0n && row.lastRequestVersion === row.timerVersion;
  if (seen) return fact('request-seen', 'Request seen on Lasna', row.warningDispatched
    ? 'The watcher also marked a warning as sent. Neither confirms a payout instruction.'
    : 'The watcher saw this request. This does not confirm a payout instruction.', 'recorded');
  // A warning dispatch flag is not a payout dispatch event or receipt.
  if (row.warningDispatched) return fact('warning-dispatched', 'Warning marked as sent', 'The watcher reports a warning, not a payout instruction.', 'recorded');
  if (vault.settlementRequested) return fact('request-not-seen', 'Request not matched', 'The Lasna read does not identify the request recorded on Base.');
  return fact('tracking', 'Schedule matches', 'No warning is marked as sent. A payout instruction is not shown in this read.');
}

/** @param {string} kind @returns {Observation} */
function outcomeFact(kind) {
  if (kind === 'distributed') return fact('distributed', 'Payout recorded', 'Base records a distribution to the beneficiaries.', 'recorded');
  if (kind === 'closed') return fact('closed', 'Closed by the owner', 'Base records a closure, not a beneficiary payout.');
  if (kind === 'triggered') return fact('started', 'Release started', 'Base has not recorded a completed payout.');
  return fact('unconfirmed', 'Payout not confirmed', 'Base has not recorded a distribution.');
}

/**
 * Project only the supplied observations; no RPC, wall clock, wallet or event
 * history. No row implies another, even when a final distribution is observed.
 * @param {BaseRouteRead|null|undefined} vault A loaded vault, not a URL or preview.
 * @param {WatcherSnapshot|null} [watcher]
 * @param {{ stale?: boolean }} [options] `stale` describes the Base read only.
 * @returns {ReleaseRouteModel|null}
 */
export function deriveReleaseRoute(vault, watcher, { stale = false } = {}) {
  if (!vault?.id || !vault.contractAddress) return null;
  const { kind } = vaultReleaseState(vault);
  return {
    request: requestFact(vault, kind),
    watcher: watcherFact(vault, watcher),
    outcome: outcomeFact(kind),
    baseStale: stale,
  };
}
