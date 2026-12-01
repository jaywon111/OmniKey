import React, { useCallback, useId, useMemo, useSyncExternalStore } from 'react';
import { readWatcher, toUserError } from './chain.js';
import { deploymentFor } from './config.js';
import { parseId } from './model.js';
import { deriveReleaseRoute, WATCHER_STALE_SECONDS } from './route-status.js';
import './route-status.css';

const POLL_MS = 30_000;
const WAKE_COOLDOWN_MS = 10_000;
const MAX_READS = 8; // Per visible session, including the initial read.
const MAX_FAILURES = 3;
const STALE_MS = WATCHER_STALE_SECONDS * 1000;
const idle = Object.freeze({ kind: 'idle', data: null, text: '', checkedAt: 0, stale: false, refreshing: false });
const idleSnapshot = () => idle;
const noop = () => {};

// Entries exist only for mounted consumers or a still-running, timeout-bounded
// readWatcher call. No request is started by rendering or constructing a key.
const feeds = new Map();

function watcherKey(id, address, enabled, legacy) {
  if (!enabled || !id || !address || (typeof id === 'number' && !Number.isSafeInteger(id))) return '';
  const record = deploymentFor(address);
  if (!record || (record.releaseVersion !== 1 && !(legacy && record.releaseVersion === 0))) return '';
  try { return `${record.baseSepolia.vaultAddress.toLowerCase()}/${parseId(id)}`; }
  catch { return ''; }
}

function createFeed(key) {
  const [address, id] = key.split('/');
  const listeners = new Map(); // Listener → whether it wants background polling.
  let snapshot = idle;
  let reading = false, attempts = 0, failures = 0, completedAt = 0;
  let newestBlockTime = 0, headSeenAt = 0, pollTimer, expiryTimer;

  function publish(next) {
    snapshot = next;
    for (const listener of listeners.keys()) listener();
  }
  function clearTimers() {
    clearTimeout(pollTimer);
    clearTimeout(expiryTimer);
  }
  function schedule() {
    clearTimers();
    if (!listeners.size || document.hidden) return;
    if (snapshot.data && !snapshot.stale) {
      const remaining = headSeenAt + STALE_MS - Date.now();
      const expire = () => publish({ ...snapshot, stale: true });
      if (remaining <= 0) expire();
      else expiryTimer = setTimeout(expire, remaining);
    }
    if (reading || attempts >= MAX_READS || failures >= MAX_FAILURES || ![...listeners.values()].some(Boolean)) return;
    const delay = failures ? WAKE_COOLDOWN_MS * (2 ** (failures - 1)) : POLL_MS;
    pollTimer = setTimeout(() => void read(false), Math.max(0, completedAt + delay - Date.now()));
  }
  async function read(reset) {
    if (reading || !listeners.size || document.hidden) return;
    if (reset) { attempts = 0; failures = 0; }
    reading = true;
    attempts++;
    clearTimeout(pollTimer);
    // Retain the retry control (and keyboard focus) through a retry.
    publish({ ...snapshot, kind: snapshot.kind === 'idle' ? 'loading' : snapshot.kind, refreshing: true });
    try {
      const data = await readWatcher(BigInt(id), address);
      const now = Date.now();
      // Repeated successes from a frozen/regressing endpoint must not keep an
      // old chain head fresh. Local time is never used to advance release.
      if (data.blockTime > newestBlockTime) { newestBlockTime = data.blockTime; headSeenAt = now; }
      publish({ kind: 'ready', data, checkedAt: now, refreshing: false, text: '',
        stale: data.blockTime < newestBlockTime || now - headSeenAt >= STALE_MS });
      failures = 0;
    } catch (error) {
      failures++;
      publish({ ...snapshot, kind: 'error', refreshing: false, stale: Boolean(snapshot.data),
        text: toUserError(error, 'Could not read the watcher. Try again in a moment.') });
    } finally {
      reading = false;
      completedAt = Date.now();
      if (!listeners.size) feeds.delete(key);
      schedule();
    }
  }
  function wake() {
    if (!document.hidden && !reading && (!completedAt || Date.now() - completedAt >= WAKE_COOLDOWN_MS)) {
      schedule(); // Recompute freshness after background timer throttling.
      void read(true);
    } else schedule();
  }
  return {
    getSnapshot: () => snapshot,
    refresh: () => { void read(true); },
    subscribe(listener, poll) {
      listeners.set(listener, poll);
      if (listeners.size === 1) {
        document.addEventListener('visibilitychange', wake);
        window.addEventListener('focus', wake);
        wake();
      } else schedule();
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          clearTimers();
          document.removeEventListener('visibilitychange', wake);
          window.removeEventListener('focus', wake);
          // A remount (including Strict Mode) can reuse an outstanding read.
          if (!reading) feeds.delete(key);
        } else schedule();
      };
    },
  };
}

