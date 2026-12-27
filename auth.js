/**
 * AUREX Hub - Authentication, Password Hashing & Session Security Module
 * Uses Node.js built-in crypto (scryptSync + random salt + timingSafeEqual + SHA-256)
 */

const crypto = require('crypto');

const SCRYPT_KEYLEN = 64;

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, SCRYPT_KEYLEN).toString('hex');
  return { hash: derived, salt };
}

function verifyPassword(password, storedHash, salt) {
  if (!password || !storedHash || !salt) return false;
  try {
    const derived = crypto.scryptSync(String(password), salt, SCRYPT_KEYLEN);
    const storedBuf = Buffer.from(storedHash, 'hex');
    if (derived.length !== storedBuf.length) return false;
    return crypto.timingSafeEqual(derived, storedBuf);
  } catch (_) {
    return false;
  }
}

function generateSessionToken() {
  return crypto.randomBytes(32).toString('hex');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function generateApiKey() {
  const secretPart = crypto.randomBytes(24).toString('base64url');
  const fullKey = `aurx_live_${secretPart}`;
  const prefix = fullKey.slice(0, 16) + '...';
  const hash = hashToken(fullKey);
  return { fullKey, prefix, hash };
}

function sanitizeUser(user) {
  if (!user) return null;
  const { password_hash, password_salt, ...safe } = user;
  return safe;
}

function extractBearerToken(req) {
  const authHeader = req.headers['authorization'] || '';
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookieHeader = req.headers['cookie'] || '';
  const match = cookieHeader.match(/(?:^|;\s*)aurex_token=([^;]+)/);
  if (match) return decodeURIComponent(match[1]);
  return null;
}

function slugify(text) {
  return String(text || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\u0E00-\u0E7F]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || `item-${Date.now()}`;
}

module.exports = {
  hashPassword,
  verifyPassword,
  generateSessionToken,
  hashToken,
  generateApiKey,
  sanitizeUser,
  extractBearerToken,
  slugify,
};
