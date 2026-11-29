import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import { after, test } from 'node:test';
import {
  decryptPassphraseNote,
  decryptShardNote,
  encryptPassphraseNote,
  MAX_NOTE_BYTES,
  MAX_PASSPHRASE_NOTE_BYTES,
  MAX_SHARD_NOTE_BYTES,
  MAX_SHARES,
  noteMode,
  prepareShardNote,
} from '../src/recovery.js';
import { normalizePassphrase, vaultPassphraseHash } from '../src/passphrase.js';

function replaceGlobal(name, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  return () => {
    if (original) Object.defineProperty(globalThis, name, original);
    else delete globalThis[name];
  };
}

after(replaceGlobal('crypto', webcrypto));

function bytes(hex) {
  return Buffer.from(hex.slice(2), 'hex');
}

function editByte(hex, offset, value) {
  const modified = bytes(hex);
  modified[offset] = value ?? (modified[offset] ^ 1);
  return `0x${modified.toString('hex')}`;
}

function editShare(share, index, value) {
  const fields = share.split('.');
  fields[index] = value;
  return fields.join('.');
}

function damageShareValue(share) {
  const value = share.split('.')[5];
  return editShare(share, 5, `${value[0] === 'a' ? 'b' : 'a'}${value.slice(1)}`);
}

async function openAesGcm(hex, headerLength, key) {
  const raw = bytes(hex);
  const header = raw.subarray(0, headerLength);
  const plaintext = await webcrypto.subtle.decrypt({
    name: 'AES-GCM',
    iv: header.subarray(-12),
    additionalData: header,
    tagLength: 128,
  }, key, raw.subarray(headerLength));
  return Buffer.from(plaintext).toString('utf8');
}

test('passphrase notes use AES-256-GCM and PBKDF2-SHA256 with fresh salts and IVs', async () => {
  const note = '\ufeffLook in the blue folder. 🔑\nLínea 2.';
  const passphrase = ' hummingbird méandre  ';
  const hex = await encryptPassphraseNote(note, passphrase);
  const second = await encryptPassphraseNote(note, passphrase);
  assert.match(hex, /^0x4f4c0101[0-9a-f]+$/);
  assert.equal(noteMode(hex), 'passphrase');
  assert.notDeepEqual(bytes(hex).subarray(4, 20), bytes(second).subarray(4, 20));
  assert.notDeepEqual(bytes(hex).subarray(20, 32), bytes(second).subarray(20, 32));
  assert.equal(await decryptPassphraseNote(hex, passphrase), note);

  // Independently derive the specified key and decrypt the serialized envelope.
  const material = await webcrypto.subtle.importKey('raw', new TextEncoder().encode(passphrase),
    'PBKDF2', false, ['deriveKey']);
  const key = await webcrypto.subtle.deriveKey({
    name: 'PBKDF2', hash: 'SHA-256', salt: bytes(hex).subarray(4, 20), iterations: 600_000,
  }, material, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  assert.equal(await openAesGcm(hex, 32, key), note);

  await assert.rejects(encryptPassphraseNote(note, ''), /Enter a passphrase/);
  await assert.rejects(decryptPassphraseNote(hex, passphrase.trim()), /Could not decrypt/);
  await assert.rejects(decryptPassphraseNote(editByte(hex, bytes(hex).length - 1), passphrase), /Could not decrypt/);
  await assert.rejects(decryptShardNote(hex, []), /not a valid shard note/);
});

test('the same typed words confirm the vault and open its passphrase note', async () => {
  const fromOwner = '  cedar  órbit cobalt  ';
  const fromBeneficiary = 'cedar  órbit cobalt';
  const note = 'A note for the people I chose.';
  const encrypted = await encryptPassphraseNote(note, normalizePassphrase(fromOwner));
  assert.equal(vaultPassphraseHash(fromOwner), vaultPassphraseHash(fromBeneficiary));
  assert.equal(await decryptPassphraseNote(encrypted, normalizePassphrase(fromBeneficiary)), note);
});

test('any three of five distinct shares recover independently of order', async () => {
  const note = 'Three heirs can open this, in any order. 🔑';
  const { encryptedNote, shares } = await prepareShardNote(note, 3, 5);
  assert.match(encryptedNote, /^0x4f4c0102[0-9a-f]+$/);
  assert.equal(noteMode(encryptedNote), 'shards');
  assert.equal(shares.length, 5);
  const setId = bytes(encryptedNote).subarray(4, 20).toString('hex');
  assert.deepEqual([...bytes(encryptedNote).subarray(20, 22)], [3, 5]);
  shares.forEach((share, i) => {
    assert.match(share, new RegExp(`^OL1S\\.${setId}\\.3\\.5\\.${i + 1}\\.[0-9a-f]{64}$`));
  });
  assert.equal(bytes(encryptedNote).length, Buffer.byteLength(note, 'utf8') + 50);
  for (let i = 0; i < shares.length; i += 1) {
    for (let j = i + 1; j < shares.length; j += 1) {
      for (let k = j + 1; k < shares.length; k += 1) {
        assert.equal(await decryptShardNote(encryptedNote, [shares[k], shares[i], shares[j]]), note);
      }
    }
  }
  assert.equal(await decryptShardNote(encryptedNote, [...shares].reverse()), note);
  await assert.rejects(decryptShardNote(encryptedNote, [shares[4], shares[0]]), /At least 3/);
  await assert.rejects(decryptPassphraseNote(encryptedNote, 'anything'), /not a valid passphrase note/);
});

test('share values match a known GF(256) polynomial and reconstruct the AES key', async () => {
  // Alternate 53 + ca*x + 83*x² and b7 + 57*x + 13*x², reducing modulo 0x11b.
  const rawKey = Uint8Array.from({ length: 32 }, (_, i) => (i % 2 ? 0xb7 : 0x53));
  const coefficients = Uint8Array.from({ length: 64 }, (_, i) => {
    if (i < 32) return i % 2 ? 0x57 : 0xca;
    return i % 2 ? 0x13 : 0x83;
  });
  const restoreCrypto = replaceGlobal('crypto', {
    subtle: webcrypto.subtle,
    getRandomValues(array) {
      if (array.length === 32) array.set(rawKey);
      else if (array.length === 64) array.set(coefficients);
      else webcrypto.getRandomValues(array);
      return array;
    },
  });
  let encryptedNote;
  let shares;
  const note = 'GF(256) fixture';
  try {
    ({ encryptedNote, shares } = await prepareShardNote(note, 3, 5));
  } finally {
    restoreCrypto();
  }
  assert.deepEqual(shares.map((share) => share.split('.')[5]),
    ['1af3', 'e655', 'af11', 'bedb', 'f79f'].map((pair) => pair.repeat(16)));
  const key = await webcrypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['decrypt']);
  assert.equal(await openAesGcm(encryptedNote, 34, key), note);
  assert.equal(await decryptShardNote(encryptedNote, [shares[4], shares[1], shares[3]]), note);
});

