import { normalizePassphrase } from './passphrase.js';
// Version 1 binary envelope (encoded as 0x-prefixed hex):
//   "OL" | version | mode | salt or share set ID (16 bytes) | [k | n] | IV (12 bytes)
//   | AES-GCM ciphertext | tag (16 bytes)
// k and n are present only in threshold mode. The whole header is authenticated.
const PREFIX = [0x4f, 0x4c, 1];
const PASSPHRASE_MODE = 1;
const SHARD_MODE = 2;
const PREFIX_BYTES = PREFIX.length + 1;
const METADATA_END = PREFIX_BYTES + 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const PASSPHRASE_HEADER_BYTES = METADATA_END + IV_BYTES;
const SHARD_HEADER_BYTES = METADATA_END + 2 + IV_BYTES;
const PBKDF2_ITERATIONS = 600_000;

export const MAX_NOTE_BYTES = 8192;
export const MAX_PASSPHRASE_NOTE_BYTES = MAX_NOTE_BYTES - PASSPHRASE_HEADER_BYTES - TAG_BYTES;
export const MAX_SHARD_NOTE_BYTES = MAX_NOTE_BYTES - SHARD_HEADER_BYTES - TAG_BYTES;
export const MAX_SHARES = 20;

// Private export format: OL1S.<set id>.<k>.<n>.<index>.<32-byte share>.
// Decimal integers are canonical; the set ID and share are lowercase hex.
const SHARE_PATTERN = /^OL1S\.([0-9a-f]{32})\.([1-9][0-9]?)\.([1-9][0-9]?)\.([1-9][0-9]?)\.([0-9a-f]{64})$/;

function getWebCrypto() {
  const crypto = globalThis.crypto;
  if (globalThis.isSecureContext === false || !crypto?.subtle || typeof crypto.getRandomValues !== 'function') {
    throw new Error('Web Crypto is unavailable. Use HTTPS or localhost.');
  }
  return crypto;
}

function toHex(bytes) {
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

function fromHex(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  }
  return bytes;
}

function validThreshold(k, n) {
  return Number.isInteger(k) && Number.isInteger(n) && k >= 2 && k <= n && n <= MAX_SHARES;
}

function freshHeader(crypto, mode, k, n) {
  const header = new Uint8Array(mode === SHARD_MODE ? SHARD_HEADER_BYTES : PASSPHRASE_HEADER_BYTES);
  header.set([...PREFIX, mode]);
  crypto.getRandomValues(header.subarray(PREFIX_BYTES, METADATA_END));
  if (mode === SHARD_MODE) {
    header[METADATA_END] = k;
    header[METADATA_END + 1] = n;
  }
  crypto.getRandomValues(header.subarray(-IV_BYTES));
  return header;
}

function parseEnvelope(hex) {
  if (typeof hex !== 'string' || !hex.startsWith('0x') || hex.length % 2 !== 0
      || hex.length > 2 + 2 * MAX_NOTE_BYTES) return null;
  const payload = hex.slice(2);
  if (/[^0-9a-f]/i.test(payload)) return null;
  const bytes = fromHex(payload);
  if (PREFIX.some((byte, i) => bytes[i] !== byte)) return null;

  const mode = bytes[PREFIX.length];
  if (mode !== PASSPHRASE_MODE && mode !== SHARD_MODE) return null;
  const headerSize = mode === SHARD_MODE ? SHARD_HEADER_BYTES : PASSPHRASE_HEADER_BYTES;
  if (bytes.length < headerSize + TAG_BYTES) return null;

  const header = bytes.subarray(0, headerSize);
  const ciphertext = bytes.subarray(headerSize);
  if (mode === PASSPHRASE_MODE) return { mode, header, ciphertext };

  const k = header[METADATA_END];
  const n = header[METADATA_END + 1];
  if (!validThreshold(k, n)) return null;
  return { mode, header, ciphertext, k, n };
}

// This identifies the format only. The note isn't authenticated until decrypting.
export function noteMode(hex) {
  if (hex == null || hex === '0x') return 'none';
  const envelope = parseEnvelope(hex);
  if (envelope?.mode === PASSPHRASE_MODE) return 'passphrase';
  if (envelope?.mode === SHARD_MODE) return 'shards';
  return 'unknown';
}

function encodeNote(note, maxBytes) {
  if (typeof note !== 'string') throw new Error('Enter a recovery note as text.');
  const tooLong = () => new Error(`Recovery note must be at most ${maxBytes} UTF-8 bytes.`);
  if (note.length > maxBytes) throw tooLong();
  const bytes = new TextEncoder().encode(note);
  if (bytes.length > maxBytes) {
    bytes.fill(0);
    throw tooLong();
  }
  return bytes;
}

function requirePassphrase(passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length === 0) throw new Error('Enter a passphrase.');
}

