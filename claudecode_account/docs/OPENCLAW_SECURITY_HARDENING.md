# OpenClaw Security Hardening — P0 #8

> **Historical (2026-11-28):** OpenClaw is no longer the runtime. The current
> bridge security model is in `docs/CLAUDECODE_MIGRATION.md` §6.
>
> Date: 2026-11-26  
> Scope: Local Mac Studio P2P  
> Status: **Applied**; live WhatsApp smoke test confirmed 2026-11-26

---

## 1. Before / After

| Control | Before | After |
|---|---|---|
| Tool profile | `minimal` + `exec/read/ask_user` | unchanged |
| Exec mode | `full` | **`allowlist`** |
| Exec host | `auto` | **`gateway`** |
| Exec ask | off / full approvals | **off / allowlist / fallback deny** |
| Exec allowlist | 0 | **only `bin/acc`** |
| Elevated | disabled | unchanged |
| FS | workspaceOnly | unchanged |
| Web / browser / plugins | denied | unchanged |
| Gateway bind | loopback | unchanged |
| Config permissions | 0600 | 0600 |

### Allowlisted command

```text
$HOME/openclaw-accounting/bin/acc
```

Agent ID:

```text
test01
```

Everything else should be denied or require no approval path.

---

## 2. Applied configuration

`~/.openclaw/openclaw.json`：

```json
{
  "tools": {
    "profile": "minimal",
    "alsoAllow": ["exec", "read", "ask_user"],
    "deny": ["group:web", "browser", "group:plugins"],
    "elevated": { "enabled": false },
    "fs": { "workspaceOnly": true },
    "exec": {
      "mode": "allowlist",
      "host": "gateway"
    }
  }
}
```

Approvals：

```text
agent: test01
pattern: $HOME/openclaw-accounting/bin/acc
security: allowlist
ask: off
askFallback: deny
```

---

## 3. Backups

Created before changes：

```text
$HOME/.openclaw/security-backups/openclaw.json.20261126-131853
$HOME/.openclaw/security-backups/approvals.20261126-131853.file.json
```

Permissions：0600.

> 呢兩個 file 係 rollback 用，唔好刪。

---

## 4. Rollback

如果 agent 某啲正常功能被 block：

```bash
OPENCLAW=$HOME/.openclaw/tools/node-v24.22.1/bin/openclaw

# 1. Stop gateway offline
"$OPENCLAW" daemon stop --force

# 2. Restore config
cp ~/.openclaw/security-backups/openclaw.json.20261126-131853 \
   ~/.openclaw/openclaw.json

# 3. Restore approvals
"$OPENCLAW" approvals set \
  --file ~/.openclaw/security-backups/approvals.20261126-131853.file.json

# 4. Start gateway
"$OPENCLAW" daemon start

# 5. Verify
"$OPENCLAW" health
"$OPENCLAW" exec-policy show
"$OPENCLAW" channels status --probe
```

Expected after rollback：

```text
gateway · full · no approval prompts · fallback deny
```

冇 DB migration；rollback 只係 config + approvals。

---

## 5. Verification done

```text
openclaw config validate
  Config valid

openclaw exec-policy show
  gateway · allowlist · no approval prompts · fallback deny

openclaw approvals get
  agent test01 allowlist: /Users/.../bin/acc

openclaw health
  WhatsApp: healthy
  Gateway event loop: ok
  Agents: test01

openclaw plugins reload accounting-receipt
  OK

git / acc tests
  83/83 pass
  typecheck clean
```

---

## 6. Smoke test still required

Live WhatsApp smoke test (2026-11-26):

- Natural-language `acc doctor` returned a health-check reply → agent could run `acc`
- `/bin/echo hello` did not execute → arbitrary command denied
- The subsequent “此群組未綁定公司” response was a **group onboarding** issue, not a security failure

If the agent cannot run `acc`, rollback immediately using §4.

---

## 7. What is still open

- `exec` allowlist only includes `acc`; if agent needs another binary later, add explicitly:
  ```bash
  openclaw approvals allowlist add --agent test01 "<absolute-path>"
  ```
- `ask off` means no interactive approval; denied commands fail closed.
- Local Mac Studio only; loopback gateway.
- Production / VPS / multi-tenant needs a separate security review.
