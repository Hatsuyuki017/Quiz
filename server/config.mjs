import { mailer, mailLimits } from './mail.mjs';
import { createHash } from 'node:crypto';
import { digest } from './secrets.mjs';

function httpsOrigin(value, name) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.origin !== value) throw Error('Invalid ' + name);
  return url.origin;
}

export function readConfig(env) {
  const url = new URL(env.APP_ORIGIN || 'http://127.0.0.1:8787');
  const secure = url.protocol === 'https:';
  if (url.origin !== (env.APP_ORIGIN || url.origin) ||
      (!secure && !(url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname)))) {
    throw Error('APP_ORIGIN must be an HTTPS origin without a path or a local loopback origin');
  }
  if (env.OWNER_SETUP_HASH && !/^[a-f0-9]{64}$/.test(env.OWNER_SETUP_HASH)) throw Error('Invalid OWNER_SETUP_HASH');
  if (env.RENDER && !secure) throw Error('Set APP_ORIGIN to the HTTPS account site');
  if (env.OWNER_ACTIVATION_CODE && (env.OWNER_SETUP_HASH || env.OWNER_ACTIVATION_CODE.length < 32)) {
    throw Error('Use a single owner activation secret with at least 32 random characters');
  }
  // Accept a host-generated secret without putting its value in Git or deployment logs.
  if (env.RENDER_DATA_SECRET && (env.DATA_KEY || env.RENDER_DATA_SECRET.length < 32 ||
      env.RENDER_DATA_SECRET === env.OWNER_ACTIVATION_CODE)) throw Error('Use a distinct random data secret of at least 32 characters');
  const key = env.RENDER_DATA_SECRET ?
    createHash('sha256').update('quiz-ledger/data-key/v1\0').update(env.RENDER_DATA_SECRET).digest('base64url') : env.DATA_KEY;
  const publicOrigin = env.PUBLIC_API_ORIGIN ? httpsOrigin(env.PUBLIC_API_ORIGIN, 'PUBLIC_API_ORIGIN') : url.origin;
  // Only the production deployment has additional account hosts.
  // Neither a forwarded hostname nor a different Render instance grants access.
  const renderOrigin = env.RENDER && url.origin === 'https://account.hatsuyuki.app' &&
    env.RENDER_EXTERNAL_HOSTNAME === 'hatsuyuki-backend.onrender.com' &&
    publicOrigin !== 'https://hatsuyuki-backend.onrender.com'
    ? 'https://hatsuyuki-backend.onrender.com' : null;
  // The new host shares the production ledger, never browser cookies. The
  // public catalogue origin must never be promoted to an account host.
  const omniOrigin = renderOrigin && publicOrigin !== 'https://omnii.dev' ? 'https://omnii.dev' : null;
  return {
    revision: env.RENDER && /^[a-f0-9]{40}$/.test(env.RENDER_GIT_COMMIT || '') ? env.RENDER_GIT_COMMIT : null,
    origin: url.origin, renderOrigin, omniOrigin, secure, sendMail:mailer(env,secure),
    mailPaused: env.MAIL_PAUSED === '1', mailLimits: mailLimits(env.QL_MAIL),
    directoryQueueCap: Number(env.DIRECTORY_QUEUE_CAP) || 200,
    key, ownerHash: env.OWNER_ACTIVATION_CODE ? digest(env.OWNER_ACTIVATION_CODE) : env.OWNER_SETUP_HASH,
    publicOrigin,
    pages: 'https://study.hatsuyuki.app/'
  };
}
