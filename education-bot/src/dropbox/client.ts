import {
  normalizeDropboxPath,
  parentDropboxPath,
} from './paths.ts';

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type DropboxClientOptions = {
  appKey: string;
  appSecret?: string;
  refreshToken?: string;
  accessToken?: string;
  fetchImpl?: FetchLike;
  retryBaseMs?: number;
};

export type DropboxMetadata = {
  '.tag': 'file' | 'folder' | 'deleted';
  name: string;
  path_display?: string;
  path_lower?: string;
  id?: string;
  rev?: string;
  size?: number;
  content_hash?: string;
  server_modified?: string;
};

export type DropboxUploadResult = DropboxMetadata & {
  name: string;
  path_display: string;
  path_lower: string;
  id: string;
  rev: string;
  size: number;
};

export type DropboxAccount = {
  account_id: string;
  name: { display_name: string };
  email: string;
};

export type DropboxUploadOptions = {
  mode?: 'add' | 'overwrite';
  autorename?: boolean;
  mute?: boolean;
  ensureParent?: boolean;
};

type TokenResponse = {
  access_token: string;
  expires_in?: number;
  refresh_token?: string;
  token_type?: string;
};

type ListFolderResponse = {
  entries: DropboxMetadata[];
  has_more: boolean;
  cursor?: string;
};

export class DropboxError extends Error {
  readonly status: number;
  readonly summary: string;

