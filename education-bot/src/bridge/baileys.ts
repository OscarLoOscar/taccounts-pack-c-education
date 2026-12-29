import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import QRCode from 'qrcode-terminal';
import pino from 'pino';
import makeWASocket, {
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  useMultiFileAuthState,
} from 'baileys';
import type {
  InboundHandler,
  InboundMedia,
  InboundMessage,
  Logger,
  Transport,
  TransportStatus,
} from './transport.ts';

type BaileysConfig = {
  authDir: string;
  inboundMediaDir: string;
  accountId: string;
  logger: Logger;
};

const MIME_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'application/pdf': '.pdf',
  'text/csv': '.csv',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
    '.xlsx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    '.docx',
  'application/zip': '.zip',
  'text/plain': '.txt',
  'application/json': '.json',
  'text/html': '.html',
};

function extensionFor(mimeType: string, fileName?: string): string {
  const known = MIME_EXT[mimeType.toLowerCase()];
  if (known) return known;
  const fromName = path.extname(fileName ?? '').toLowerCase();
  return fromName || '';
}

function safeName(value: string): string {
  return String(value ?? '').replace(/[^\w.-]+/g, '_').slice(0, 80);
}

function normalisePhone(value: string): string {
  // LID mappings can return "85266771933:0@s.whatsapp.net" or
  // "85266771933:0". Drop the device suffix before extracting digits,
  // otherwise the ":0" is concatenated and becomes a trailing 0.
  const local =
    String(value ?? '').split('@')[0]?.split(':')[0] ?? '';
  return local.replace(/\D/g, '');
}

function unwrapMessage(message: any): any {
  let current = message;
  for (let depth = 0; depth < 8; depth += 1) {
    if (!current || typeof current !== 'object') return current;
    current =
      current.ephemeralMessage?.message ??
      current.viewOnceMessage?.message ??
      current.viewOnceMessageV2?.message ??
      current.documentWithCaptionMessage?.message ??
      current.editedMessage?.message ??
      current;
    if (
      !current?.ephemeralMessage &&
      !current?.viewOnceMessage &&
      !current?.viewOnceMessageV2 &&
      !current?.documentWithCaptionMessage &&
      !current?.editedMessage
    ) {
      return current;
    }
  }
  return current;
}

function extractText(message: any): string {
  const content = unwrapMessage(message) ?? {};
  return String(
    content.conversation ??
      content.extendedTextMessage?.text ??
      content.imageMessage?.caption ??
      content.videoMessage?.caption ??
      content.documentMessage?.caption ??
      content.buttonsResponseMessage?.selectedButtonId ??
      content.listResponseMessage?.singleSelectReply?.selectedRowId ??
      content.templateButtonReplyMessage?.selectedId ??
      '',
  ).trim();
}

function extractQuotedText(message: any): string {
  const content = unwrapMessage(message) ?? {};
  const context =
    content.extendedTextMessage?.contextInfo ??
    content.imageMessage?.contextInfo ??
    content.videoMessage?.contextInfo ??
    content.documentMessage?.contextInfo ??
    null;
  const quoted = context?.quotedMessage;
  return quoted ? extractText(quoted) : '';
}

function extractForwarded(message: any): boolean {
  const content = unwrapMessage(message) ?? {};
  const context =
    content.extendedTextMessage?.contextInfo ??
    content.imageMessage?.contextInfo ??
    content.videoMessage?.contextInfo ??
    content.documentMessage?.contextInfo ??
    null;
  return Boolean(
    context?.isForwarded ||
      Number(context?.forwardingScore ?? 0) > 0,
  );
}

type MediaFact = {
  kind: InboundMedia['kind'];
  mimeType: string;
  fileName?: string;
  node: any;
};

function mediaFact(message: any): MediaFact | null {
  const content = unwrapMessage(message) ?? {};
  if (content.imageMessage) {
    return {
      kind: 'image',
      mimeType: String(content.imageMessage.mimetype ?? 'image/jpeg'),
      node: content.imageMessage,
    };
  }
  if (content.documentMessage) {
    const mimeType = String(
      content.documentMessage.mimetype ?? 'application/octet-stream',
    );
    return {
      kind: mimeType.startsWith('image/') ? 'image' : 'document',
      mimeType,
      fileName: content.documentMessage.fileName
        ? String(content.documentMessage.fileName)
        : undefined,
      node: content.documentMessage,
    };
  }
  if (content.videoMessage) {
    return {
      kind: 'video',
      mimeType: String(content.videoMessage.mimetype ?? 'video/mp4'),
      node: content.videoMessage,
    };
  }
  if (content.audioMessage) {
    return {
      kind: 'audio',
      mimeType: String(content.audioMessage.mimetype ?? 'audio/ogg'),
      node: content.audioMessage,
    };
  }
  return null;
}

