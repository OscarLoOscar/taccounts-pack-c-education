# 政行助手 — Phase 5 Report (OpenClaw + WhatsApp)

- Date: 2026-11-23
- Status: **Complete** — WhatsApp linked, paired, end-to-end verified
- Agent: `test01`
- Company: `TEST01` / `openclaw_account`
- Gateway: loopback `127.0.0.1:18789`
- Primary model: `ollama/gpt-oss:120b`
- Image model: `ollama/qwen3-vl:8b-instruct`

---

## Target

1. Install OpenClaw locally without touching the existing Node 20 bot.
2. Run one agent for TEST01 with the accounting skill.
3. Use local Ollama models only.
4. Configure WhatsApp account `test01` and route it to the TEST01 agent.
5. Harden the Gateway and tools.
6. Test WhatsApp → agent → `acc` CLI.

---

## Completed

### OpenClaw

- Installed **OpenClaw 2026.11.7** under `~/.openclaw`.
- Private Node runtime **24.22.1** installed by the installer.
- Gateway LaunchAgent installed and running.
- Bind: **loopback only** (`127.0.0.1:18789`).
- Onboarding: non-interactive, local Ollama provider.
- Agent: `test01`
  - Workspace: `~/.openclaw/workspace-test01`
  - Agent dir: `~/.openclaw/agents/test01/agent`
- Image model set to `ollama/qwen3-vl:8b-instruct`.
- Primary model switched to `ollama/gpt-oss:120b` after download.

### Models

| Model | Size | Status |
|---|---:|---|
| `gpt-oss:120b` | 65 GB | ✅ load test: `GPT_OSS_OK` |
| `qwen3-vl:8b-instruct` | 6.2 GB | ✅ read image correctly |

OpenClaw model state:

```
Default       : ollama/gpt-oss:120b
Image model   : ollama/qwen3-vl:8b-instruct
```

### Skill + CLI wrapper

- Shared wrapper: `$HOME/openclaw-accounting/bin/acc`
  - Uses Node 26.13.1 + project `.env`.
- Skill: `~/.openclaw/workspace-test01/skills/accounting/SKILL.md`
  - Status in `openclaw skills list`: **ready**
- Workspace `AGENTS.md` updated with accounting guardrails.

Real agent test (read-only):

```
User: Use the accounting skill. Run .../bin/acc company list.
Agent output: TEST01 openclaw_account active FY start month 1
```

This passed with both `qwen3:32b` and `gpt-oss:120b`.

### WhatsApp configuration

- Plugin installed: `whatsapp`
- Account: `test01` / display name `Lobster Accounting`
- DM policy: `pairing`
- Group policy: `allowlist`
- Binding:
  ```
  whatsapp accountId=test01 → agentId=test01
  ```
- Company mapping:
  ```
  TEST01 → whatsapp:test01 → +15550009010
  ```
- Test number: **+15550009010**
- Approved personal sender: `+852 9876 ****` (oscar)
- Channel status:
  ```
  enabled, configured, linked, running, connected, health:healthy
  ```

### End-to-end WhatsApp test

The user sent this from their personal WhatsApp to the OpenClaw number:

```
list companies
```

The agent ran the accounting skill / `acc` CLI and replied:

```
TEST01  openclaw_account  active  FY start month 1
```

Channel evidence:

```
in:1m ago, out:1m ago, transport:1m ago, health:healthy
```

**WhatsApp → agent → accounting skill → acc CLI is working.**

### Security

`openclaw security audit`:

```
0 critical · 3 warn · 2 info
```

Applied:

- `tools.profile = minimal`
- `tools.alsoAllow = ["exec", "read", "ask_user"]`
- `tools.deny = ["group:web", "browser", "group:plugins"]`
- `tools.elevated.enabled = false`
- `tools.fs.workspaceOnly = true`
- `plugins.allow = ["whatsapp"]`
- `chmod 700 ~/.openclaw/credentials`

Remaining warnings are accepted for this local single-operator test:

- Loopback only, no reverse proxy (`trustedProxies` empty).
- `exec` full trust is intentional for the accounting CLI.
- `exec` can write files; the agent is the trusted operator.

---

## WhatsApp link — resolved

The number **+15550009005** was deleted from WhatsApp (used for Business API),
so it could not be used for OpenClaw's WhatsApp Web session.

Chosen option: **B — use a separate active test number**.

- OpenClaw test number: **+15550009010**
- +15550009005 remains reserved for the official Cloud API later.
- QR was rendered as a full PNG (the terminal ASCII QR was clipped/corrupted).
- QR scan succeeded: account `test01` is now linked.
- Pairing request from `+852 9876 ****` was approved.

Cloud API and WhatsApp Web normally cannot share one number. WhatsApp
Coexistence is Business App + Cloud API, not OpenClaw/Baileys.

---

## Next: Phase 6 — OCR receipt ingest

Phase 5 is complete. Phase 6 will add:

```
WhatsApp photo
→ acc receipt ingest --company TEST01 --file receipt.jpg
→ qwen3-vl OCR + cross-check
→ gpt-oss structured JSON
→ match invoice / quote
→ Dropbox upload + SQLite pending payment
→ one-tap confirmation
→ journal + receipt PDF
```

Target: under 60 seconds for a busy accountant.

---

## Acceptance checklist

- [x] OpenClaw installed in local prefix
- [x] Gateway running on loopback
- [x] Agent `test01` created
- [x] Local Ollama models configured and load-tested
- [x] Accounting skill ready
- [x] Agent can run `acc` CLI
- [x] WhatsApp account configured + bound to agent
- [x] Company ↔ WhatsApp mapping stored
- [x] Security audit 0 critical
- [x] WhatsApp QR linked
- [x] Pairing approved
- [x] WhatsApp end-to-end test