async function derivePassphraseKey(crypto, passphrase, header, usage) {
  const passwordBytes = new TextEncoder().encode(normalizePassphrase(passphrase));
  try {
    const material = await crypto.subtle.importKey('raw', passwordBytes, 'PBKDF2', false, ['deriveKey']);
    return await crypto.subtle.deriveKey({
      name: 'PBKDF2',
      hash: 'SHA-256',
      iterations: PBKDF2_ITERATIONS,
      salt: header.subarray(PREFIX_BYTES, METADATA_END),
    }, material, { name: 'AES-GCM', length: KEY_BYTES * 8 }, false, [usage]);
  } finally {
    passwordBytes.fill(0);
  }
}

function aesParameters(header) {
  return { name: 'AES-GCM', iv: header.subarray(-IV_BYTES), additionalData: header, tagLength: TAG_BYTES * 8 };
}

async function encryptEnvelope(crypto, key, header, plaintext) {
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(aesParameters(header), key, plaintext));
  return `0x${toHex(header)}${toHex(ciphertext)}`;
}

async function decryptEnvelope(crypto, key, { header, ciphertext }) {
  const plaintext = new Uint8Array(await crypto.subtle.decrypt(aesParameters(header), key, ciphertext));
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(plaintext);
  } finally {
    plaintext.fill(0);
  }
}

export async function encryptPassphraseNote(note, passphrase) {
  requirePassphrase(passphrase);
  const crypto = getWebCrypto();
  const plaintext = encodeNote(note, MAX_PASSPHRASE_NOTE_BYTES);
  try {
    const header = freshHeader(crypto, PASSPHRASE_MODE);
    const key = await derivePassphraseKey(crypto, passphrase, header, 'encrypt');
    return await encryptEnvelope(crypto, key, header, plaintext);
  } catch {
    throw new Error('Could not encrypt the recovery note.');
  } finally {
    plaintext.fill(0);
  }
}

export async function decryptPassphraseNote(hex, passphrase) {
  const envelope = parseEnvelope(hex);
  if (envelope?.mode !== PASSPHRASE_MODE) throw new Error('This is not a valid passphrase note.');
  requirePassphrase(passphrase);
  const crypto = getWebCrypto();
  try {
    const key = await derivePassphraseKey(crypto, passphrase, envelope.header, 'decrypt');
    return await decryptEnvelope(crypto, key, envelope);
  } catch {
    throw new Error('Could not decrypt the note. Check the passphrase.');
  }
}

// GF(2^8) with the AES irreducible polynomial x^8 + x^4 + x^3 + x + 1.
function gfMultiply(a, b) {
  let product = 0;
  for (let bit = 0; bit < 8; bit += 1) {
    product ^= a & -(b & 1);
    a = ((a << 1) & 0xff) ^ (0x1b & -(a >>> 7));
    b >>>= 1;
  }
  return product;
}

// For a nonzero field element a, a^254 = a^-1.
function gfInverse(a) {
  let inverse = 1;
  for (let exponent = 254; exponent > 0; exponent >>>= 1) {
    if (exponent & 1) inverse = gfMultiply(inverse, a);
    a = gfMultiply(a, a);
  }
  return inverse;
}

function splitKey(crypto, key, setId, k, n) {
  const coefficients = new Uint8Array((k - 1) * KEY_BYTES);
  const value = new Uint8Array(KEY_BYTES);
  try {
    // Each key byte is the constant term of an independent polynomial. The
    // other coefficients are sampled uniformly, including zero.
    crypto.getRandomValues(coefficients);
    const shares = [];
    for (let x = 1; x <= n; x += 1) {
      for (let byte = 0; byte < KEY_BYTES; byte += 1) {
        let y = 0;
        for (let i = k - 2; i >= 0; i -= 1) {
          y = gfMultiply(y, x) ^ coefficients[i * KEY_BYTES + byte];
        }
        value[byte] = gfMultiply(y, x) ^ key[byte];
      }
      shares.push(`OL1S.${setId}.${k}.${n}.${x}.${toHex(value)}`);
    }
    return shares;
  } finally {
    coefficients.fill(0);
    value.fill(0);
  }
}

export async function prepareShardNote(note, k, n) {
  if (!validThreshold(k, n)) throw new Error(`Use whole numbers with 2 ≤ k ≤ n ≤ ${MAX_SHARES}.`);
  const crypto = getWebCrypto();
  const plaintext = encodeNote(note, MAX_SHARD_NOTE_BYTES);
  const rawKey = new Uint8Array(KEY_BYTES);
  try {
    crypto.getRandomValues(rawKey);
    const header = freshHeader(crypto, SHARD_MODE, k, n);
    const key = await crypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['encrypt']);
    const encryptedNote = await encryptEnvelope(crypto, key, header, plaintext);
    const setId = toHex(header.subarray(PREFIX_BYTES, METADATA_END));
    return { encryptedNote, shares: splitKey(crypto, rawKey, setId, k, n) };
  } catch {
    throw new Error('Could not prepare the recovery shares.');
  } finally {
    rawKey.fill(0);
    plaintext.fill(0);
  }
}

