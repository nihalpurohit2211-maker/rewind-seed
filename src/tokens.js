import { createHmac, randomBytes } from 'node:crypto';
import { loadConfig } from './config.js';
export const hashToken = (token, secret = loadConfig().tokenSecret) => 'h1:' + createHmac('sha256', secret).update(token).digest('hex');
export const newToken = (prefix) => `${prefix}_${randomBytes(24).toString('base64url')}`;
export const authorityOf = (storedHash) => storedHash.slice(0, 15);   // 'h1:' + 12 hex
