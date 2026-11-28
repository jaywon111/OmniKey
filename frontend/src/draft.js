import { keccak256, toUtf8Bytes, ZeroHash } from 'ethers';
import { BPS, QUICK_TIMING, parseEth, parsePercent, validateBeneficiaries, validateTiming, walletAddress } from './model.js';
import { MAX_PASSPHRASE_NOTE_BYTES, MAX_SHARD_NOTE_BYTES } from './recovery.js';

export function passphraseWords(value) {
  const trimmed = value.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

// Hash precisely the trimmed text, preserving spelling, case and spaces inside it.
// On update, the contract treats a zero hash as “keep the current passphrase”.
export function passphraseHash(value) {
  const trimmed = value.trim();
  return trimmed ? keccak256(toUtf8Bytes(trimmed)) : ZeroHash;
}

export function toggleQuickTiming({ timing, beforeQuick }) {
  return beforeQuick
    ? { timing: beforeQuick, beforeQuick: null }
    : { timing: { ...QUICK_TIMING }, beforeQuick: timing };
}

export function suggestedThreshold(people) {
  return people < 2 ? 0 : Math.max(2, Math.ceil(people / 2));
}

export function noteByteLimit(choice) {
  return choice === 'shards' ? MAX_SHARD_NOTE_BYTES : MAX_PASSPHRASE_NOTE_BYTES;
}

export function validateNote(note, choice) {
  if (!note.trim()) throw new Error('Write the private note you want to save.');
  if (new TextEncoder().encode(note).length > noteByteLimit(choice)) throw new Error('Shorten the private note so it fits in the vault.');
}

function check(section, read) {
  try { return { value: read() }; }
  catch (error) { return { issue: { section, text: error.message } }; }
}

// The summary and submit use the same checks. The wallet still checks the
// transaction and test ETH balance; this only says whether the form is ready.
export function reviewDraft({ vault, timing, beneficiaries, deposit, tokens, phrase, noteChoice, previousMode, note, prepared, sharesSaved }) {
  const shares = beneficiaries.map(row => parsePercent(row.share));
  const shareTotal = shares.reduce((total, share) => total + (share ?? 0), 0);
  const sharesBalanced = shareTotal === BPS && shares.every(share => share > 0);
  const clock = check('timing', () => validateTiming(timing));
  const deadline = check('timing', () => {
    if (vault && clock.value && vault.blockTime >= vault.lastActiveAt + clock.value.interval + clock.value.grace) {
      throw new Error('The new release date must be in the future. Check in first or give your plan more time.');
    }
  });
  const people = check('beneficiaries', () => validateBeneficiaries(beneficiaries));
  const funds = check('deposit', () => vault ? vault.ethEscrowed : parseEth(deposit));
  const listed = check('tokens', () => {
    if (vault) return [];
    const addresses = tokens.split(/\r?\n/).flatMap((line, i) => line.split(',')
      .filter(entry => entry.trim())
      .map(entry => walletAddress(entry, `token address on line ${i + 1}`)));
    return [...new Set(addresses)];
  });
  const wordCount = passphraseWords(phrase);
  const phraseRequired = !vault || wordCount > 0 || noteChoice === 'passphrase';
  const phraseReady = !phraseRequired || wordCount >= 3;
  const recovery = check('recovery', () => {
    if (!phraseReady) throw new Error('Enter a passphrase with at least 3 words.');
  });
  const privateNote = check('note', () => {
    if (wordCount && noteChoice === 'keep' && previousMode !== 'shards') {
      throw new Error('Replace or remove the existing note before changing its passphrase.');
    }
    if (vault && noteChoice === 'keep' && previousMode === 'shards' && people.value) {
      const { accounts } = people.value;
      if (accounts.length !== vault.beneficiaries.length || accounts.some((account, i) => account !== vault.beneficiaries[i].account)) {
        throw new Error('The people holding shares have changed. Make a new set of keys or choose a different note option.');
      }
    }
    if (noteChoice === 'passphrase' || noteChoice === 'shards') validateNote(note, noteChoice);
    if (noteChoice === 'shards') {
      if (beneficiaries.length < 2) throw new Error('Add at least 2 beneficiaries to split the key.');
      if (people.value && new Set(people.value.accounts).size !== beneficiaries.length) {
        throw new Error('Use a different receiving wallet for each person who gets a key share.');
      }
      if (prepared?.shares.length !== beneficiaries.length || !sharesSaved) {
        throw new Error('Make the recovery cards and confirm you’ve saved each share privately.');
      }
    }
  });
  const issue = [clock, deadline, people, funds, listed, recovery, privateNote].find(result => result.issue)?.issue;
  return {
    clock: clock.value,
    timingIssue: clock.issue ?? deadline.issue,
    shareTotal,
    sharesBalanced,
    shares,
    deposit: funds.value,
    depositIssue: funds.issue,
    wordCount,
    phraseRequired,
    phraseReady,
    issue,
    fields: issue ? null : { ...clock.value, ...people.value, value: vault ? 0n : funds.value, listedTokens: listed.value },
  };
}
