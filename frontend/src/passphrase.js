import { keccak256 } from 'ethers';

export function normalizePassphrase(value) {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function vaultPassphraseHash(value) {
  return keccak256(new TextEncoder().encode(normalizePassphrase(value)));
}
