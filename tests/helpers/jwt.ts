import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import type { JwksKey } from '../../src/http/auth.js';

export function makeKeyPair(kid: string): { kid: string; privateKey: KeyObject; jwk: JwksKey } {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid, alg: 'RS256', use: 'sig' } as JwksKey;
  return { kid, privateKey, jwk };
}

export function signJwt(privateKey: KeyObject, kid: string, payload: Record<string, unknown>, header: Record<string, unknown> = {}): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const h = enc({ alg: 'RS256', kid, typ: 'JWT', ...header });
  const p = enc(payload);
  const s = sign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey).toString('base64url');
  return `${h}.${p}.${s}`;
}