function targetToJid(target: string): string {
  const value = String(target ?? '').trim();
  if (!value) throw new Error('WhatsApp target is empty');
  if (value.includes('@')) return value;
  const digits = normalisePhone(value);
  if (!digits) throw new Error(`Invalid WhatsApp target: ${value}`);
  return `${digits}@s.whatsapp.net`;
}

export function mimeForFile(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.csv') return 'text/csv';
  if (ext === '.xls') return 'application/vnd.ms-excel';
  if (ext === '.xlsx') {
    return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  }
  if (ext === '.docx') {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  if (ext === '.zip') return 'application/zip';
  if (ext === '.txt') return 'text/plain';
  if (ext === '.md') return 'text/markdown';
  if (ext === '.json') return 'application/json';
  if (ext === '.html') return 'text/html';
  return 'application/octet-stream';
}

export function createBaileysTransport(config: BaileysConfig): Transport {
  let socket: any = null;
  let stopped = false;
  let reconnectAttempts = 0;
  let lifecycle = 'starting';
  let connected = false;
  let lastInboundAt: number | null = null;
  let lastOutboundAt: number | null = null;
  let handler: InboundHandler | null = null;
  let reconnectTimer: NodeJS.Timeout | null = null;
  const seenMessages = new Set<string>();

  fs.mkdirSync(config.authDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(config.inboundMediaDir, { recursive: true, mode: 0o700 });

  function status(): TransportStatus {
    return {
      connected,
      healthState: connected ? 'healthy' : 'degraded',
      lifecycle,
      reconnectAttempts,
      lastInboundAt,
      lastOutboundAt,
      detail: `connected=${connected} health=${connected ? 'healthy' : 'degraded'} lifecycle=${lifecycle} account=${config.accountId}`,
    };
  }

  async function storeMedia(message: any, fact: MediaFact): Promise<InboundMedia> {
    const buffer = await downloadMediaMessage(
      message,
      'buffer',
      {},
      {
        logger: pino({ level: 'silent' }) as any,
        reuploadRequest: socket?.updateMediaMessage?.bind(socket),
      },
    );
    const ext = extensionFor(fact.mimeType, fact.fileName);
    const name = `${Date.now()}-${safeName(
      message?.key?.id ?? crypto.randomUUID(),
    )}${ext || '.bin'}`;
    const filePath = path.join(config.inboundMediaDir, name);
    fs.writeFileSync(filePath, buffer, { mode: 0o600 });
    return {
      kind: fact.kind,
      mimeType: fact.mimeType,
      path: filePath,
      ...(fact.fileName ? { fileName: fact.fileName } : {}),
    };
  }

  async function handleMessage(message: any): Promise<void> {
    if (!message?.key?.remoteJid) return;
    if (message.key.fromMe) return;
    const chatId = String(message.key.remoteJid);
    if (chatId === 'status@broadcast') return;
    const messageId = String(message.key.id ?? '');
    if (messageId) {
      if (seenMessages.has(messageId)) return;
      seenMessages.add(messageId);
      if (seenMessages.size > 500) {
        const oldest = seenMessages.values().next().value;
        if (oldest) seenMessages.delete(oldest);
      }
    }

    const isGroup = chatId.endsWith('@g.us');
    const senderJid = String(
      (isGroup ? message.key.participant : message.key.remoteJid) ?? chatId,
    );
    let senderPhone = senderJid.endsWith('@s.whatsapp.net')
      ? normalisePhone(senderJid)
      : '';
    if (!senderPhone && senderJid.endsWith('@lid')) {
      try {
        const pn = await socket?.signalRepository?.lidMapping?.getPNForLID?.(
          senderJid,
        );
        if (pn) senderPhone = normalisePhone(pn);
      } catch {
        // LID mapping is best effort; the router can still use the LID.
      }
    }
    const text = extractText(message.message);
    const quotedText = extractQuotedText(message.message);
    const isForwarded = extractForwarded(message.message);
    const fact = mediaFact(message.message);
    let media: InboundMedia[] = [];
    if (fact) {
      try {
        media = [await storeMedia(message, fact)];
      } catch (error) {
        config.logger(
          `media download failed id=${messageId} chat=${chatId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    if (!text && media.length === 0) return;

    const marker = media
      .map((item) => `[media attached: ${item.path}]`)
      .join('\n');
    const body = [text, marker].filter(Boolean).join('\n').trim();
    lastInboundAt = Date.now();

    const inbound: InboundMessage = {
      id: messageId || `msg_${Date.now()}`,
      chatId,
      senderId: senderJid,
      senderPhone,
      isGroup,
      text: body,
      quotedText,
      isForwarded,
      media,
      timestampMs: Number(message.messageTimestamp ?? 0) * 1000 || Date.now(),
    };
    try {
      handler?.(inbound);
    } catch (error) {
      config.logger(
        `inbound handler failed id=${inbound.id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async function resolveWaWebVersion(): Promise<
    [number, number, number]
  > {
    try {
      const web = await fetchLatestWaWebVersion();
      if (web.isLatest && !web.error) {
        config.logger(
          `WhatsApp Web version ${web.version.join('.')} (source=web)`,
        );
        return web.version;
      }
      config.logger(
        `WhatsApp Web version lookup fell back to Baileys: ${
          web.error instanceof Error
            ? web.error.message
            : String(web.error ?? 'not latest')
        }`,
      );
    } catch (error) {
      config.logger(
        `WhatsApp Web version fetch failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    const fallback = await fetchLatestBaileysVersion();
    config.logger(
      `WhatsApp Web version ${fallback.version.join('.')} (source=baileys)`,
    );
    return fallback.version;
  }

  async function connect(): Promise<void> {
    const { state, saveCreds } = await useMultiFileAuthState(config.authDir);
    const version = await resolveWaWebVersion();
    const sock = makeWASocket({
      version,
      auth: state,
      logger: pino({ level: 'silent' }) as any,
      printQRInTerminal: false,
      browser: ['Lobster Accounting', 'Chrome', '1.0.0'],
      syncFullHistory: false,
      generateHighQualityLinkPreview: false,
      markOnlineOnConnect: false,
    });
    socket = sock;

    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', (update: any) => {
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        lifecycle = 'qr';
        config.logger('WhatsApp QR received — scan with the bot account.');
        QRCode.generate(qr, { small: true });
      }
      if (connection === 'open') {
        connected = true;
        lifecycle = 'connected';
        reconnectAttempts = 0;
        config.logger(`WhatsApp connected account=${config.accountId}`);
      }
      if (connection === 'close') {
        connected = false;
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;
        lifecycle = loggedOut ? 'logged_out' : 'reconnecting';
        const reason = String(
          lastDisconnect?.error?.message ?? '',
        ).slice(0, 160);
        config.logger(
          `WhatsApp closed account=${config.accountId} code=${statusCode ?? '-'} loggedOut=${loggedOut} reason=${reason || '-'}`,
        );
        if (stopped || loggedOut) {
          if (loggedOut) {
            config.logger(
              'WhatsApp session logged out. Delete the auth directory and restart to scan a new QR.',
            );
          }
          return;
        }
        reconnectAttempts += 1;
        const delay = Math.min(30_000, 2_000 * reconnectAttempts);
        if (reconnectTimer) clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
          connect().catch((error) => {
            config.logger(
              `WhatsApp reconnect failed: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          });
        }, delay);
      }
    });

    sock.ev.on('messages.upsert', async (event: any) => {
      if (event?.type !== 'notify') return;
      for (const message of event.messages ?? []) {
        try {
          await handleMessage(message);
        } catch (error) {
          config.logger(
            `message handling failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
    });
  }

  return {
    async start() {
      stopped = false;
      await connect();
    },
    async stop() {
      stopped = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
      connected = false;
      lifecycle = 'stopped';
      try {
        socket?.end?.(undefined);
      } catch {
        // Best effort.
      }
    },
    async sendText(target: string, text: string) {
      const jid = targetToJid(target);
      if (!socket) throw new Error('WhatsApp socket is not connected');
      await socket.sendMessage(jid, { text });
      lastOutboundAt = Date.now();
      config.logger(`text sent target=${jid}`);
    },
    async sendMedia(target: string, mediaPath: string, caption: string) {
      const jid = targetToJid(target);
      if (!socket) throw new Error('WhatsApp socket is not connected');
      const buffer = fs.readFileSync(mediaPath);
      const mimeType = mimeForFile(mediaPath);
      const fileName = path.basename(mediaPath);
      const content = mimeType.startsWith('image/')
        ? { image: buffer, mimetype: mimeType, caption }
        : { document: buffer, mimetype: mimeType, fileName, caption };
      await socket.sendMessage(jid, content);
      lastOutboundAt = Date.now();
      config.logger(`media sent target=${jid} file=${fileName}`);
    },
    status,
    onMessage(next: InboundHandler) {
      handler = next;
    },
    async groupMetadata(jid: string) {
      if (!socket) return null;
      try {
        const meta: any = await socket.groupMetadata(jid);
        return {
          id: String(meta?.id ?? jid),
          subject: String(meta?.subject ?? ''),
          owner: String(meta?.owner ?? meta?.subjectOwner ?? ''),
          subjectOwner: String(meta?.subjectOwner ?? ''),
          participants: Array.isArray(meta?.participants)
            ? meta.participants.map((participant: any) => ({
                id: String(participant?.id ?? ''),
                admin: participant?.admin ?? null,
              }))
            : [],
        };
      } catch (error) {
        config.logger(
          `group metadata failed jid=${jid}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        return null;
      }
    },
  };
}