/**
 * Share the returned object between the route and Technical details. Different
 * subscribers to the same canonical contract/ID also share one feed. Supply
 * `enabled` only for an actual loaded vault, never just the ID from a link.
 *
 * `poll: false` means initial, focus/visibility and explicit reads only (use
 * for terminal vaults). Known legacy telemetry is opt-in for an open drawer;
 * it never enables automated release. `refresh` is read-only and never throws
 * a Lasna error into Base controls. `data` is the unmodified readWatcher result.
 * @param {bigint|string|number|null|undefined} id
 * @param {string|null|undefined} address Explicit Base contract from readVault.
 * @param {boolean} enabled
 * @param {{ poll?: boolean, legacy?: boolean }} [options]
 * @returns {Omit<import('./route-status.js').WatcherSnapshot, 'data'> & {
 *   data: Awaited<ReturnType<typeof readWatcher>>|null, refresh: () => void }}
 */
export function useWatcherStatus(id, address, enabled, { poll = true, legacy = false } = {}) {
  const key = useMemo(() => watcherKey(id, address, enabled, legacy), [id, address, enabled, legacy]);
  const subscribe = useCallback(listener => {
    if (!key) return noop;
    let feed = feeds.get(key);
    if (!feed) { feed = createFeed(key); feeds.set(key, feed); }
    return feed.subscribe(listener, poll);
  }, [key, poll]);
  const getSnapshot = useCallback(() => feeds.get(key)?.getSnapshot() ?? idle, [key]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, idleSnapshot);
  const refresh = useCallback(() => feeds.get(key)?.refresh(), [key]);
  return useMemo(() => ({ ...snapshot, refresh }), [snapshot, refresh]);
}

/** @type {ReadonlyArray<readonly ['request'|'watcher'|'outcome', string]>} */
const stations = [['request', 'Base Sepolia'], ['watcher', 'Reactive Lasna'], ['outcome', 'Base Sepolia']];

/**
 * Read-only presentation; no RPC, wallet action, or simulated transaction.
 * @param {{ vault?: import('./route-status.js').BaseRouteRead|null,
 * watcher?: ReturnType<typeof useWatcherStatus>|null, stale?: boolean }} props
 */
export function ReleaseRoute({ vault, watcher, stale = false }) {
  const headingId = useId();
  const route = deriveReleaseRoute(vault, watcher, { stale });
  if (!route) return null;
  return <section className="release-route" aria-labelledby={headingId}>
    <header className="release-route__heading">
      <h2 id={headingId}>Release route</h2>
      <p>{route.baseStale ? 'Base did not refresh. The request and payout show its last read.' : 'Only Base confirms a payout.'}</p>
    </header>
    <ol className="release-route__steps" role="list">
      {stations.map(([stage, network], index) => {
        const entry = route[stage];
        const retry = stage === 'watcher' && watcher?.refresh && (entry.code === 'unavailable' || entry.code === 'stale');
        return <li key={stage} className="release-route__stop" data-step={stage} data-state={entry.code} data-tone={entry.tone}>
          <div className="release-route__source">
            <span className="release-route__index" aria-hidden="true">0{index + 1}</span>
            <span>{network}</span>
            {index < stations.length - 1 && <span className="release-route__join" aria-hidden="true"/>}
          </div>
          <div className="release-route__observation">
            <h3 aria-live="polite">{entry.label}</h3>
            <p>{entry.detail}</p>
            {retry && <button className="release-route__retry" type="button" onClick={watcher.refresh} disabled={watcher.refreshing}>
              {watcher.refreshing ? 'Checking watcher…' : 'Check watcher again'}
            </button>}
          </div>
        </li>;
      })}
    </ol>
  </section>;
}

export default ReleaseRoute;
