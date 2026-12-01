import assert from 'node:assert/strict';
import test from 'node:test';
import { deriveReleaseRoute, WATCHER_STALE_SECONDS } from '../src/route-status.js';

// Getter snapshots, not transactions. No network, wallet or wall-clock dependency.
const vault = {
  id: 12n, contractAddress: '0x0F6776A36F7040c9ecc7C0A9602Bc4aE9F0D4977',
  releaseVersion: 1, lastActiveAt: 1000, intervalSeconds: 60, graceSeconds: 30,
  blockTime: 1090, settlementRequested: false, requestedAt: 0, retryAt: 0, status: 0,
};
const pending = { ...vault, settlementRequested: true, requestedAt: 1090, retryAt: 1120 };
const row = {
  lastActiveAt: 1000n, intervalSeconds: 60n, graceSeconds: 30n, active: true,
  timerVersion: 2n, lastRequestAt: 0n, lastRequestVersion: 0n,
  warningDispatched: false, settled: false, closed: false,
};
const watcher = (flags = {}, data = {}, state = {}) => ({
  kind: 'ready', checkedAt: 100, stale: false, refreshing: false, text: '',
  data: { id: vault.id, vaultContract: vault.contractAddress.toLowerCase(),
    blockTime: vault.blockTime, matchesDeployment: true, monitored: { ...row, ...flags }, ...data }, ...state,
});
const codes = (plan, watch) => {
  const result = deriveReleaseRoute(plan, watch);
  return [result.request.code, result.watcher.code, result.outcome.code];
};

test('no vault means no route or simulated evidence', () => {
  assert.equal(deriveReleaseRoute(null, watcher()), null);
  assert.equal(deriveReleaseRoute(undefined), null);
  assert.equal(deriveReleaseRoute({ ...vault, contractAddress: '' }, watcher()), null);
});

test('time can open a request window but cannot manufacture any of the three records', () => {
  for (const [blockTime, request] of [[1000, 'no-request'], [1048, 'no-request'], [1089, 'no-request'], [1090, 'eligible'], [40_000, 'eligible']]) {
    assert.deepEqual(codes({ ...vault, blockTime }, watcher({}, { blockTime })), [request, 'tracking', 'unconfirmed']);
  }
  assert.deepEqual(codes({ ...vault, blockTime: 1060, status: 1 }, watcher()), ['no-request', 'tracking', 'unconfirmed']);
  assert.deepEqual(codes(pending, watcher()), ['requested', 'request-not-seen', 'unconfirmed']);
  assert.deepEqual(codes({ ...pending, blockTime: pending.retryAt }, watcher()), ['requested', 'request-not-seen', 'unconfirmed']);
  assert.deepEqual(codes({ ...vault, retryAt: 1120 }, null), ['requested', 'not-checked', 'unconfirmed']);
});

test('only a matching positive request timestamp and timer version identify this request on Lasna', () => {
  const match = { lastRequestAt: 1090n, lastRequestVersion: 2n };
  assert.deepEqual(codes(pending, watcher(match)), ['requested', 'request-seen', 'unconfirmed']);
  for (const [plan, flags] of [
    [pending, { ...match, lastRequestAt: 1089n }], [pending, { ...match, lastRequestVersion: 1n }],
    [pending, { ...match, timerVersion: 0n, lastRequestVersion: 0n }],
    [pending, { ...match, timerVersion: undefined }], [pending, { ...match, lastRequestAt: undefined }],
    [{ ...pending, requestedAt: 0 }, { ...match, lastRequestAt: 0n }],
    [{ ...pending, requestedAt: 1091 }, match], [vault, match],
  ]) assert.notEqual(deriveReleaseRoute(plan, watcher(flags)).watcher.code, 'request-seen');
});

