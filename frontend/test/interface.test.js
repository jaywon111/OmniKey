import assert from 'node:assert/strict';
import test from 'node:test';
import { passphraseWords, reviewDraft, suggestedThreshold, toggleQuickTiming } from '../src/draft.js';
import { beneficiaryHandoff } from '../src/handoff.js';
import { QUICK_TIMING, STANDARD_TIMING, parseEth } from '../src/model.js';

const beneficiary = '0x0000000000000000000000000000000000000001';
const draft = {
  timing: STANDARD_TIMING, beneficiaries: [{ account: beneficiary, share: '100' }],
  deposit: '0.02', tokens: '', phrase: 'orbit cedar cobalt', noteChoice: 'skip',
  previousMode: 'none', note: '', prepared: null, sharesSaved: false,
};

test('setup review uses the same exact fields for display and submission', () => {
  const result = reviewDraft({ ...draft, timing: QUICK_TIMING });
  assert.equal(result.issue, undefined);
  assert.equal(result.sharesBalanced, true);
  assert.equal(result.shareTotal, 10_000);
  assert.deepEqual(result.clock, { interval: 60, grace: 30 });
  assert.equal(result.deposit, parseEth('.02'));
  assert.deepEqual(result.fields, { interval: 60, grace: 30, accounts: [beneficiary], shares: [10_000], value: result.deposit, listedTokens: [] });
});

test('the Quick Test toggle restores the exact timing it replaced', () => {
  const timing = { interval: '5', intervalUnit: 'hours', grace: '10', graceUnit: 'minutes' };
  const original = { timing, beforeQuick: null };
  const quick = toggleQuickTiming(original);
  assert.deepEqual(reviewDraft({ ...draft, timing: quick.timing }).clock, { interval: 60, grace: 30 });
  assert.deepEqual(toggleQuickTiming(quick), original);
});

test('a new vault needs three words whether or not it has a note', () => {
  const input = '  a  b ç  ';
  const protectedNote = { ...draft, noteChoice: 'passphrase', note: 'Private note' };
  assert.equal(passphraseWords(input), 3);
  const accepted = reviewDraft({ ...protectedNote, phrase: input });
  assert.equal(accepted.phraseReady, true);
  assert.deepEqual(accepted.fields, reviewDraft(draft).fields, 'Raw words stay out of the submission fields');
  assert.equal(reviewDraft({ ...protectedNote, phrase: '' }).issue.section, 'recovery');
  assert.equal(reviewDraft({ ...draft, phrase: '' }).issue.section, 'recovery');
  assert.equal(reviewDraft({ ...draft, phrase: 'longer words' }).phraseReady, false);
  assert.equal(reviewDraft({ ...draft, phrase: `${'a'.repeat(300)} b c` }).phraseReady, true);
});

test('private cards suggest a threshold from the recipients and need one saved key per distinct wallet', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 20].map(suggestedThreshold), [0, 2, 2, 2, 3, 10]);
  const people = [beneficiary, '0x2222222222222222222222222222222222222222', '0x3333333333333333333333333333333333333333']
    .map((account, i) => ({ account, share: i ? '33.33' : '33.34' }));
  const split = { ...draft, noteChoice: 'shards', note: 'A private note', beneficiaries: people, sharesSaved: true };
  assert.match(reviewDraft({ ...split, prepared: {} }).issue.text, /recovery cards/);
  assert.match(reviewDraft({ ...split, prepared: { shares: ['one', 'two'] } }).issue.text, /recovery cards/);
  const prepared = { shares: ['one', 'two', 'three'] };
  assert.match(reviewDraft({ ...split, prepared, sharesSaved: false }).issue.text, /saved each share/);
  assert.match(reviewDraft({ ...split, prepared, beneficiaries: [...people.slice(0, 2), { ...people[2], account: beneficiary }] }).issue.text, /different receiving wallet/);
  assert.equal(reviewDraft({ ...split, prepared }).issue, undefined);
});

