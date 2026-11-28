import { CHAINS } from './config.js';
import { durationText, percent, routeUrl } from './model.js';

const vaultNetwork = CHAINS.baseSepolia.name;
const watcherNetwork = CHAINS.reactiveLasna.name;

// Build from public fields only. The URL drops the incoming query and fragment.
export function beneficiaryHandoff(location, { id, contractAddress, releaseVersion, intervalSeconds, graceSeconds, mode, index = null, shareBps, ticket = '' }) {
  const specific = index !== null;
  const publicTicket = specific ? ticket : '';
  const url = routeUrl(location, { view: 'beneficiary', id: String(id), person: index, ticket: publicTicket, contractAddress });
  const title = `OmniKey beneficiary details · Vault #${id}`;
  const schedule = [
    ['Check-in every', durationText(intervalSeconds, 4)],
    ['Grace buffer', graceSeconds ? durationText(graceSeconds, 4) : 'None'],
  ];
  const noteStep = {
    passphrase: 'To open the protected note, enter the passphrase privately and choose Open private note. That opens it on your device.',
    shards: 'To open the protected note, gather the required recovery shares from the same set and combine them on your device.',
    unknown: 'This note uses a format OmniKey can’t open. Ask the vault owner how to open it.',
    none: 'No private note is saved for this vault. If one is added, it opens on your device using its passphrase or matching recovery shares.',
  }[mode];
  const summary = [
    title,
    `Test networks: ${vaultNetwork} (vault) and ${watcherNetwork} (watcher).`,
    ...(specific ? [`Beneficiary ${index + 1}: ${percent(shareBps)} listed share.`] : []),
    ...schedule.map(([label, value]) => `${label}: ${value}`),
    `Each check-in restarts the clock. ${releaseVersion === 0 ? 'Automated release is unavailable for this vault.' : graceSeconds ? 'If a check-in is missed, the grace buffer comes next. Anyone can request release after it ends.' : 'With no grace buffer, anyone can request release once a check-in is due.'}`,
    '',
    '1. Open the link to see the current plan and release status. Timing and shares may change after this summary is sent.',
    publicTicket ? `2. Check claim ticket #${publicTicket} in OmniKey. It records a listed wallet; it does not withdraw funds.` : '2. If you received a claim ticket number, check it in OmniKey. It records a listed wallet; it does not withdraw funds.',
    '3. If you received a passphrase, you can check it against the vault. This check shares the phrase with the network provider, so use it only if you intend to verify it.',
    ...(noteStep ? [`4. ${noteStep}`] : []),
    '',
    releaseVersion === 0 ? 'The owner can close this vault to recover remaining deposits.' : 'Reactive delivers the release to the vault, which pays the listed wallets. There is no separate claim transaction.',
    'Exchange passphrases and recovery shares separately, in private.',
  ].join('\n');
  return { title, url, summary, schedule, vaultNetwork, watcherNetwork, text: `${summary}\n\n${url}` };
}
