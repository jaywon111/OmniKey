import assert from 'node:assert/strict';
import test from 'node:test';
import { vaultReleaseState } from '../src/release.js';

const plan = {
  releaseVersion: 1, status: 0, lastActiveAt: 1000, intervalSeconds: 60, graceSeconds: 30,
  blockTime: 1000, settlementRequested: false, retryAt: 0,
};
const read = (overrides) => vaultReleaseState({ ...plan, ...overrides });

test('release becomes eligible on Base at the end of the saved check-in and grace windows', () => {
  assert.equal(read({ blockTime: 1059 }).kind, 'waiting');
  assert.equal(read({ blockTime: 1060 }).kind, 'grace');
  assert.equal(read({ blockTime: 1089 }).canRequest, false);
  assert.equal(read({ blockTime: 1090 }).kind, 'eligible');
  assert.equal(read({ blockTime: 1090 }).canRequest, true);
  assert.equal(read({ blockTime: 1060, graceSeconds: 0 }).canRequest, true);
});

test('owner controls stop at the confirmed deadline and stay hidden after settlement or closure', () => {
  assert.equal(read({ blockTime: 1048, status: 1 }).canManage, true);
  assert.equal(read({ blockTime: 1089 }).canManage, true);
  assert.equal(read({ blockTime: 1090 }).canManage, false);
  assert.equal(read({ blockTime: 1060, graceSeconds: 0 }).canManage, false);
  assert.equal(read({ blockTime: 1090, releaseVersion: 0 }).canManage, false);
  assert.equal(read({ blockTime: 1090, settlementRequested: true }).canManage, false);
  for (const status of [2, 3, 4]) assert.equal(read({ status }).canManage, false);
});

test('the 80% alert uses the confirmed clock independently of a recorded Base warning', () => {
  assert.equal(read({ blockTime: 1047 }).warningVisible, false);
  const atWarning = read({ blockTime: 1048 });
  assert.equal(atWarning.warningVisible, true);
  assert.equal(atWarning.warningRecorded, false);
  assert.equal(read({ blockTime: 1048, status: 1 }).warningRecorded, true);
  assert.equal(read({ blockTime: 1090, status: 1 }).canRequest, true);
  assert.equal(read({ blockTime: 1049, lastActiveAt: 1049 }).warningVisible, false);
  assert.equal(read({ blockTime: 1048, releaseVersion: 0 }).warningVisible, true);
  assert.equal(read({ blockTime: 1090, status: 3 }).warningVisible, false);
});

test('a confirmed request stays pending and can be retried starting at its Base cooldown boundary', () => {
  const request = { settlementRequested: true, retryAt: 1120 };
  assert.equal(read({ settlementRequested: true, blockTime: 1090 }).canRequest, false);
  assert.equal(read({ ...request, blockTime: 1119 }).kind, 'pending');
  assert.equal(read({ ...request, blockTime: 1119 }).canRequest, false);
  assert.equal(read({ ...request, blockTime: 1120 }).kind, 'pending');
  assert.equal(read({ ...request, blockTime: 1120 }).canRequest, true);
  assert.equal(read({ ...request, blockTime: 1120, retryAt: 1150 }).canRequest, false);
  assert.equal(read({ blockTime: 1121, lastActiveAt: 1121 }).kind, 'waiting');
});

test('terminal Base states and legacy vaults never allow request or retry', () => {
  const afterCooldown = { settlementRequested: true, retryAt: 1120, blockTime: 1120 };
  const legacy = read({ ...afterCooldown, releaseVersion: 0 });
  assert.equal(legacy.kind, 'unavailable');
  assert.equal(legacy.canRequest, false);
  assert.equal(read({ ...afterCooldown, status: 2 }).kind, 'triggered');
  assert.equal(read({ ...afterCooldown, status: 2 }).canRequest, false);
  assert.equal(read({ ...afterCooldown, status: 3 }).kind, 'distributed');
  assert.equal(read({ ...afterCooldown, status: 3 }).canRequest, false);
  assert.equal(read({ ...afterCooldown, status: 4 }).kind, 'closed');
  assert.equal(read({ ...afterCooldown, status: 4 }).canRequest, false);
});
