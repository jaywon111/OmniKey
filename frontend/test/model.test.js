import assert from 'node:assert/strict';
import test from 'node:test';
import { BPS, DAY, QUICK_TIMING, STANDARD_TIMING, horizon, parseEth, parseId, parsePercent, payouts, phaseAt, readRoute, routeUrl, validateBeneficiaries, validateTiming } from '../src/model.js';

const first = '0x0000000000000000000000000000000000000001';
const second = '0x0000000000000000000000000000000000000002';

test('timing matches the contract limits with both standard and quick test inputs', () => {
  assert.deepEqual(validateTiming(STANDARD_TIMING), { interval: 30 * DAY, grace: 7 * DAY });
  assert.deepEqual(validateTiming(QUICK_TIMING), { interval: 60, grace: 30 });
  assert.deepEqual(validateTiming({ interval: '3650', intervalUnit: 'days', grace: '0', graceUnit: 'days' }), { interval: 3650 * DAY, grace: 0 });
  assert.throws(() => validateTiming({ ...QUICK_TIMING, interval: '59' }), /60 seconds/);
  assert.throws(() => validateTiming({ ...STANDARD_TIMING, grace: '366' }), /365 days/);
  assert.throws(() => validateTiming({ ...STANDARD_TIMING, interval: '1.5' }), /whole numbers/);
});

test('exact basis points, no rounding or balance corrections', () => {
  assert.equal(parsePercent('0.01'), 1);
  assert.equal(parsePercent('100.00'), BPS);
  assert.equal(parsePercent('33.333'), null);
  assert.deepEqual(validateBeneficiaries([{ account: first, share: '33.33' }, { account: second, share: '66.67' }]), { accounts: [first, second], shares: [3333, 6667] });
  assert.throws(() => validateBeneficiaries([{ account: first, share: '99.99' }]), /exactly 100%/);
  assert.throws(() => validateBeneficiaries([{ account: first, share: '0' }, { account: second, share: '100' }]), /above 0%/);
});

test('80% threshold on the first whole second and exact phase boundaries', () => {
  const times = horizon(1000, 61, 30);
  assert.deepEqual(times, { active: 1000, warning: 1049, grace: 1061, eligible: 1091 });
  assert.deepEqual([1048, 1049, 1060, 1061, 1090, 1091].map(time => phaseAt(times, time)), ['active', 'warning', 'warning', 'grace', 'grace', 'eligible']);
  const noGrace = horizon(1000, 60, 0);
  assert.equal(phaseAt(noGrace, noGrace.grace), 'eligible');
});

test('wei payouts floor per person and return the exact remainder', () => {
  assert.deepEqual(payouts(parseEth('1.25'), [6000, 4000]), { amounts: [parseEth('.75'), parseEth('.5')], remainder: 0n });
  assert.deepEqual(payouts(3n, [5000, 5000]), { amounts: [1n, 1n], remainder: 1n });
  assert.equal(parseEth('0.000000000000000001'), 1n);
  assert.throws(() => parseEth('0.0000000000000000001'), /decimal places/);
});

test('older Simulator links land on the inline timelines instead of a fourth view', () => {
  assert.equal(readRoute(new URL('https://example.test/?view=simulator')).view, 'setup');
  assert.equal(readRoute(new URL('https://example.test/?view=simulator&vault=8')).view, 'vault');
});

test('share links use only public routing fields and preserve the hosted path', () => {
  const location = new URL('https://example.test/pocket/app/?private=junk#private-suffix');
  const route = { view: 'beneficiary', id: '21', person: 1, ticket: '305', passphrase: 'not-for-sharing', shards: ['not-for-sharing'] };
  const url = routeUrl(location, route);
  assert.equal(url, 'https://example.test/pocket/app/?view=beneficiary&vault=21&person=1&ticket=305');
  assert.deepEqual(readRoute(new URL(url)), { view: 'beneficiary', id: '21', person: 1, ticket: '305' });
  assert.throws(() => parseId('0'));
  assert.throws(() => parseId(String(2n ** 256n)));
});
