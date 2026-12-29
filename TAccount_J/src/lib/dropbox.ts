function credentials(): { clientId: string; refreshToken: string } {
  return {
    clientId: process.env.DROPBOX_CLIENT_ID ?? "",
    refreshToken: process.env.DROPBOX_REFRESH_TOKEN ?? "",
  };
}

/** Dropbox 環境變數是否已設定（未設定時呼叫端應 fallback，唔好拋錯） */
export function isDropboxConfigured(): boolean {
  const { clientId, refreshToken } = credentials();
  return Boolean(clientId && refreshToken);
}

let cachedToken: string | null = null;
let cachedExpiry = 0;

export class DropboxError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function getAccessToken(): Promise<string> {
  if (cachedToken && Date.now() < cachedExpiry - 60_000) return cachedToken;
  const { clientId, refreshToken } = credentials();
  if (!clientId || !refreshToken) {
    throw new DropboxError("Dropbox 未設定", 503);
  }
  const res = await fetch("https://api.dropboxapi.com/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
    }),
  });
  if (!res.ok) throw new DropboxError("Dropbox token refresh failed", 500);
  const data = (await res.json()) as { access_token: string; expires_in?: number };
  cachedToken = data.access_token;
  cachedExpiry = Date.now() + (data.expires_in ?? 14400) * 1000;
  return cachedToken;
}

function mapStatus(text: string): number {
  if (text.includes("not_found")) return 404;
  if (text.includes("conflict")) return 409;
  if (text.includes("malformed") || text.includes("invalid")) return 400;
  return 500;
}

function friendlyMsg(text: string): string {
  if (text.includes("conflict")) return "同名項目已存在";
  if (text.includes("not_found")) return "找不到該項目";
  if (text.includes("malformed")) return "路徑格式錯誤";
  return "Dropbox 操作失敗";
}

async function rpc<T = unknown>(endpoint: string, body: Record<string, unknown>): Promise<T> {
  const token = await getAccessToken();
  const res = await fetch(`https://api.dropboxapi.com/2/${endpoint}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new DropboxError(friendlyMsg(text), mapStatus(text));
  return (text ? JSON.parse(text) : null) as T;
}

async function content(endpoint: string, arg: Record<string, unknown>, body?: BodyInit): Promise<Response> {
  const token = await getAccessToken();
  return fetch(`https://content.dropboxapi.com/2/${endpoint}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Dropbox-API-Arg": JSON.stringify(arg),
      ...(body !== undefined ? { "Content-Type": "application/octet-stream" } : {}),
    },
    body,
  });
}

// web 相對路徑（"a/b"）-> Dropbox 路徑（"/a/b"；root 為 ""）
export function toDbxPath(rel: string): string {
  const cleaned = (rel || "").replace(/^\/+|\/+$/g, "");
  return cleaned ? "/" + cleaned : "";
}

/**
 * 上載檔案（files/upload content endpoint）。
 * @param dbxPath Dropbox 絕對路徑，例如 /companies/ACME/exports/invoices/INV-2026-0001.pdf
 */
async function uploadFile(
  dbxPath: string,
  contents: Buffer,
  opts?: { autorename?: boolean },
): Promise<unknown> {
  const res = await content(
    "files/upload",
    {
      path: toDbxPath(dbxPath),
      mode: "overwrite",
      autorename: opts?.autorename ?? false,
      mute: true,
      strict_conflict: false,
    },
    new Uint8Array(contents),
  );
  const text = await res.text();
  if (!res.ok) throw new DropboxError(friendlyMsg(text), mapStatus(text));
  return text ? JSON.parse(text) : null;
}

export const dropbox = {
  rpc,
  content,
  toDbxPath,
  uploadFile,
  isConfigured: isDropboxConfigured,
};
