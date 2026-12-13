import { createHash, createHmac, randomBytes, createCipheriv, createDecipheriv,
  scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

export const token = () => randomBytes(32).toString('base64url');
export const digest = s => createHash('sha256').update(s).digest('hex');
export const equal = (a,b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const derive = promisify(scrypt);
let active = 0;
export async function verifier(password, salt) {
  if (active >= 3) return null;
  ++active;
  try {
    return await derive(password, salt, 64, { N: 65536, r: 8, p: 2, maxmem: 96 * 1024 * 1024 });
  } finally { --active; }
}

export function vault(secret) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(secret || '')) throw Error('Set DATA_KEY using node server/keys.mjs');
  const deriveKey = purpose => createHmac('sha256', Buffer.from(secret, 'base64url')).update(purpose).digest();
  const enc = deriveKey('profile-and-bank-v1'), idx = deriveKey('username-v1');
  return {
    fingerprint: deriveKey('database-id-v1').toString('hex'),
    login: username => createHmac('sha256', idx).update(username.toLowerCase()).digest('hex'),
    seal(context, obj) {
      const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', enc, iv);
      cipher.setAAD(Buffer.from(context));
      const body = Buffer.concat([cipher.update(JSON.stringify(obj)), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
    },
    open(context, string) {
      const b = Buffer.from(string,'base64');
      const decipher = createDecipheriv('aes-256-gcm', enc, b.subarray(0,12));
      decipher.setAAD(Buffer.from(context));
      decipher.setAuthTag(b.subarray(12,28));
      return JSON.parse(Buffer.concat([decipher.update(b.subarray(28)),decipher.final()]).toString());
    }
  };
}
