---
name: review
description: 政行助手 /review — print the live CLI command list, run tests/typecheck, and review from three angles: command surface, one-minute closing workflow, and security/data integrity.
---

# /review — 政行助手

When the user invokes `/review`:

## 1. Print the live command list

Run:

```bash
npm run acc -- commands
```

Include the output. This is the source of truth for what the CLI can do. If any command has an empty description, fix it before finishing.

## 2. Run verification

```bash
npm test
npm run typecheck
```

Do not claim a command works unless it appears in `acc commands` and its options are present in `--help`. Do not skip failing tests.

## 3. Read the review context

Read:

- `docs/REVIEW.md`
- `docs/WORKFLOW_1MIN.md`
- `docs/COMMANDS.md`
- `docs/SPEC.md` (relevant sections)

## 4. Review from three angles

### Angle A — Command surface

- Every command has a one-line description.
- Every required option is documented in `docs/COMMANDS.md`.
- No dead ends: every document can be created, shown, listed, and (where relevant) PDF-generated.
- Check for missing commands exposed by the service layer (e.g. reversal, show, PDF).

### Angle B — One-minute closing workflow

- Target: photo upload → OCR → SQLite → Dropbox → record in under 60 seconds, one confirmation.
- Check the timing budget and failure paths in `docs/WORKFLOW_1MIN.md`.
- Check idempotency: duplicate image must not double-post.
- Check pending → confirm flow.
- If Dropbox/OCR/WhatsApp are not implemented yet, say so explicitly; do not pretend the end-to-end test passed.

### Angle C — Security and data integrity

- SQL is parameterized; dynamic clauses use fixed strings.
- Money is integer cents; no floating-point posting.
- Journal entries balance before insert.
- Posted entries are immutable; corrections use reversals.
- PDF HTML escapes every dynamic value.
- Company code/path inputs are validated.
- Secrets are in `.env` or Keychain, never in code/docs.
- Document writes + audit rows are transactional.
- Tests cover the risky paths.

## 5. Output format

1. **Command list** (from step 1).
2. **Findings**, most severe first, with file:line.
3. **Fixes applied** (what changed).
4. **Remaining gaps** (phase and reason).
5. **Verification**: test count, typecheck result, any commands actually run.

If a review angle is blocked (missing dependency, unavailable tool, phase not built), **switch angle and continue** — state what was blocked and what angle you used instead. Do not stop at “cannot test”.