test('recovery refuses invalid, duplicate, different-set, and corrupt shares', async () => {
  const { encryptedNote, shares } = await prepareShardNote('Same note, different sets', 2, 4);
  const other = await prepareShardNote('Same note, different sets', 2, 4);
  assert.notDeepEqual(bytes(encryptedNote).subarray(4, 20), bytes(other.encryptedNote).subarray(4, 20));
  assert.notDeepEqual(bytes(encryptedNote).subarray(22, 34), bytes(other.encryptedNote).subarray(22, 34));

  await assert.rejects(decryptShardNote(encryptedNote, shares.join('\n')), /one per line/);
  await assert.rejects(decryptShardNote(encryptedNote, Array(MAX_SHARES + 1).fill(shares[0])), /Too many/);
  await assert.rejects(decryptShardNote(encryptedNote, [shares[0], shares[0]]), /Duplicate/);
  await assert.rejects(decryptShardNote(encryptedNote, [shares[0], damageShareValue(shares[0])]), /Duplicate/);
  await assert.rejects(decryptShardNote(encryptedNote, [shares[0], other.shares[1]]), /different set/);
  await assert.rejects(decryptShardNote(encryptedNote, [shares[0], editShare(shares[1], 2, '3')]), /wrong threshold/);
  await assert.rejects(decryptShardNote(encryptedNote, [shares[0], editShare(shares[1], 3, '5')]), /wrong threshold or count/);
  for (const invalid of [
    null, `${shares[1]}\n`, ` ${shares[1]}`, shares[1].slice(0, -2), `${shares[1]}aa`,
    editShare(shares[1], 0, 'OL2S'), editShare(shares[1], 1, '0'.repeat(31)),
    editShare(shares[1], 2, '02'), editShare(shares[1], 4, '0'), editShare(shares[1], 4, '5'),
    editShare(shares[1], 5, 'AA'.repeat(32)), editShare(shares[1], 5, 'z'.repeat(64)),
  ]) {
    await assert.rejects(decryptShardNote(encryptedNote, [shares[0], invalid]), /Invalid recovery share/);
  }
  await assert.rejects(decryptShardNote(encryptedNote, [shares[0], damageShareValue(shares[1])]), /Could not decrypt/);
  await assert.rejects(decryptShardNote(encryptedNote, [shares[0], shares[1], damageShareValue(shares[2])]), /do not agree/);
});