  constructor(status: number, summary: string) {
    super(`Dropbox API ${status}: ${summary}`);
    this.name = 'DropboxError';
    this.status = status;
    this.summary = summary;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[\u007f-￿]/g,
    (character) =>
      `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

function errorSummary(body: string): string {
  try {
    const parsed = JSON.parse(body) as {
      error_summary?: string;
      error_description?: string;
      error?: string;
    };
    return (
      parsed.error_summary ??
      parsed.error_description ??
      parsed.error ??
      body.slice(0, 300)
    );
  } catch {
    return body.slice(0, 300) || 'Unknown Dropbox error';
  }
}

function retryDelayMs(
  response: Response,
  attempt: number,
  baseMs: number,
): number {
  const retryAfter = response.headers.get('retry-after');
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) {
      return Math.max(0, seconds * 1000);
    }
  }
  return baseMs * 2 ** attempt;
}

export class DropboxClient {
  private readonly appKey: string;
  private readonly appSecret: string;
  private readonly refreshToken?: string;
  private readonly fetchImpl: FetchLike;
  private readonly retryBaseMs: number;
  private accessToken?: string;
  private accessTokenExpiresAt = 0;
  private readonly ensuredFolders = new Set<string>();

  constructor(options: DropboxClientOptions) {
    if (!options.appKey) {
      throw new Error('Dropbox app key/client ID is required.');
    }
    this.appKey = options.appKey;
    this.appSecret = options.appSecret ?? '';
    this.refreshToken = options.refreshToken;
    this.fetchImpl =
      options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.retryBaseMs = options.retryBaseMs ?? 500;
    if (options.accessToken) {
      this.accessToken = options.accessToken;
      this.accessTokenExpiresAt = Date.now() + 60 * 60 * 1000;
    }
    if (!this.accessToken && !this.refreshToken) {
      throw new Error(
        'Dropbox client needs an access token or a refresh token.',
      );
    }
  }

  async getAccessToken(): Promise<string> {
    if (
      this.accessToken &&
      Date.now() < this.accessTokenExpiresAt - 60_000
    ) {
      return this.accessToken;
    }
    if (!this.refreshToken) {
      throw new Error(
        'Dropbox access token expired and no refresh token is available.',
      );
    }

    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: this.refreshToken,
      client_id: this.appKey,
    });
    if (this.appSecret) {
      body.set('client_secret', this.appSecret);
    }

    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await this.fetchImpl(
        'https://api.dropboxapi.com/oauth2/token',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
          },
          body,
        },
      );
      if (response.ok) {
        const token = (await response.json()) as TokenResponse;
        this.accessToken = token.access_token;
        this.accessTokenExpiresAt =
          Date.now() + (token.expires_in ?? 14_400) * 1000;
        return this.accessToken;
      }
      const text = await response.text();
      lastError = new DropboxError(response.status, errorSummary(text));
      if (
        (response.status === 429 || response.status >= 500) &&
        attempt < 2
      ) {
        await sleep(retryDelayMs(response, attempt, this.retryBaseMs));
        continue;
      }
      throw lastError;
    }
    throw lastError instanceof Error
      ? lastError
      : new Error('Dropbox token refresh failed.');
  }

  private async request(
    url: string,
    makeInit: (accessToken: string) => RequestInit,
  ): Promise<Response> {
    let retriedAuth = false;
    let lastError: Error | undefined;

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const token = await this.getAccessToken();
      const response = await this.fetchImpl(url, makeInit(token));
      if (response.ok) {
        return response;
      }

      const text = await response.text();
      const summary = errorSummary(text);
      if (response.status === 401 && !retriedAuth) {
        retriedAuth = true;
        this.accessToken = undefined;
        this.accessTokenExpiresAt = 0;
        continue;
      }

      lastError = new DropboxError(response.status, summary);
      if (
        (response.status === 429 || response.status >= 500) &&
        attempt < 2
      ) {
        await sleep(retryDelayMs(response, attempt, this.retryBaseMs));
        continue;
      }
      throw lastError;
    }

    throw lastError ?? new Error('Dropbox request failed.');
  }

  private async rpc<T>(endpoint: string, body: unknown): Promise<T> {
    const response = await this.request(
      `https://api.dropboxapi.com/2/${endpoint}`,
      (accessToken) => ({
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
        },
        body: body === null ? 'null' : JSON.stringify(body),
      }),
    );
    return (await response.json()) as T;
  }

  private async contentUpload<T>(
    endpoint: string,
    arg: unknown,
    bytes: Uint8Array,
  ): Promise<T> {
    const response = await this.request(
      `https://content.dropboxapi.com/2/${endpoint}`,
      (accessToken) => ({
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/octet-stream',
          'dropbox-api-arg': asciiJson(arg),
        },
        // Node fetch accepts Buffer/Uint8Array at runtime; the DOM BodyInit
        // type is narrower than Node's implementation.
        body: bytes as unknown as BodyInit,
      }),
    );
    return (await response.json()) as T;
  }

  async getCurrentAccount(): Promise<DropboxAccount> {
    return this.rpc<DropboxAccount>('users/get_current_account', null);
  }

  async getMetadata(path: string): Promise<DropboxMetadata> {
    return this.rpc<DropboxMetadata>('files/get_metadata', {
      path: normalizeDropboxPath(path),
    });
  }

  async createFolder(path: string): Promise<DropboxMetadata> {
    return this.rpc<DropboxMetadata>('files/create_folder_v2', {
      path: normalizeDropboxPath(path),
      autorename: false,
    });
  }

  async ensureFolder(path: string): Promise<void> {
    const normalized = normalizeDropboxPath(path);
    if (normalized === '/' || this.ensuredFolders.has(normalized)) {
      return;
    }

    try {
      await this.getMetadata(normalized);
      this.ensuredFolders.add(normalized);
      return;
    } catch (error) {
      if (!(error instanceof DropboxError) || error.status !== 409) {
        throw error;
      }
    }

    const parent = parentDropboxPath(normalized);
    if (parent !== normalized) {
      await this.ensureFolder(parent);
    }

    try {
      await this.createFolder(normalized);
    } catch (error) {
      if (!(error instanceof DropboxError) || error.status !== 409) {
        throw error;
      }
    }
    this.ensuredFolders.add(normalized);
  }

  async uploadFile(
    path: string,
    bytes: Uint8Array,
    options: DropboxUploadOptions = {},
  ): Promise<DropboxUploadResult> {
    const normalized = normalizeDropboxPath(path);
    if (options.ensureParent !== false) {
      await this.ensureFolder(parentDropboxPath(normalized));
    }
    return this.contentUpload<DropboxUploadResult>(
      'files/upload',
      {
        path: normalized,
        mode: options.mode ?? 'add',
        autorename: options.autorename ?? false,
        mute: options.mute ?? true,
      },
      bytes,
    );
  }

  async downloadFile(path: string): Promise<Buffer> {
    const normalized = normalizeDropboxPath(path);
    const response = await this.request(
      'https://content.dropboxapi.com/2/files/download',
      (accessToken) => ({
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'dropbox-api-arg': asciiJson({ path: normalized }),
        },
      }),
    );
    return Buffer.from(await response.arrayBuffer());
  }

  async move(fromPath: string, toPath: string): Promise<DropboxMetadata> {
    return this.rpc<DropboxMetadata>('files/move_v2', {
      from_path: normalizeDropboxPath(fromPath),
      to_path: normalizeDropboxPath(toPath),
      autorename: false,
      allow_ownership_transfer: false,
    });
  }

  async delete(path: string): Promise<DropboxMetadata> {
    return this.rpc<DropboxMetadata>('files/delete_v2', {
      path: normalizeDropboxPath(path),
    });
  }

  async listFolder(path: string): Promise<DropboxMetadata[]> {
    const result = await this.rpc<ListFolderResponse>(
      'files/list_folder',
      {
        path: normalizeDropboxPath(path),
        recursive: false,
        include_deleted: false,
        limit: 100,
      },
    );
    const entries = [...result.entries];
    let hasMore = result.has_more;
    let cursor = result.cursor;

    while (hasMore && cursor) {
      const next = await this.rpc<ListFolderResponse>(
        'files/list_folder/continue',
        { cursor },
      );
      entries.push(...next.entries);
      hasMore = next.has_more;
      cursor = next.cursor;
    }

    return entries;
  }
}