test('a total of 100% does not hide invalid individual shares or missing note settings', () => {
  const badShares = reviewDraft({ ...draft, beneficiaries: [...draft.beneficiaries, { account: beneficiary, share: '0' }] });
  assert.equal(badShares.shareTotal, 10_000);
  assert.equal(badShares.sharesBalanced, false);
  assert.equal(badShares.issue.section, 'beneficiaries');
  assert.equal(badShares.fields, null);
  assert.equal(reviewDraft({ ...draft, deposit: '-1' }).issue.section, 'deposit');
  assert.equal(reviewDraft({ ...draft, noteChoice: 'passphrase', note: 'Private note', phrase: '' }).issue.section, 'recovery');
  assert.equal(reviewDraft({ ...draft, noteChoice: 'shards', note: 'Private note' }).issue.section, 'note');
});

test('token address feedback points to the correct line after blank lines and commas', () => {
  const result = reviewDraft({ ...draft, tokens: `${beneficiary},${beneficiary}\n\ninvalid` });
  assert.equal(result.issue.section, 'tokens');
  assert.match(result.issue.text, /line 3/);
});

test('editing fails at the new release deadline and never sends a deposit', () => {
  const vault = { blockTime: 1089, lastActiveAt: 1000, ethEscrowed: 50n };
  const edit = { ...draft, vault, timing: QUICK_TIMING, deposit: '', phrase: '' };
  const result = reviewDraft(edit);
  assert.equal(result.issue, undefined);
  assert.equal(result.deposit, 50n);
  assert.equal(result.fields.value, 0n);
  assert.equal(reviewDraft({ ...edit, vault: { ...vault, blockTime: 1090 } }).issue.section, 'timing');
});

test('the shareable summary has network, rules, and next steps without handing off secrets', () => {
  const location = new URL('https://example.test/app/?passphrase=PRIVATE-FRAGMENT#private-shard');
  const card = beneficiaryHandoff(location, {
    id: 12n, intervalSeconds: 60, graceSeconds: 30, index: 0, shareBps: 10_000, mode: 'shards', ticket: '103',
    passphrase: 'secret words', shards: ['secret share'], encryptedNote: 'sensitive', account: beneficiary,
  });
  assert.equal(card.url, 'https://example.test/app/?view=beneficiary&vault=12&person=0&ticket=103');
  assert.match(card.text, /Base Sepolia \(vault\) and Reactive Lasna \(watcher\)/);
  assert.match(card.text, /Check-in every: 1 minute/);
  assert.match(card.text, /Grace buffer: 30 seconds/);
  assert.match(card.text, /Check claim ticket #103/);
  assert.match(card.text, /\n1\. Open the link[\s\S]*\n2\. Check claim ticket #103[\s\S]*\n3\. If you received a vault passphrase/);
  assert.doesNotMatch(card.summary, /recovery shares|shards/i);
  assert.match(card.text, /no separate claim transaction/);
  assert.doesNotMatch(card.text, /PRIVATE-FRAGMENT|private-shard|secret words|secret share|sensitive|0x0000/);
});

test('a share stays on the same origin even with a leading double slash in its path', () => {
  const location = new URL('https://example.test//nested/app?secret=unshared');
  const card = beneficiaryHandoff(location, { id: 1, intervalSeconds: 60, graceSeconds: 30, mode: 'none' });
  assert.equal(card.url, 'https://example.test//nested/app?view=beneficiary&vault=1');
});

test('a vault-wide share has no individual ticket and explains no grace', () => {
  const card = beneficiaryHandoff(new URL('https://example.test/'), { id: 3, intervalSeconds: 60, graceSeconds: 0, ticket: '201', mode: 'passphrase' });
  assert.equal(card.url, 'https://example.test/?view=beneficiary&vault=3');
  assert.match(card.text, /With no grace buffer/);
  assert.match(card.text, /Confirm vault & open note/);
  assert.doesNotMatch(card.text, /#201/);
});