test('threshold mode authenticates ciphertext and shard-set metadata', async () => {
  const { encryptedNote, shares } = await prepareShardNote('Authenticated metadata', 2, 4);
  await assert.rejects(decryptShardNote(editByte(encryptedNote, 34), shares), /Could not decrypt/);
  await assert.rejects(decryptShardNote(editByte(encryptedNote, 22), shares), /Could not decrypt/);

  // Keep the key intact and make both the header and the exported shares agree
  // on the forged metadata; only the authentication tag should reject them.
  const newSet = editByte(encryptedNote, 4);
  const setId = bytes(newSet).subarray(4, 20).toString('hex');
  await assert.rejects(decryptShardNote(newSet, shares.map((s) => editShare(s, 1, setId))), /Could not decrypt/);
  const newK = editByte(encryptedNote, 20, 3);
  await assert.rejects(decryptShardNote(newK, shares.map((s) => editShare(s, 2, '3'))), /Could not decrypt/);
  const newN = editByte(encryptedNote, 21, 5);
  await assert.rejects(decryptShardNote(newN, shares.map((s) => editShare(s, 3, '5'))), /Could not decrypt/);
});

test('unrecognized and malformed envelopes are not treated as encrypted notes', async () => {
  const { encryptedNote, shares } = await prepareShardNote('', 2, 2);
  assert.equal(await decryptShardNote(encryptedNote, shares), '');
  for (const empty of [null, undefined, '0x']) assert.equal(noteMode(empty), 'none');
  for (const invalid of [
    '', 0, 'abcd', '0xa', '0xgg', '0x1234', '0x6c6567616379',
    `${encryptedNote}a\n`, `0x${'00'.repeat(MAX_NOTE_BYTES + 1)}`, encryptedNote.slice(0, -2),
    editByte(encryptedNote, 0, 0), editByte(encryptedNote, 2, 2), editByte(encryptedNote, 3, 0xff),
    editByte(encryptedNote, 20, 1), editByte(encryptedNote, 20, 3), editByte(encryptedNote, 21, 21),
  ]) {
    assert.equal(noteMode(invalid), 'unknown');
    await assert.rejects(decryptShardNote(invalid, shares), /not a valid shard note/);
  }
  await assert.rejects(decryptPassphraseNote('0x6c6567616379', 'pass'), /not a valid passphrase note/);
});

test('plaintext limits count UTF-8 bytes and the largest envelopes fit on chain', async () => {
  assert.equal(MAX_NOTE_BYTES, 8192);
  assert.equal(MAX_SHARES, 20);
  const atLimit = (n) => `${'é'.repeat(Math.floor(n / 2))}${'a'.repeat(n % 2)}`;
  const passNote = atLimit(MAX_PASSPHRASE_NOTE_BYTES);
  const encrypted = await encryptPassphraseNote(passNote, 'a passphrase');
  assert.equal(bytes(encrypted).length, MAX_NOTE_BYTES);
  assert.equal(await decryptPassphraseNote(encrypted, 'a passphrase'), passNote);
  await assert.rejects(encryptPassphraseNote(`${passNote}a`, 'a passphrase'), /UTF-8 bytes/);

  const shardNote = atLimit(MAX_SHARD_NOTE_BYTES);
  const { encryptedNote, shares } = await prepareShardNote(shardNote, MAX_SHARES, MAX_SHARES);
  assert.equal(bytes(encryptedNote).length, MAX_NOTE_BYTES);
  assert.equal(shares.length, MAX_SHARES);
  assert.equal(await decryptShardNote(encryptedNote, [...shares].reverse()), shardNote);
  await assert.rejects(prepareShardNote(`${shardNote}a`, 2, 2), /UTF-8 bytes/);
  for (const [k, n] of [[1, 2], [3, 2], [2, 21], [2.5, 4], [2, 4.5], ['2', 4], [2, '4']]) {
    await assert.rejects(prepareShardNote('note', k, n), /whole numbers/);
  }
});

test('a missing or insecure Web Crypto context reports a readable error', async () => {
  const restoreCrypto = replaceGlobal('crypto', undefined);
  try {
    assert.equal(noteMode('0x'), 'none');
    await assert.rejects(encryptPassphraseNote('note', 'pass'), /Web Crypto.*HTTPS or localhost/);
    await assert.rejects(prepareShardNote('note', 2, 2), /Web Crypto.*HTTPS or localhost/);
  } finally {
    restoreCrypto();
  }
  const { encryptedNote, shares } = await prepareShardNote('note', 2, 2);
  const restoreContext = replaceGlobal('isSecureContext', false);
  try {
    await assert.rejects(decryptShardNote(encryptedNote, shares), /Web Crypto.*HTTPS or localhost/);
  } finally {
    restoreContext();
  }
});