test('a warning dispatch is not a payout instruction, and neither watcher terminal flag sets Base status', () => {
  const warning = deriveReleaseRoute(pending, watcher({ warningDispatched: true }));
  assert.equal(warning.watcher.code, 'warning-dispatched');
  assert.match(warning.watcher.detail, /warning, not a payout/i);
  assert.equal(warning.outcome.code, 'unconfirmed');
  assert.equal(warning.request.code, 'requested');
  assert.deepEqual(codes(vault, watcher({ settled: true })), ['eligible', 'watcher-settled', 'unconfirmed']);
  assert.deepEqual(codes(vault, watcher({ closed: true })), ['eligible', 'watcher-closed', 'unconfirmed']);
  const both = deriveReleaseRoute(pending, watcher({ lastRequestAt: 1090n, lastRequestVersion: 2n, warningDispatched: true }));
  assert.equal(both.watcher.code, 'request-seen');
  assert.match(both.watcher.detail, /warning/i);
});

test('inactive, loading, unavailable and stale are distinct; none erase a confirmed Base result', () => {
  const records = [
    ['not-checked', null], ['checking', watcher({}, {}, { kind: 'loading', data: null })],
    ['unavailable', watcher({}, {}, { kind: 'error', data: null })],
    ['inactive', watcher({ active: false, lastActiveAt: 0n, warningDispatched: true })],
    ['unavailable', watcher({ active: undefined })], ['unavailable', watcher({}, { blockTime: 0 })],
    ['stale', watcher({ settled: true }, {}, { kind: 'error', stale: true })],
    ['stale', watcher({ warningDispatched: true }, {}, { stale: true })],
    ['stale', watcher({}, { blockTime: vault.blockTime - WATCHER_STALE_SECONDS })],
  ];
  for (const [code, watch] of records) {
    assert.deepEqual(codes(pending, watch), ['requested', code, 'unconfirmed']);
    assert.deepEqual(codes({ ...vault, status: 2 }, watch), ['no-request', code, 'started']);
    assert.deepEqual(codes({ ...vault, status: 3 }, watch), ['no-request', code, 'distributed']);
    assert.deepEqual(codes({ ...vault, status: 4 }, watch), ['no-request', code, 'closed']);
  }
});

test('wrong vaults, routes, and schedules never inherit warning or request flags', () => {
  const seen = { lastRequestAt: 1090n, lastRequestVersion: 2n, warningDispatched: true };
  for (const [expected, watch] of [
    ['mismatch', watcher(seen, { id: 11n })], ['mismatch', watcher(seen, { vaultContract: 'another contract' })],
    ['mismatch', watcher(seen, { vaultContract: 11 })],
    ['mismatch', watcher(seen, { matchesDeployment: false })], ['mismatch', watcher(seen, { matchesDeployment: undefined })],
    ['lagging', watcher({ ...seen, lastActiveAt: 999n })],
    ['different-schedule', watcher({ ...seen, lastActiveAt: 1001n })],
    ['different-schedule', watcher({ ...seen, intervalSeconds: 61n })],
    ['different-schedule', watcher({ ...seen, graceSeconds: 31n })],
    ['unavailable', watcher({ ...seen, lastActiveAt: undefined })],
  ]) assert.deepEqual(codes(pending, watch), ['requested', expected, 'unconfirmed']);
});

test('older deployments do not imply automation, even with convincing watcher data', () => {
  assert.deepEqual(codes({ ...vault, releaseVersion: 0 }, watcher({ settled: true })), ['legacy', 'legacy', 'unconfirmed']);
  assert.deepEqual(codes({ ...pending, releaseVersion: 0 }, watcher()), ['requested', 'legacy', 'unconfirmed']);
  assert.deepEqual(codes({ ...vault, releaseVersion: 0, status: 4 }, watcher()), ['no-request', 'legacy', 'closed']);
});

test('failed Base refresh is disclosed separately, without exposing diagnostic data', () => {
  const before = deriveReleaseRoute(vault, watcher());
  const stale = deriveReleaseRoute(vault, watcher({}, { balance: 100n }, { text: 'PRIVATE RPC TEXT' }), { stale: true });
  assert.deepEqual(stale, { ...before, baseStale: true });
  assert.doesNotMatch(JSON.stringify(stale), /0x|PRIVATE RPC TEXT|matchesDeployment|timerVersion/);
});
