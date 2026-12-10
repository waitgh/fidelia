import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { clearGoogleToken, getGoogleToken, hasGoogleSession, startGoogleSignIn } from './googleAuth';

let store: Map<string, string>;
beforeEach(() => {
  store = new Map();
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('shared computer: Google sign-in', () => {
  it('always asks which Google account to use', () => {
    vi.stubEnv('VITE_ENABLE_GOOGLE', '1');
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'cid');
    const assign = vi.fn();
    vi.stubGlobal('location', { origin: 'https://app.test', assign });
    startGoogleSignIn('/');
    expect(new URL(assign.mock.calls[0]![0] as string).searchParams.get('prompt')).toBe('select_account');
  });

  it('sign-out forgets the token and revokes it at Google', () => {
    const fetchMock = vi.fn(async () => new Response(null));
    vi.stubGlobal('fetch', fetchMock);
    store.set('fidelia.google.token', JSON.stringify({ token: 'tok', expiresAt: Date.now() + 3_600_000 }));
    expect(hasGoogleSession()).toBe(true);
    clearGoogleToken();
    expect(getGoogleToken()).toBeNull();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://oauth2.googleapis.com/revoke');
    expect(String(init.body)).toBe('token=tok');
  });
});
