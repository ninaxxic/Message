export const SESSION_COOKIE = 'messenger_session';
const OAUTH_STATE_COOKIE = 'messenger_oauth_state';

const encoder = new TextEncoder();

export type CookieOptions = {
  httpOnly?: boolean;
  maxAge?: number;
  path?: string;
  sameSite?: 'Lax' | 'Strict' | 'None';
  secure?: boolean;
};

export function parseCookies(header: string | null): Record<string, string> {
  if (!header) return {};
  return Object.fromEntries(
    header
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const index = part.indexOf('=');
        if (index === -1) return [part, ''];
        return [part.slice(0, index), decodeURIComponent(part.slice(index + 1))];
      }),
  );
}

export function serializeCookie(name: string, value: string, options: CookieOptions = {}): string {
  const segments = [`${name}=${encodeURIComponent(value)}`];
  segments.push(`Path=${options.path ?? '/'}`);
  if (options.httpOnly ?? true) segments.push('HttpOnly');
  if (options.secure ?? true) segments.push('Secure');
  segments.push(`SameSite=${options.sameSite ?? 'Lax'}`);
  if (options.maxAge !== undefined) segments.push(`Max-Age=${options.maxAge}`);
  return segments.join('; ');
}

export function clearCookie(name: string): string {
  return serializeCookie(name, '', { maxAge: 0 });
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function randomToken(bytes = 32): string {
  const array = new Uint8Array(bytes);
  crypto.getRandomValues(array);
  return btoa(String.fromCharCode(...array)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export async function signValue(value: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(value));
  const signatureText = btoa(String.fromCharCode(...new Uint8Array(signature)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
  return `${value}.${signatureText}`;
}

export async function verifySignedValue(signedValue: string, secret: string): Promise<string | null> {
  const index = signedValue.lastIndexOf('.');
  if (index === -1) return null;
  const value = signedValue.slice(0, index);
  const expected = await signValue(value, secret);
  return timingSafeEqual(signedValue, expected) ? value : null;
}

export async function makeOAuthStateCookie(secret: string): Promise<{ state: string; cookie: string }> {
  const state = randomToken(24);
  return {
    state,
    cookie: serializeCookie(OAUTH_STATE_COOKIE, await signValue(state, secret), { maxAge: 10 * 60 }),
  };
}

export async function readOAuthState(cookies: Record<string, string>, secret: string): Promise<string | null> {
  const signedState = cookies[OAUTH_STATE_COOKIE];
  if (!signedState) return null;
  return verifySignedValue(signedState, secret);
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}
