import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Logger } from './transport.ts';

export type ClaudeRequest = {
  chatKey: string;
  text: string;
  sender: string;
  isGroup: boolean;
  company?: string | null;
};

export type ClaudeRunner = {
  run(request: ClaudeRequest, signal?: AbortSignal): Promise<string>;
  reset(chatKey: string): void;
  abort(chatKey: string): void;
  model(chatKey: string): string;
  setModel(chatKey: string, model: string): void;
};

type ChatState = {
  sessionId?: string;
  initialized?: boolean;
  model?: string;
  updatedAt?: string;
};

type StateFile = {
  chats: Record<string, ChatState>;
};

type ClaudeConfig = {
  bin: string;
  projectRoot: string;
  agentPromptFile: string;
  sessionsFile: string;
  model: string | null;
  maxBudgetUsd: number;
  timeoutMs: number;
  logger: Logger;
};

function readState(file: string): StateFile {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw && typeof raw === 'object' && raw.chats) {
      return raw as StateFile;
    }
  } catch {
    // Fall through to an empty state.
  }
  return { chats: {} };
}

function writeState(file: string, state: StateFile): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Best-effort permissions.
  }
}

function parseClaudeJson(stdout: string): any {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Claude Code may print a warning line before the JSON result.
  }
  const lines = trimmed.split(/\r?\n/).reverse();
  for (const line of lines) {
    const candidate = line.trim();
    if (!candidate.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && 'result' in parsed) {
        return parsed;
      }
    } catch {
      // Keep looking.
    }
  }
  return null;
}

function allowedTools(projectRoot: string): string {
  const acc = path.join(projectRoot, 'bin', 'acc');
  return [
    `Bash(./bin/acc:*)`,
    `Bash(./bin/acc *)`,
    `Bash(${acc}:*)`,
    `Bash(${acc} *)`,
    // The accounting skill may read its own reference table. Nothing else in
    // the repository (especially .env) is readable by the WhatsApp agent.
    `Read(./.claude/skills/accounting/**)`,
  ].join(',');
}

function buildPrompt(request: ClaudeRequest): string {
  const channel = request.isGroup ? 'WhatsApp group' : 'WhatsApp DM';
  const company = request.company ? ` | company=${request.company}` : '';
  return [
    `[${channel} | sender ${request.sender}${company}]`,
    request.text,
    '',
    '回覆規則：用繁體中文（香港書面語）；直接回答用戶問題；不要貼 raw JSON、不要提及工具或系統內部。',
  ].join('\n');
}

export function createClaudeRunner(config: ClaudeConfig): ClaudeRunner {
  const state = readState(config.sessionsFile);
  const children = new Map<string, ChildProcess>();
  const queues = new Map<string, Promise<unknown>>();

  function save(): void {
    writeState(config.sessionsFile, state);
  }

  function chatState(chatKey: string): ChatState {
    state.chats[chatKey] ??= {};
    return state.chats[chatKey];
  }

  function runProcess(
    request: ClaudeRequest,
    session: ChatState,
    prompt: string,
    signal?: AbortSignal,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const args = [
        '-p',
        prompt,
        '--output-format',
        'json',
        '--append-system-prompt-file',
        config.agentPromptFile,
        '--allowedTools',
        allowedTools(config.projectRoot),
        '--disallowedTools',
        'Edit,Write,NotebookEdit,WebSearch,WebFetch,Task,Workflow',
        '--max-budget-usd',
        String(config.maxBudgetUsd),
      ];
      if (session.initialized && session.sessionId) {
        args.push('--resume', session.sessionId);
      } else {
        session.sessionId ??= crypto.randomUUID();
        args.push('--session-id', session.sessionId);
      }
      const model = session.model ?? config.model;
      if (model) args.push('--model', model);

      const child = spawn(config.bin, args, {
        cwd: config.projectRoot,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      children.set(request.chatKey, child);

      let stdout = '';
      let stderr = '';
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        children.delete(request.chatKey);
        if (timer) clearTimeout(timer);
        fn();
      };
      const timer = setTimeout(() => {
        try {
          child.kill('SIGTERM');
        } catch {
          // Best effort.
        }
        finish(() =>
          reject(new Error(`Claude timed out after ${config.timeoutMs}ms`)),
        );
      }, config.timeoutMs);

      const onAbort = () => {
        try {
          child.kill('SIGTERM');
        } catch {
          // Best effort.
        }
        finish(() => reject(new Error('Claude request aborted')));
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      child.stdout.on('data', (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on('data', (chunk) => {
        stderr += String(chunk);
      });
      child.on('error', (error) => {
        finish(() => reject(error));
      });
      child.on('close', (code) => {
        signal?.removeEventListener('abort', onAbort);
        if (code !== 0 && !stdout.trim()) {
          finish(() =>
            reject(
              new Error(
                `Claude exited with code ${code}: ${stderr.trim().slice(0, 500)}`,
              ),
            ),
          );
          return;
        }
        const parsed = parseClaudeJson(stdout);
        if (!parsed) {
          finish(() =>
            reject(
              new Error(
                `Claude returned no JSON result: ${stderr.trim().slice(0, 500) || stdout.slice(0, 500)}`,
              ),
            ),
          );
          return;
        }
        if (parsed.is_error || parsed.subtype === 'error') {
          finish(() =>
            reject(
              new Error(
                String(parsed.result ?? parsed.error ?? 'Claude returned an error'),
              ),
            ),
          );
          return;
        }
        session.initialized = true;
        session.updatedAt = new Date().toISOString();
        save();
        finish(() => resolve(String(parsed.result ?? '').trim()));
      });
    });
  }

  return {
    run(request, signal) {
      const previous = queues.get(request.chatKey) ?? Promise.resolve();
      const next = previous
        .catch(() => {})
        .then(async () => {
          const session = chatState(request.chatKey);
          const prompt = buildPrompt(request);
          try {
            return await runProcess(request, session, prompt, signal);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (
              session.initialized &&
              /No conversation found|session not found|Cannot resume/i.test(message)
            ) {
              config.logger(
                `claude session reset chat=${request.chatKey} reason=${message.slice(0, 120)}`,
              );
              session.initialized = false;
              session.sessionId = crypto.randomUUID();
              save();
              return runProcess(request, session, prompt, signal);
            }
            throw error;
          }
        });
      queues.set(request.chatKey, next);
      void next.finally(() => {
        if (queues.get(request.chatKey) === next) {
          queues.delete(request.chatKey);
        }
      });
      return next as Promise<string>;
    },
    reset(chatKey) {
      const session = chatState(chatKey);
      session.sessionId = crypto.randomUUID();
      session.initialized = false;
      session.updatedAt = new Date().toISOString();
      save();
    },
    abort(chatKey) {
      const child = children.get(chatKey);
      if (!child) return;
      try {
        child.kill('SIGTERM');
      } catch {
        // Best effort.
      }
    },
    model(chatKey) {
      return chatState(chatKey).model ?? config.model ?? 'default';
    },
    setModel(chatKey, model) {
      const clean = String(model ?? '').trim();
      if (!/^[A-Za-z0-9._:\-\[\]]{1,80}$/.test(clean)) {
        throw new Error('Invalid model name');
      }
      chatState(chatKey).model = clean;
      chatState(chatKey).updatedAt = new Date().toISOString();
      save();
    },
  };
}