function parseShares(shares, envelope) {
  if (!Array.isArray(shares)) throw new Error('Enter recovery shares one per line.');
  if (shares.length > MAX_SHARES) throw new Error('Too many recovery shares.');
  const setId = toHex(envelope.header.subarray(PREFIX_BYTES, METADATA_END));
  const seen = new Set();
  const parsed = [];
  for (const share of shares) {
    const match = typeof share === 'string' ? SHARE_PATTERN.exec(share) : null;
    if (!match || match[0] !== share) throw new Error('Invalid recovery share.');
    const [, id, threshold, count, coordinate, value] = match;
    const k = Number(threshold);
    const n = Number(count);
    const index = Number(coordinate);
    if (!validThreshold(k, n) || index > n) throw new Error('Invalid recovery share.');
    if (id !== setId) throw new Error('A recovery share is from a different set.');
    if (k !== envelope.k || n !== envelope.n) throw new Error('A recovery share has the wrong threshold or count.');
    if (seen.has(index)) throw new Error('Duplicate recovery share.');
    seen.add(index);
    parsed.push({ index, value });
  }
  if (parsed.length < envelope.k) throw new Error(`At least ${envelope.k} different recovery shares are required.`);
  return parsed;
}

// Lagrange interpolation with XOR as field addition. Distinct share indices
// make the denominators nonzero. Interpolating at x=0 recovers the key.
function interpolateAt(shares, x, output) {
  output.fill(0);
  for (const share of shares) {
    let numerator = 1;
    let denominator = 1;
    for (const other of shares) {
      if (share.index === other.index) continue;
      numerator = gfMultiply(numerator, x ^ other.index);
      denominator = gfMultiply(denominator, share.index ^ other.index);
    }
    const weight = gfMultiply(numerator, gfInverse(denominator));
    for (let byte = 0; byte < KEY_BYTES; byte += 1) {
      output[byte] ^= gfMultiply(share.bytes[byte], weight);
    }
  }
}

function recombineKey(shares, k, rawKey) {
  const basis = shares.slice(0, k);
  const expected = new Uint8Array(KEY_BYTES);
  try {
    // Don't silently ignore corrupt extra shares if more than k were pasted.
    for (let i = k; i < shares.length; i += 1) {
      interpolateAt(basis, shares[i].index, expected);
      let difference = 0;
      for (let byte = 0; byte < KEY_BYTES; byte += 1) difference |= expected[byte] ^ shares[i].bytes[byte];
      if (difference !== 0) throw new Error('The recovery shares do not agree.');
    }
    interpolateAt(basis, 0, rawKey);
  } finally {
    expected.fill(0);
  }
}

export async function decryptShardNote(hex, shares) {
  const envelope = parseEnvelope(hex);
  if (envelope?.mode !== SHARD_MODE) throw new Error('This is not a valid shard note.');
  const parsed = parseShares(shares, envelope);
  const crypto = getWebCrypto();
  const decoded = parsed.map(({ index, value }) => ({ index, bytes: fromHex(value) }));
  const rawKey = new Uint8Array(KEY_BYTES);
  try {
    recombineKey(decoded, envelope.k, rawKey);
    try {
      const key = await crypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['decrypt']);
      return await decryptEnvelope(crypto, key, envelope);
    } catch {
      throw new Error('Could not decrypt the note. Check the recovery shares.');
    }
  } finally {
    rawKey.fill(0);
    for (const share of decoded) share.bytes.fill(0);
  }
}

async function deriveBeneficiaryKey(crypto, vaultSeed, beneficiaryAddress, saltHex) {
  const normalizedAddr = String(beneficiaryAddress || "").trim().toLowerCase();
  const encoder = new TextEncoder();
  const material = await crypto.subtle.importKey(
    "raw",
    encoder.encode(`OmniKey-Beneficiary-v1|${vaultSeed}|${normalizedAddr}`),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      iterations: 250_000,
      salt: fromHex(saltHex),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function encryptShareForBeneficiary(shareText, beneficiaryAddress, vaultSeed = "omnikey-vault") {
  const crypto = getWebCrypto();
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const ivBytes = crypto.getRandomValues(new Uint8Array(12));
  const saltHex = toHex(saltBytes);
  const key = await deriveBeneficiaryKey(crypto, vaultSeed, beneficiaryAddress, saltHex);
  const cipherBuffer = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: ivBytes },
    key,
    new TextEncoder().encode(shareText)
  );
  return JSON.stringify({
    v: 1,
    to: String(beneficiaryAddress || "").trim().toLowerCase(),
    salt: saltHex,
    iv: toHex(ivBytes),
    ct: toHex(new Uint8Array(cipherBuffer)),
  });
}

export async function decryptShareForBeneficiary(payloadOrJson, beneficiaryAddress, vaultSeed = "omnikey-vault") {
  const crypto = getWebCrypto();
  const pkg = typeof payloadOrJson === "string" ? JSON.parse(payloadOrJson) : payloadOrJson;
  if (!pkg || pkg.v !== 1 || !pkg.salt || !pkg.iv || !pkg.ct) {
    throw new Error("Invalid encrypted beneficiary share payload.");
  }
  const key = await deriveBeneficiaryKey(crypto, vaultSeed, beneficiaryAddress, pkg.salt);
  const plainBuffer = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromHex(pkg.iv) },
    key,
    fromHex(pkg.ct)
  );
  return new TextDecoder().decode(plainBuffer);
}
