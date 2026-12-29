/**
 * Dropbox credentials can come from two common tutorial shapes:
 *
 * 1. App Console app key / app secret (confidential app).
 *    DROPBOX_APP_KEY + DROPBOX_APP_SECRET
 *
 * 2. PKCE/public-client tutorial with an already-issued refresh token.
 *    DROPBOX_CLIENT_ID + DROPBOX_REFRESH_TOKEN (no client secret)
 *
 * Prefer the explicit CLIENT_ID/REFRESH_TOKEN pair when present. It is the
 * shape used by the current .env and it works without a client secret.
 */

export function getDropboxAppKey(): string | undefined {
  return (
    process.env.DROPBOX_CLIENT_ID?.trim() ||
    process.env.DROPBOX_APP_KEY?.trim() ||
    undefined
  );
}

export function getDropboxAppSecret(): string | undefined {
  const explicitClientSecret =
    process.env.DROPBOX_CLIENT_SECRET?.trim();
  if (explicitClientSecret) {
    return explicitClientSecret;
  }

  // A CLIENT_ID without an explicit CLIENT_SECRET is a PKCE/public-client
  // setup. Do not mix in an unrelated DROPBOX_APP_SECRET from an old tutorial.
  if (process.env.DROPBOX_CLIENT_ID?.trim()) {
    return undefined;
  }

  return process.env.DROPBOX_APP_SECRET?.trim() || undefined;
}

export function getDropboxRefreshToken(): string | undefined {
  return process.env.DROPBOX_REFRESH_TOKEN?.trim() || undefined;
}

export function getDropboxRedirectUri(): string | undefined {
  return process.env.DROPBOX_REDIRECT_URI?.trim() || undefined;
}

export function getDropboxTestRoot(): string {
  return process.env.DROPBOX_TEST_ROOT?.trim() || '/';
}
