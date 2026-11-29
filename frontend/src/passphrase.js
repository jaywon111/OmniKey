import { keccak256 } from 'ethers';

export function normalizePassphrase(value) {
  return value.trim();
}

export function vaultPassphraseHash(value) {
  // Match Solidity's keccak256(abi.encodePacked(passphrase)) over the same
  // UTF-8 words that the browser uses to encrypt the note.
  return keccak256(new TextEncoder().encode(normalizePassphrase(value)));
}
