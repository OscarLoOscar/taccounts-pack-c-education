import fs from 'node:fs';
import path from 'node:path';
import type { ClaudeRunner } from './claude.ts';
import type {
  InboundMessage,
  Logger,
  Transport,
} from './transport.ts';

type BridgeHostConfig = {
  projectRoot: string;
  stateDir: string;
  accountId: string;
  defaultCompany: string;
  ownerPhone: string;
  claudeEnabled: boolean;
};

type Handler = (event: any, ctx: any) => unknown | Promise<unknown>;

type HandlerEntry = {
  fn: Handler;
  opts?: Record<string, unknown>;
};

type RouterApi = {
  on(name: string, fn: Handler, opts?: Record<string, unknown>): void;
  registerCommand(definition: Record<string, unknown>): void;
};

export type RouterHost = {
  handleMessage(message: InboundMessage): Promise<void>;
  api: RouterApi;
};

function digits(value: string): string {
  return String(value ?? '').replace(/\D/g, '');
}

function replyText(result: any): string | null {
  if (!result || typeof result !== 'object') return null;
  if (typeof result.text === 'string') return result.text;
  if (typeof result.reply?.text === 'string') return result.reply.text;
  return null;
}

function chatKey(message: InboundMessage): string {
  return message.isGroup
    ? `group:${message.chatId}`
    : `dm:${message.senderPhone || message.senderId}`;
}

function replyTarget(message: InboundMessage): string {
  // Always reply to the inbound chat JID. For DMs WhatsApp may use an
  // @lid JID; rebuilding a target from LID digits produces an invalid
  // phone JID and the reply is dropped.
  if (message.chatId) return message.chatId;
  if (message.senderPhone) return `+${message.senderPhone}`;
  return message.senderId;
}

function sessionKey(message: InboundMessage): string {
  return message.isGroup
    ? `whatsapp:group:${message.chatId}:${message.senderId}`
    : `whatsapp:dm:${message.chatId}`;
}

function stripLeadingMention(text: string): string {
  return String(text ?? '')
    .replace(/^[‎‏‪-‮⁦-⁩\s]+/, '')
    .replace(/^@\S+\s+/, '')
    .trim();
}

