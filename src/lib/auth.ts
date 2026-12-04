import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL?.trim();
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();

export const auth = url && key
  ? createClient(url, key, { auth: { detectSessionInUrl: false, flowType: 'implicit' } }).auth
  : null;

export function authReturnUrl(): string {
  const native = typeof window !== 'undefined' && window.location.origin === 'https://localhost';
  const origin = native ? import.meta.env.VITE_PUBLIC_APP_URL || 'https://rizzvoice.vercel.app' : window.location.origin;
  return new URL('/auth/reset-password', origin).href;
}

export type AuthLinkResult = 'recovery' | 'invalid' | null;
let authLink: Promise<AuthLinkResult> | undefined;

export function consumeAuthLink(): Promise<AuthLinkResult> {
  if (authLink) return authLink;
  const path = window.location.pathname;
  if (path !== '/auth/reset-password') return Promise.resolve(null);
  authLink = (async () => {
    const url = new URL(window.location.href);
    const fragment = new URLSearchParams(url.hash.slice(1));
    const type = 'recovery';
    const hash = url.searchParams.get('token_hash');
    const access = fragment.get('access_token');
    const refresh = fragment.get('refresh_token');
    window.history.replaceState(null, '', '/');
    if (!auth) return 'invalid';
    try {
      if (hash && url.searchParams.get('type') === type) {
        const result = await auth.verifyOtp({ token_hash: hash, type });
        if (result.error) return 'invalid';
      } else if (access && refresh && fragment.get('type') === type) {
        const result = await auth.setSession({ access_token: access, refresh_token: refresh });
        if (result.error) return 'invalid';
      } else {
        return 'invalid';
      }
      return 'recovery';
    } catch {
      return 'invalid';
    }
  })();
  return authLink;
}
