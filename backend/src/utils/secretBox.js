import crypto from 'crypto';
import { config } from '../config/index.js';

/**
 * 以 AES-256-GCM 加密短字串（例如使用者暫時交給背景工作的 API Key），
 * 避免明文存在資料庫。金鑰來自 JOB_ENCRYPTION_KEY，未設定時沿用 JWT/Session 簽章密鑰。
 */
function deriveKey(secret) {
  return crypto.createHash('sha256').update(String(secret)).digest();
}

export function encryptJson(value, secret = config.jobs.encryptionKey) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(secret), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64'), tag.toString('base64'), data.toString('base64')].join('.');
}

export function decryptJson(payload, secret = config.jobs.encryptionKey) {
  if (!payload) return null;
  const [version, iv, tag, data] = String(payload).split('.');
  if (version !== 'v1' || !iv || !tag || !data) throw new Error('INVALID_PAYLOAD');
  const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(secret), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  const plain = Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]);
  return JSON.parse(plain.toString('utf8'));
}
