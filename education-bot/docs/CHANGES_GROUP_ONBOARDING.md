# Group Onboarding Changes

> Trigger: **project start = first group binding**  
> Prompt: one time only

## Behaviour

First time a WhatsApp group is bound to a company:

```text
請先設定公司名稱，例如：公司名稱：ABC Ltd，設定後才可以繼續出報價單、發票及收據。
```

- `group_bindings.onboarding_prompted_at` records that the prompt was sent
- `group_bindings.onboarding_completed_at` records that the client supplied a name
- The prompt is **not** sent again on:
  - later `/group bind`
  - bot restart
  - later messages

After onboarding:

- Client can no longer change the name
- 政行助手 / ITE admin can still rename

## Commands

```text
/group bind <公司名或CODE> [label]
/group show
公司名稱：ABC Ltd
/company name ABC Ltd
```

Permission:

- `/group bind` / `/group show`: 政行助手 / ITE only
- `公司名稱：...` / `/company name ...`: group member during onboarding
- After onboarding: 政行助手 / ITE only for further rename

## Database

Platform migration:

```text
src/db/migrations/platform/004_group_bindings.sql
```

Table:

```sql
group_bindings (
  id,
  channel,
  account_id,
  group_jid,
  company_id,
  label,
  status,
  onboarding_prompted_at,
  onboarding_completed_at,
  created_by,
  created_at,
  updated_at
)
```

## Code

```text
src/services/group-bindings.ts
src/cli/group.ts
src/cli/index.ts
openclaw-plugin-receipt/index.mjs
```

Plugin:

- `/group bind` accepts company code or Chinese/English company name
- If the name does not exist, create a tenant company and bind it
- `/group bind` creates/updates binding
- First bind returns prompt text
- `公司名稱：...` updates company display/legal name
- Then marks onboarding complete

## Company numbers

```text
TEST01 = 000 (internal)
A = 001
B = 002
C = 003
```

If only TEST01 exists, create A first so A = 001; then B = 002.  
Or set explicitly:

```text
/company B number set 002
```

## Test

```text
1. Create B company:
   /company B
   /company B number set 002

2. In B + 政行助手 + BOT group:
   /group bind B "B + 政行助手"

3. Bot should reply once:
   請先設定公司名稱，例如：公司名稱：ABC Ltd，設定後才可以繼續出報價單、發票及收據。

4. B replies:
   公司名稱：B Company Ltd

5. Bot confirms:
   ✅ 公司名稱已設定：B Company Ltd

6. /group show
   → Onboarding: completed

7. /group bind B again
   → no prompt
```

## Not implemented yet

Group onboarding only. The following remain design:

- client upload batch
- `/file`
- `/confirm`
- Dropbox filing
- SHA / pHash / OCR dedup
- `client_user` / `they_admin` full role enforcement for accounting actions

## Verification

```text
97/97 tests pass
typecheck clean
Plugin reloaded
```
