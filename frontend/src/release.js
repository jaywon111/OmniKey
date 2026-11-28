import { horizon } from './model.js';

// Eligibility and retries advance only with confirmed Base block timestamps.
export function vaultReleaseState(vault) {
  const { lastActiveAt, intervalSeconds, graceSeconds, blockTime, status, releaseVersion, settlementRequested, retryAt = 0 } = vault;
  const times = horizon(lastActiveAt, intervalSeconds, graceSeconds);
  const eligible = blockTime >= times.eligible;
  const requested = settlementRequested || retryAt > 0;
  let kind;
  if (status === 3) kind = 'distributed';
  else if (status === 4) kind = 'closed';
  else if (releaseVersion !== 1) kind = 'unavailable';
  else if (requested) kind = 'pending';
  else if (eligible) kind = 'eligible';
  else kind = blockTime >= times.grace ? 'grace' : 'waiting';

  return {
    kind,
    times,
    warningRecorded: status === 1,
    canRequest: kind === 'eligible' || (kind === 'pending' && eligible && retryAt > 0 && blockTime >= retryAt),
  };
}
