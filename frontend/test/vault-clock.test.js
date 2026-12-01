import assert from 'node:assert/strict';
import test from 'node:test';
import { clockDigits, clockReading, MAX_SAMPLE_AGE } from '../src/vault-clock.js';
import { vaultReleaseState } from '../src/release.js';

const start = { releaseVersion: 1, status: 0, lastActiveAt: 1_000, intervalSeconds: 60, graceSeconds: 30, blockTime: 1_000, retryAt: 0 };
function read(changes = {}, age = 0, error = false) {
  const vault = { ...start, ...changes };
  return clockReading(vault, vaultReleaseState(vault), age, error);
}

test('second hand uses the Base sample, not the calendar, and never advances a confirmed phase', () => {
  assert.equal(read({}, 2.9).seconds, 58);
  assert.equal(read({ blockTime: 1047 }, 4).phase, 'active');
  assert.equal(read({ blockTime: 1048 }).phase, 'warning');
  assert.equal(read({ blockTime: 1059 }, 9).boundary, true);
  assert.equal(read({ blockTime: 1059 }, 9).phase, 'warning');
  assert.equal(read({ blockTime: 1060 }, 1).seconds, 29);
  assert.equal(read({ blockTime: 1089 }, 8).phase, 'grace');
  assert.equal(read({ blockTime: 1090 }).phase, 'eligible');
});

test('failed or stalled reads pause estimates; an owner reset starts a new window', () => {
  assert.equal(read({}, MAX_SAMPLE_AGE).paused, true);
  assert.equal(read({}, MAX_SAMPLE_AGE).seconds, 60);
  assert.equal(read({ blockTime: 1050 }, 2, true).seconds, 10);
  assert.equal(read({ blockTime: 1050, lastActiveAt: 1050 }).seconds, 60);
  assert.equal(read({ blockTime: 1060, graceSeconds: 0 }).phase, 'eligible');
  assert.equal(read({ blockTime: 1090, releaseVersion: 0 }).phaseLabel, 'Window ended');
  assert.equal(read({ blockTime: 1090, releaseVersion: 0, status: 2 }).phaseLabel, 'Window ended');
});

test('requested, started, paid and closed are distinct; no terminal timer keeps running', () => {
  const requested = { settlementRequested: true, blockTime: 1090 };
  assert.equal(read(requested).phase, 'pending');
  assert.equal(read({ ...requested, status: 2 }).phase, 'triggered');
  for (const [status, phase] of [[3, 'distributed'], [4, 'closed']]) {
    const sample = read({ ...requested, status }, 800);
    assert.equal(sample.phase, phase);
    assert.equal(sample.seconds, null);
    assert.equal(sample.terminal, true);
  }
});

test('numeral columns retain their units and leading zeros at rollovers', () => {
  assert.deepEqual(clockDigits(86400), ['01', '00', '00', '00']);
  assert.deepEqual(clockDigits(86399), ['00', '23', '59', '59']);
  assert.deepEqual(clockDigits(-1), ['00', '00', '00', '00']);
  assert.deepEqual(clockDigits(3650 * 86400), ['3650', '00', '00', '00']);
});
