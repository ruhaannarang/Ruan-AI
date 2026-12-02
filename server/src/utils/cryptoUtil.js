import crypto from 'node:crypto';
import { config } from '../config/index.js';

const SALT = 'ruan-ai-integration-vault-v1';

/**
 * Derives a deterministic 32-byte AES-256-GCM key from INTEGRATION_ENCRYPTION_KEY or SESSION_SECRET.
 * Never logs or exposes the key.
 * @returns {Buffer}
 */
function getEncryptionKey() {
  const configured = config.integrations?.encryptionKey?.trim();
  if (configured && /^[0-9a-fA-F]{64}$/.test(configured)) {
    return Buffer.from(configured, 'hex');
  }
  const secret = configured || config.auth.sessionSecret || 'ruan-auth-dev-secret-key-change-in-production';
  return crypto.scryptSync(secret, SALT, 32);
}

/**
 * Encrypts a JSON-serializable object using AES-256-GCM.
 * Format: v1:<iv_b64>:<tag_b64>:<ciphertext_b64>
 *
 * @param {any} payload
 * @returns {string}
 */
export function encryptSecretJson(payload) {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);

  const plaintext = JSON.stringify(payload);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `v1:${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * Decrypts a payload previously encrypted by encryptSecretJson.
 *
 * @param {string} token
 * @returns {any}
 */
export function decryptSecretJson(token) {
  if (!token || typeof token !== 'string') {
    throw new Error('Missing encrypted payload');
  }

  const parts = token.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Unsupported encrypted payload format');
  }

  const key = getEncryptionKey();
  const iv = Buffer.from(parts[1], 'base64');
  const authTag = Buffer.from(parts[2], 'base64');
  const ciphertext = Buffer.from(parts[3], 'base64');

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(decrypted.toString('utf8'));
}

