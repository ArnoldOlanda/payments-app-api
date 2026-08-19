export interface CookieOptions {
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'none' | 'lax' | 'strict';
  maxAge: number;
}

export interface ClearCookieOptions {
  path: string;
  sameSite: 'none' | 'lax' | 'strict';
  secure: boolean;
}

const REFRESH_TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

export const buildCookieOptions = (): CookieOptions => {
  const isProd =
    process.env.NODE_ENV === 'prod' || process.env.NODE_ENV === 'production';
  return {
    httpOnly: true,
    secure: isProd,
    sameSite: isProd ? 'none' : 'lax',
    maxAge: REFRESH_TOKEN_TTL_MS,
  };
};

// Express identifies cookies by name + path + domain. To reliably clear the
// refresh_token cookie (especially in prod with secure + sameSite=none), the
// clear options MUST mirror the set options — otherwise the browser keeps an
// orphan cookie that can't be overwritten by the next login.
export const buildClearCookieOptions = (): ClearCookieOptions => {
  const isProd =
    process.env.NODE_ENV === 'prod' || process.env.NODE_ENV === 'production';
  return {
    path: '/',
    sameSite: isProd ? 'none' : 'lax',
    secure: isProd,
  };
};
