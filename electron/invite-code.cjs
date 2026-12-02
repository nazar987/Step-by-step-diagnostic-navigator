const { createHash, randomBytes } = require('node:crypto');

const LEGACY_PREFIX = 'DC1-';
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const SEED_LENGTH = 24;
const SEED_PATTERN = new RegExp(`^[${ALPHABET}]{${SEED_LENGTH}}$`);

function canonicalKey(key) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key)) return null;
  const decoded = Buffer.from(key, 'base64url');
  return decoded.length === 32 && decoded.toString('base64url') === key ? key : null;
}

function inviteDigest(seed) {
  return createHash('sha256').update('dc-duty-invite-v2:' + seed, 'ascii').digest();
}

function encodeKey(seed, digest) {
  // Keep the 120-bit seed recoverable so the host can re-display its invitation after a restart.
  return Buffer.concat([Buffer.from(seed, 'ascii'), digest.subarray(0, 8)]).toString('base64url');
}

function checkCharacter(digest) {
  return ALPHABET[digest[0] & 31];
}

function newInviteKey() {
  const seed = Array.from(randomBytes(SEED_LENGTH), byte => ALPHABET[byte & 31]).join('');
  return encodeKey(seed, inviteDigest(seed));
}

function inviteFromKey(key) {
  const seed = Buffer.from(key, 'base64url').toString('latin1', 0, SEED_LENGTH);
  if (SEED_PATTERN.test(seed)) {
    const digest = inviteDigest(seed);
    if (encodeKey(seed, digest) === key) {
      return (seed + checkCharacter(digest)).match(/.{5}/g).join('-');
    }
  }
  return LEGACY_PREFIX + key;
}

function keyFromInvite(value) {
  if (typeof value !== 'string') return null;
  const invite = value.trim();
  if (invite.startsWith(LEGACY_PREFIX)) {
    const key = canonicalKey(invite.slice(LEGACY_PREFIX.length));
    if (key) return key;
  }
  if (value.length > 128 || !/^[A-Za-z0-9\x09-\x0d -]+$/.test(value)) return null;

  const compact = value.replace(/[\x09-\x0d -]/g, '').toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1');
  if (compact.length !== SEED_LENGTH + 1) return null;
  const seed = compact.slice(0, SEED_LENGTH);
  if (!SEED_PATTERN.test(seed)) return null;
  const digest = inviteDigest(seed);
  return compact.at(-1) === checkCharacter(digest) ? encodeKey(seed, digest) : null;
}

module.exports = { canonicalKey, newInviteKey, inviteFromKey, keyFromInvite };