export async function createRouterHost(
  config: BridgeHostConfig,
  transport: Transport,
  claude: ClaudeRunner,
  logger: Logger,
): Promise<RouterHost> {
  const handlers = new Map<string, HandlerEntry[]>();
  const registeredCommands = new Map<string, unknown>();
  const countedChats = new Set<string>();
  const chatQueues = new Map<string, Promise<void>>();

  const api: RouterApi = {
    on(name, fn, opts) {
      const list = handlers.get(name) ?? [];
      list.push({ fn, opts });
      handlers.set(name, list);
    },
    registerCommand(definition) {
      const name = String((definition as any)?.name ?? '');
      if (name) registeredCommands.set(name, definition);
    },
  };

  // The router reads LOBSTER_* environment variables at module load time, so
  // it must be imported after loadBridgeConfig()/applyRouterEnv().
  const routerSpecifier = './router/index.mjs';
  const routerModule: any = await import(routerSpecifier);
  const routerEntry = routerModule.default;
  routerEntry.register(api);

  const accessSpecifier = './router/lib/access.mjs';
  const accessModule: any = await import(accessSpecifier);
  const { loadAccess, canUseBot, isAdmin, isBlocked, normalizePhone } =
    accessModule;
  const accessFile = path.join(config.stateDir, 'access.json');
  const ownerPhone = config.ownerPhone;

  function access() {
    return loadAccess(accessFile, ownerPhone);
  }

  function senderKey(message: InboundMessage): string {
    return message.senderPhone || normalizePhone(message.senderId);
  }

  function allowed(message: InboundMessage): boolean {
    const current = access();
    if (isBlocked(current, senderKey(message))) return false;
    return canUseBot(current, senderKey(message), {
      isGroup: message.isGroup,
      groupId: message.chatId,
    });
  }

  function privileged(message: InboundMessage): boolean {
    const current = access();
    const sender = senderKey(message);
    return (
      normalizePhone(sender) === normalizePhone(ownerPhone) ||
      isAdmin(current, sender)
    );
  }

  async function runHook(
    name: string,
    event: any,
    ctx: any,
  ): Promise<any> {
    for (const entry of handlers.get(name) ?? []) {
      try {
        const result = await entry.fn(event, ctx);
        if (result !== undefined && result !== null) return result;
      } catch (error) {
        logger(
          `router hook ${name} failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    return undefined;
  }

  async function sendText(
    target: string,
    text: string,
    ctx: any,
    label: string,
  ): Promise<void> {
    let content = String(text ?? '');
    if (!content.trim()) return;
    for (const entry of handlers.get('message_sending') ?? []) {
      try {
        const result: any = await entry.fn(
          { content, to: target },
          ctx,
        );
        if (result?.cancel) {
          logger(`outbound ${label} cancelled by message_sending`);
          return;
        }
        if (typeof result?.content === 'string') {
          content = result.content;
        }
      } catch (error) {
        logger(
          `message_sending hook failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    await transport.sendText(target, content);
    logger(`outbound ${label} target=${target}`);
  }

  function recordConversation(chatId: string): void {
    if (countedChats.has(chatId)) return;
    countedChats.add(chatId);
    const file = path.join(
      config.stateDir,
      `conversation-count-${config.accountId}.json`,
    );
    try {
      let count = 0;
      try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        count = Number(raw?.count) || 0;
      } catch {
        // Start from zero.
      }
      fs.writeFileSync(
        file,
        `${JSON.stringify({ count: count + 1 })}\n`,
        { mode: 0o600 },
      );
    } catch (error) {
      logger(
        `conversation count write failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  function buildEvent(message: InboundMessage): any {
    const media = message.media.map((item) => ({
      kind: item.kind,
      contentType: item.mimeType,
      path: item.path,
      fileName: item.fileName,
    }));
    return {
      messageId: message.id,
      content: message.text,
      body: message.text,
      cleanedBody: message.text,
      senderId: message.senderId,
      senderPhone: message.senderPhone,
      quotedText: message.quotedText ?? '',
      isForwarded: message.isForwarded === true,
      chatId: message.chatId,
      isGroup: message.isGroup,
      sessionKey: sessionKey(message),
      accountId: config.accountId,
      channel: 'whatsapp',
      mediaType: message.media[0]?.mimeType ?? '',
      media,
      originalMedia: media,
    };
  }

  function buildCtx(message: InboundMessage): any {
    return {
      accountId: config.accountId,
      channelId: 'whatsapp',
      channel: 'whatsapp',
      conversationId: message.chatId,
      senderId: message.senderId,
      senderPhone: message.senderPhone,
      quotedText: message.quotedText ?? '',
      isForwarded: message.isForwarded === true,
      sessionKey: sessionKey(message),
      messageId: message.id,
      senderIsOwner: false,
      groupMetadata: () =>
        message.isGroup && transport.groupMetadata
          ? transport.groupMetadata(message.chatId)
          : Promise.resolve(null),
    };
  }

  async function handleHostCommand(
    message: InboundMessage,
    event: any,
    ctx: any,
  ): Promise<boolean> {
    const text = stripLeadingMention(message.text);
    const match = text.match(/^\/([A-Za-z]+)(?:\s+([\s\S]*))?$/);
    if (!match) return false;
    const verb = String(match[1] ?? '').toLowerCase();
    const args = String(match[2] ?? '').trim();
    const hostVerbs = new Set([
      'new',
      'reset',
      'stop',
      'model',
      'compact',
      'commands',
      'whoami',
    ]);
    if (!hostVerbs.has(verb)) return false;
    // Host chat commands are harmless for non-blocked senders; the router
    // still enforces its full ACL for anything that touches accounting data.
    if (isBlocked(access(), senderKey(message))) return true;
    const target = replyTarget(message);
    const key = chatKey(message);

    if (
      ['new', 'reset', 'stop', 'model', 'compact'].includes(verb)
    ) {
      try {
        await sendText(
          target,
          '⏳ 可能需要數分鐘，請耐心等待…',
          ctx,
          'wait',
        );
      } catch {
        // Best-effort acknowledgement.
      }
    }

    if (verb === 'whoami') {
      // Reuse the router's /myid implementation.
      const result = await runHook(
        'before_dispatch',
        { ...event, content: '/myid', body: '/myid', cleanedBody: '/myid' },
        ctx,
      );
      const answer = replyText(result);
      if (answer) await sendText(target, answer, ctx, 'whoami');
      return true;
    }
    if (verb === 'commands') {
      const result = await runHook(
        'before_dispatch',
        { ...event, content: '/help', body: '/help', cleanedBody: '/help' },
        ctx,
      );
      const answer = replyText(result);
      if (answer) await sendText(target, answer, ctx, 'commands');
      return true;
    }
    if (verb === 'new' || verb === 'reset') {
      claude.abort(key);
      claude.reset(key);
      await sendText(target, '✅ 已開新對話。', ctx, verb);
      return true;
    }
    if (verb === 'stop') {
      claude.abort(key);
      await sendText(target, '⏹️ 已停止目前回覆。', ctx, 'stop');
      return true;
    }
    if (verb === 'compact') {
      claude.abort(key);
      claude.reset(key);
      await sendText(
        target,
        '🗜️ 已壓縮對話（開新 session，之前上下文唔會再帶）。',
        ctx,
        'compact',
      );
      return true;
    }
    if (verb === 'model') {
      if (!args) {
        await sendText(
          target,
          `目前 model：${claude.model(key)}`,
          ctx,
          'model',
        );
        return true;
      }
      if (!privileged(message)) {
        await sendText(
          target,
          '⛔ 只有 admin 可以切換 model。',
          ctx,
          'model',
        );
        return true;
      }
      try {
        claude.setModel(key, args);
        await sendText(
          target,
          `✅ 已切換 model：${claude.model(key)}`,
          ctx,
          'model',
        );
      } catch (error) {
        await sendText(
          target,
          `⚠️ Model 無效：${
            error instanceof Error ? error.message : String(error)
          }`,
          ctx,
          'model',
        );
      }
      return true;
    }
    return true;
  }

  async function dispatch(message: InboundMessage): Promise<void> {
    recordConversation(message.chatId);
    const event = buildEvent(message);
    const ctx = buildCtx(message);
    await runHook('inbound_claim', event, ctx);
    await runHook('message_received', event, ctx);

    if (await handleHostCommand(message, event, ctx)) return;

    const dispatched = await runHook('before_dispatch', event, ctx);
    if (dispatched?.handled) {
      const answer = replyText(dispatched);
      if (answer) {
        await sendText(replyTarget(message), answer, ctx, 'command');
      }
      return;
    }

    const agent = await runHook('before_agent_reply', event, ctx);
    if (agent?.handled) {
      const answer = replyText(agent);
      if (answer) {
        await sendText(replyTarget(message), answer, ctx, 'agent-hook');
      }
      return;
    }

    if (!config.claudeEnabled) return;
    const natural = stripLeadingMention(message.text);
    if (!natural) return;
    if (/^\[media attached:[\s\S]*\]$/.test(natural)) return;

    try {
      const answer = await claude.run({
        chatKey: chatKey(message),
        text: natural,
        sender: message.senderPhone || message.senderId,
        isGroup: message.isGroup,
        company: null,
      });
      if (answer) {
        await sendText(replyTarget(message), answer, ctx, 'claude');
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      logger(`claude reply failed chat=${chatKey(message)}: ${detail}`);
      await sendText(
        replyTarget(message),
        `⚠️ 處理失敗：${detail.slice(0, 300)}`,
        ctx,
        'claude-error',
      );
    }
  }

  function enqueue(message: InboundMessage): Promise<void> {
    const key = message.chatId;
    const previous = chatQueues.get(key) ?? Promise.resolve();
    const next = previous
      .catch(() => {})
      .then(() => dispatch(message))
      .catch((error) => {
        logger(
          `dispatch failed chat=${message.chatId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      })
      .finally(() => {
        if (chatQueues.get(key) === next) chatQueues.delete(key);
      });
    chatQueues.set(key, next);
    return next;
  }

  return {
    api,
    handleMessage: enqueue,
  };
}
