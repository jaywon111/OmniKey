import { BPS, parseEth, parsePercent, validateBeneficiaries, validateTiming, walletAddress } from './model.js';

export const NOTE_MAX_BYTES = 8_000; // Plaintext budget below the contract's 8,192-byte payload limit.

export function validateNote(note) {
  if (!note.trim()) throw new Error('Write the private note you want to save.');
  if (new TextEncoder().encode(note).length > NOTE_MAX_BYTES) throw new Error('Shorten your private note to fit the 8,000-byte limit.');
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
  const recovery = check('recovery', () => {
    const phraseIsValid = phrase.trim() === phrase && [...phrase].length >= 16;
    if ((!vault || phrase || noteChoice === 'passphrase') && !phraseIsValid) {
      throw new Error('Use a passphrase with at least 16 characters and no spaces at the start or end.');
    }
    if (phrase && noteChoice === 'keep' && previousMode !== 'shards') throw new Error('Replace or remove the existing recovery data before changing the passphrase.');
    if (noteChoice === 'passphrase' || noteChoice === 'shards') validateNote(note);
    if (noteChoice === 'shards' && (!prepared || !sharesSaved)) throw new Error('Make the recovery shares and confirm you’ve saved them privately.');
  });
  const issue = [clock, deadline, people, funds, listed, recovery].find(result => result.issue)?.issue;
  return {
    clock: clock.value,
    shareTotal,
    sharesBalanced,
    deposit: funds.value,
    issue,
    fields: issue ? null : { ...clock.value, ...people.value, value: vault ? 0n : funds.value, listedTokens: listed.value },
  };
}
