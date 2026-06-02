import { describe, expect, it } from 'vitest';
import {
  clearCookie,
  makeOAuthStateCookie,
  parseCookies,
  readOAuthState,
  serializeCookie,
  sha256Hex,
  signValue,
  verifySignedValue,
} from '../src/worker/auth';

describe('worker auth helpers', () => {
  it('parses cookies without losing encoded values', () => {
    expect(parseCookies('a=hello%20world; messenger_session=abc.def; empty=')).toEqual({
      a: 'hello world',
      messenger_session: 'abc.def',
      empty: '',
    });
  });

  it('serializes secure http-only cookies by default', () => {
    expect(serializeCookie('session', 'secret value')).toContain('session=secret%20value');
    expect(serializeCookie('session', 'secret value')).toContain('HttpOnly');
    expect(serializeCookie('session', 'secret value')).toContain('Secure');
    expect(clearCookie('session')).toContain('Max-Age=0');
  });

  it('rejects tampered signed values', async () => {
    const signed = await signValue('oauth-state', 'test-secret');
    expect(await verifySignedValue(signed, 'test-secret')).toBe('oauth-state');
    expect(await verifySignedValue(`${signed}tampered`, 'test-secret')).toBeNull();
    expect(await verifySignedValue(signed, 'wrong-secret')).toBeNull();
  });

  it('round-trips oauth state through a signed cookie', async () => {
    const { state, cookie } = await makeOAuthStateCookie('state-secret');
    const parsed = parseCookies(cookie);
    await expect(readOAuthState(parsed, 'state-secret')).resolves.toBe(state);
  });

  it('hashes session tokens deterministically', async () => {
    const first = await sha256Hex('token');
    const second = await sha256Hex('token');
    expect(first).toBe(second);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
  });
});
