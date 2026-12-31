/**
 * 整合 API 業務邏輯（/api/integration/v1/*）
 * 對接 claudecode_account 的 FlowautoClient；所有寫入重用正式過帳引擎
 * （posting.ts：借貸平衡二次覆核 → SHA-256 hash 鏈 → 快照級聯 → audit_log）。
 */
import { Prisma } from "@/generated/prisma/client";
import type {
  Company,
  IntegrationApproval,
  IntegrationClient,
  IntegrationDocument,
  JournalEntry,
  Party,
  TradeDocument,
} from "@/generated/prisma/client";
import { z } from "zod";
import { prisma } from "@/server/db";
import { postEntry, voidEntry, PostingError, type EntrySource } from "@/server/services/posting";
import {
  createTradeDocument,
  getTradeDocumentPdf,
  issueTradeDocument,
  listTradeDocuments,
  TradeDocumentError,
} from "@/server/services/trade-documents";
import { generateReportPdf } from "@/server/services/report-pdf";
import {
  EducationError,
  confirmTuitionReceipt as confirmEducationTuitionReceipt,
  createStudent as createEducationStudent,
  createTuitionReceipt as createEducationTuitionReceipt,
  enrollStudent as enrollEducationStudent,
  generateTuitionInvoice as generateEducationTuitionInvoice,
  listStudents as listEducationStudents,
  listTuitionInvoices as listEducationTuitionInvoices,
  findParentEducationContext,
  requestParentLeave,
  maybeAutoConfirmTuitionReceipt,
  listMakeups as listEducationMakeups,
  scheduleMakeup as scheduleEducationMakeup,
  listCourses as listEducationCourses,
  createCourse as createEducationCourse,
  listClasses as listEducationClasses,
  createCourseClass as createEducationClass,
  listAttendance as listEducationAttendance,
  rollCallAttendance,
  getAttendanceSummary as getEducationAttendanceSummary,
  listTuitionReceipts as listEducationTuitionReceipts,
  listTutors as listEducationTutors,
  createTutor as createEducationTutor,
  generateTuitionInvoicesForPeriod,
  attachTuitionReceiptInvoice,
  rejectTuitionReceipt,
  updateMakeupStatus,
  listNotifications as listEducationNotifications,
  sendNotificationNow,
  queueClassReminders,
  generateParentStatementPdf,
  generateTimetablePdf,
} from "@/server/services/education";
import { IntegrationError } from "@/server/integration/errors";
import { sha256Hex } from "@/server/integration/crypto";
import { emitEvent, flushEvents } from "@/server/integration/webhooks";
import type { IntegrationContext } from "@/server/integration/auth";
import { validateWebhookUrl } from "@/server/security";

const AMOUNT_RE = /^\d{1,15}(\.\d{1,2})?$/;
const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const SOURCE_SYSTEM = "claudecode";

type MappedLine = { accountCode: string; debit: string; credit: string; description?: string };

type ApprovalPayload = {
  sourceEntryId: string;
  entryDate: string;
  description: string;
  sourceType: string | null;
  sourceNumber: string | null;
  partyId: string | null;
  lines: MappedLine[];
};

type Result = { status: number; body: unknown };

function ok(body: unknown, status = 200): Result {
  return { status, body };
}

async function audit(
  ctx: IntegrationContext,
  action: string,
  entity: string,
  entityId: string | null,
  details: Record<string, unknown>,
): Promise<void> {
  await prisma.auditLog.create({
    data: {
      companyId: ctx.company.id,
      userId: ctx.client.createdById,
      action,
      entity,
      entityId,
      details: { ...details, via: "integration", keyId: ctx.client.keyId, actor: ctx.actor },
      ip: ctx.ip,
    },
  });
}

function parseJsonBody(rawBody: Buffer): unknown {
  if (rawBody.length === 0) return {};
  try {
    return JSON.parse(rawBody.toString("utf8"));
  } catch {
    throw new IntegrationError(400, "INVALID_JSON", "請求 body 不是有效 JSON");
  }
}

function parseWith<S extends z.ZodTypeAny>(schema: S, data: unknown): z.output<S> {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new IntegrationError(
      422,
      "VALIDATION_ERROR",
      issue ? `${issue.path.join(".") || "body"}: ${issue.message}` : "輸入驗證失敗",
      parsed.error.issues,
    );
  }
  return parsed.data;
}

function formatDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function mapPostingError(e: unknown): never {
  if (e instanceof PostingError) {
    if (e.code === "UNBALANCED") throw new IntegrationError(422, "UNBALANCED", e.message);
    if (e.code === "INVALID_ACCOUNT") throw new IntegrationError(422, "ACCOUNT_NOT_MAPPED", e.message);
    if (e.code === "NOT_FOUND") throw new IntegrationError(404, "NOT_FOUND", e.message);
    throw new IntegrationError(409, "CHAIN_CONFLICT", e.message);
  }
  throw e;
}

// ---------- company ----------

function companyJson(company: Company, client: IntegrationClient): Record<string, unknown> {
  return {
    id: company.id,
    name: company.name,
    code: company.code,
    externalCompanyCode: client.externalCompanyCode ?? company.code,
    subscriptionStatus: company.subscriptionStatus,
    currentPeriodEnd: company.currentPeriodEnd ? company.currentPeriodEnd.toISOString() : null,
    active: company.subscriptionStatus === "ACTIVE",
    createdAt: company.createdAt.toISOString(),
  };
}

export function getCompany(ctx: IntegrationContext): Result {
  return ok({ company: companyJson(ctx.company, ctx.client) });
}

const putCompanySchema = z.object({
  externalCompanyCode: z.string().min(1).max(100).nullable().optional(),
  webhookUrl: z.string().url().max(500).nullable().optional(),
  requireApproval: z.boolean().optional(),
  name: z.string().min(1).max(200).optional(),
});

export async function putCompany(ctx: IntegrationContext, rawBody: Buffer): Promise<Result> {
  const input = parseWith(putCompanySchema, parseJsonBody(rawBody));
  let webhookUrl = input.webhookUrl;
  if (webhookUrl) {
    try {
      webhookUrl = await validateWebhookUrl(webhookUrl);
    } catch (e) {
      throw new IntegrationError(
        422,
        "INVALID_WEBHOOK_URL",
        e instanceof Error ? e.message : "webhook URL 不允許",
      );
    }
  }
  const updated = await prisma.integrationClient.update({
    where: { id: ctx.client.id },
    data: {
      ...(input.externalCompanyCode !== undefined
        ? { externalCompanyCode: input.externalCompanyCode }
        : {}),
      ...(input.webhookUrl !== undefined ? { webhookUrl } : {}),
      ...(input.requireApproval !== undefined ? { requireApproval: input.requireApproval } : {}),
      ...(input.name !== undefined ? { name: input.name } : {}),
    },
  });
  await audit(ctx, "INTEGRATION_CLIENT_UPDATE", "IntegrationClient", ctx.client.id, {
    externalCompanyCode: updated.externalCompanyCode,
    webhookUrl: updated.webhookUrl,
    requireApproval: updated.requireApproval,
    name: updated.name,
  });
  return ok({ company: companyJson(ctx.company, updated) });
}

export async function getCompanyStatus(ctx: IntegrationContext): Promise<Result> {
  const memberships = await prisma.userCompany.findMany({
    where: { companyId: ctx.company.id },
    include: {
      user: { select: { id: true, name: true, email: true, isFrozen: true } },
    },
    orderBy: { id: "asc" },
  });
  return ok({
    company: companyJson(ctx.company, ctx.client),
    members: memberships.map((m) => ({
      id: m.user.id,
      name: m.user.name,
      email: m.user.email,
      phone: null,
      role: m.role,
      isFrozen: m.user.isFrozen,
    })),
  });
}

// ---------- accounts & mappings ----------

export async function listAccounts(ctx: IntegrationContext): Promise<Result> {
  const accounts = await prisma.accountChart.findMany({
    where: { companyId: ctx.company.id, isActive: true },
    orderBy: { code: "asc" },
    select: { code: true, name: true, type: true, normal: true },
  });
  return ok({ accounts });
}

export async function listAccountMappings(
  ctx: IntegrationContext,
  sourceSystem: string | null,
): Promise<Result> {
  const mappings = await prisma.integrationAccountMapping.findMany({
    where: { companyId: ctx.company.id, sourceSystem: sourceSystem || SOURCE_SYSTEM },
    orderBy: { sourceCode: "asc" },
    select: { sourceCode: true, targetCode: true },
  });
  return ok({ mappings });
}

const putMappingsSchema = z.object({
  sourceSystem: z.string().min(1).max(50).default(SOURCE_SYSTEM),
  mappings: z
    .array(
      z.object({
        sourceCode: z.string().min(1).max(50),
        targetCode: z.string().min(1).max(50),
      }),
    )
    .min(1)
    .max(1000),
});

export async function putAccountMappings(
  ctx: IntegrationContext,
  rawBody: Buffer,
): Promise<Result> {
  const input = parseWith(putMappingsSchema, parseJsonBody(rawBody));
  const targets = [...new Set(input.mappings.map((m) => m.targetCode))];
  const existing = await prisma.accountChart.findMany({
    where: { companyId: ctx.company.id, code: { in: targets } },
    select: { code: true },
  });
  const existingSet = new Set(existing.map((a) => a.code));
  const missing = targets.filter((t) => !existingSet.has(t));
  if (missing.length > 0) {
    throw new IntegrationError(
      422,
      "ACCOUNT_NOT_MAPPED",
      `目標科目不存在：${missing.join(", ")}`,
      { targetCodes: missing },
    );
  }
  await prisma.$transaction(
    input.mappings.map((m) =>
      prisma.integrationAccountMapping.upsert({
        where: {
          companyId_sourceSystem_sourceCode: {
            companyId: ctx.company.id,
            sourceSystem: input.sourceSystem,
            sourceCode: m.sourceCode,
          },
        },
        create: {
          companyId: ctx.company.id,
          sourceSystem: input.sourceSystem,
          sourceCode: m.sourceCode,
          targetCode: m.targetCode,
        },
        update: { targetCode: m.targetCode },
      }),
    ),
  );
  await audit(ctx, "INTEGRATION_MAPPINGS_UPDATE", "IntegrationAccountMapping", null, {
    sourceSystem: input.sourceSystem,
    count: input.mappings.length,
  });
  const mappings = await prisma.integrationAccountMapping.findMany({
    where: { companyId: ctx.company.id, sourceSystem: input.sourceSystem },
    orderBy: { sourceCode: "asc" },
    select: { sourceCode: true, targetCode: true },
  });
  return ok({ mappings });
}

// ---------- parties ----------

const partySchema = z.object({
  externalId: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
  type: z.string().min(1).max(50).optional(),
  partyNo: z.string().max(100).optional(),
});

function formatParty(p: Party): Record<string, unknown> {
  return {
    id: p.id,
    externalId: p.externalId,
    name: p.name,
    type: p.type,
    partyNo: p.partyNo,
    createdAt: p.createdAt.toISOString(),
  };
}

export async function upsertParty(ctx: IntegrationContext, rawBody: Buffer): Promise<Result> {
  const input = parseWith(partySchema, parseJsonBody(rawBody));
  const party = await prisma.party.upsert({
    where: {
      companyId_externalId: { companyId: ctx.company.id, externalId: input.externalId },
    },
    create: {
      companyId: ctx.company.id,
      externalId: input.externalId,
      name: input.name,
      type: input.type ?? "customer",
      partyNo: input.partyNo ?? null,
    },
    update: {
      name: input.name,
      ...(input.type ? { type: input.type } : {}),
      ...(input.partyNo !== undefined ? { partyNo: input.partyNo } : {}),
    },
  });
  await audit(ctx, "INTEGRATION_PARTY_UPSERT", "Party", party.id, {
    externalId: party.externalId,
    name: party.name,
  });
  return ok({ party: formatParty(party) }, 201);
}

// ---------- journal ----------

const journalLineSchema = z.object({
  sourceAccountCode: z.string().min(1).max(50),
  debit: z.string().regex(AMOUNT_RE, "金額格式錯誤"),
  credit: z.string().regex(AMOUNT_RE, "金額格式錯誤"),
  description: z.string().max(200).optional().nullable(),
});

const journalSchema = z.object({
  sourceEntryId: z.string().min(1).max(200),
  entryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式應為 YYYY-MM-DD"),
  description: z.string().min(1).max(200),
  sourceType: z.string().max(50).optional().nullable(),
  sourceNumber: z.string().max(100).optional().nullable(),
  partyExternalId: z.string().max(200).optional().nullable(),
  partyName: z.string().max(200).optional().nullable(),
  partyType: z.string().max(50).optional().nullable(),
  lines: z.array(journalLineSchema).min(2, "複式記帳至少需要兩行明細").max(100),
});

type JournalInput = z.infer<typeof journalSchema>;

function validateBalanced(input: JournalInput): void {
  let debit = new Prisma.Decimal(0);
  let credit = new Prisma.Decimal(0);
  for (const l of input.lines) {
    const d = new Prisma.Decimal(l.debit || "0");
    const c = new Prisma.Decimal(l.credit || "0");
    if ((d.isZero() && c.isZero()) || (d.greaterThan(0) && c.greaterThan(0))) {
      throw new IntegrationError(
        422,
        "UNBALANCED",
        `明細 ${l.sourceAccountCode} 借貸必須擇一且不可同時為 0`,
      );
    }
    debit = debit.plus(d);
    credit = credit.plus(c);
  }
  if (!debit.equals(credit)) {
    throw new IntegrationError(
      422,
      "UNBALANCED",
      `借貸不平衡：借 ${debit.toFixed(2)} ≠ 貸 ${credit.toFixed(2)}`,
    );
  }
}

async function mapLines(companyId: string, lines: JournalInput["lines"]): Promise<MappedLine[]> {
  const sourceCodes = [...new Set(lines.map((l) => l.sourceAccountCode))];
  const mappings = await prisma.integrationAccountMapping.findMany({
    where: {
      companyId,
      sourceSystem: SOURCE_SYSTEM,
      sourceCode: { in: sourceCodes },
    },
    select: { sourceCode: true, targetCode: true },
  });
  const map = new Map(mappings.map((m) => [m.sourceCode, m.targetCode]));
  const missing = sourceCodes.filter((c) => !map.has(c));
  if (missing.length > 0) {
    throw new IntegrationError(
      422,
      "ACCOUNT_NOT_MAPPED",
      `科目未設定對應：${missing.join(", ")}`,
      { sourceCodes: missing },
    );
  }
  const targets = [...new Set(mappings.map((m) => m.targetCode))];
  const accounts = await prisma.accountChart.findMany({
    where: { companyId, code: { in: targets }, isActive: true },
    select: { code: true },
  });
  const activeSet = new Set(accounts.map((a) => a.code));
  const inactive = targets.filter((t) => !activeSet.has(t));
  if (inactive.length > 0) {
    throw new IntegrationError(
      422,
      "ACCOUNT_NOT_MAPPED",
      `對應的目標科目不存在或已停用：${inactive.join(", ")}`,
      { targetCodes: inactive },
    );
  }
  return lines.map((l) => ({
    accountCode: map.get(l.sourceAccountCode)!,
    debit: new Prisma.Decimal(l.debit).toFixed(2),
    credit: new Prisma.Decimal(l.credit).toFixed(2),
    ...(l.description ? { description: l.description } : {}),
  }));
}

async function assertPeriodOpen(companyId: string, period: string): Promise<void> {
  const lock = await prisma.periodLock.findUnique({
    where: { companyId_period: { companyId, period } },
  });
  if (lock) {
    throw new IntegrationError(409, "PERIOD_CLOSED", `期間 ${period} 已結帳鎖定`);
  }
}

async function resolvePartyId(
  ctx: IntegrationContext,
  input: { partyExternalId?: string | null; partyName?: string | null; partyType?: string | null },
): Promise<string | null> {
  const externalId = input.partyExternalId?.trim();
  if (!externalId) return null;
  const name = input.partyName?.trim();
  if (name) {
    const party = await prisma.party.upsert({
      where: { companyId_externalId: { companyId: ctx.company.id, externalId } },
      create: {
        companyId: ctx.company.id,
        externalId,
        name,
        type: input.partyType?.trim() || "customer",
      },
      update: {
        name,
        ...(input.partyType?.trim() ? { type: input.partyType.trim() } : {}),
      },
    });
    return party.id;
  }
  const existing = await prisma.party.findUnique({
    where: { companyId_externalId: { companyId: ctx.company.id, externalId } },
    select: { id: true },
  });
  return existing?.id ?? null;
}

function formatEntryResult(
  entry: Pick<JournalEntry, "id" | "entryNo" | "hash" | "prevHash" | "sourceEntryId" | "status">,
  duplicate: boolean,
): Record<string, unknown> {
  return {
    status: entry.status,
    duplicate,
    entryId: entry.id,
    entryNo: entry.entryNo,
    hash: entry.hash,
    prevHash: entry.prevHash,
    sourceEntryId: entry.sourceEntryId,
  };
}

function pendingResult(approvalId: string, sourceEntryId: string, duplicate: boolean): Result {
  return ok(
    {
      entry: {
        status: "PENDING_APPROVAL",
        duplicate,
        pendingId: approvalId,
        sourceEntryId,
      },
      duplicate,
    },
    duplicate ? 200 : 201,
  );
}

async function postMapped(
  ctx: IntegrationContext,
  payload: ApprovalPayload,
  userId: string,
): Promise<Awaited<ReturnType<typeof postEntry>>> {
  const source: EntrySource = {
    sourceSystem: SOURCE_SYSTEM,
    sourceEntryId: payload.sourceEntryId,
    sourceType: payload.sourceType,
    sourceNumber: payload.sourceNumber,
    partyId: payload.partyId,
  };
  try {
    return await postEntry({
      companyId: ctx.company.id,
      userId,
      entryDate: payload.entryDate,
      description: payload.description,
      lines: payload.lines,
      ip: ctx.ip,
      source,
    });
  } catch (e) {
    mapPostingError(e);
  }
}

export async function importJournal(ctx: IntegrationContext, rawBody: Buffer): Promise<Result> {
  const input = parseWith(journalSchema, parseJsonBody(rawBody));
  validateBalanced(input);

  // 冪等：同一 sourceEntryId 已入帳 → 回傳既有分錄
  const existing = await prisma.journalEntry.findFirst({
    where: { companyId: ctx.company.id, sourceEntryId: input.sourceEntryId },
  });
  if (existing) {
    return ok({ entry: formatEntryResult(existing, true), duplicate: true });
  }

  // 已存在待批核 → 重送視為 duplicate
  const latestApproval = await prisma.integrationApproval.findFirst({
    where: { companyId: ctx.company.id, sourceEntryId: input.sourceEntryId },
    orderBy: { createdAt: "desc" },
  });
  if (latestApproval?.status === "PENDING") {
    return pendingResult(latestApproval.id, input.sourceEntryId, true);
  }

  const period = input.entryDate.slice(0, 7);
  await assertPeriodOpen(ctx.company.id, period);

  const lines = await mapLines(ctx.company.id, input.lines);
  const partyId = await resolvePartyId(ctx, input);

  const payload: ApprovalPayload = {
    sourceEntryId: input.sourceEntryId,
    entryDate: input.entryDate,
    description: input.description,
    sourceType: input.sourceType ?? null,
    sourceNumber: input.sourceNumber ?? null,
    partyId,
    lines,
  };

  if (ctx.client.requireApproval) {
    const approval = await prisma.integrationApproval.create({
      data: {
        companyId: ctx.company.id,
        clientId: ctx.client.id,
        sourceEntryId: input.sourceEntryId,
        payload: payload as unknown as Prisma.InputJsonValue,
      },
    });
    await emitEvent(ctx, "journal.pending_approval", {
      entity: "IntegrationApproval",
      entityId: approval.id,
      data: {
        pendingId: approval.id,
        sourceEntryId: payload.sourceEntryId,
        sourceNumber: payload.sourceNumber,
        entryDate: payload.entryDate,
        description: payload.description,
      },
    });
    return pendingResult(approval.id, input.sourceEntryId, false);
  }

  try {
    const result = await postMapped(ctx, payload, ctx.client.createdById);
    await emitEvent(ctx, "journal.posted", {
      entity: "JournalEntry",
      entityId: result.entryId,
      data: {
        sourceEntryId: payload.sourceEntryId,
        sourceNumber: payload.sourceNumber,
        entryId: result.entryId,
        entryNo: result.entryNo,
        hash: result.hash,
      },
    });
    return ok(
      {
        entry: {
          status: "POSTED",
          duplicate: false,
          entryId: result.entryId,
          entryNo: result.entryNo,
          hash: result.hash,
          prevHash: result.prevHash,
          sourceEntryId: payload.sourceEntryId,
        },
        duplicate: false,
      },
      201,
    );
  } catch (e) {
    // 並發重送：unique(companyId, sourceEntryId) 衝突 → 回傳已存在分錄
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const raced = await prisma.journalEntry.findFirst({
        where: { companyId: ctx.company.id, sourceEntryId: input.sourceEntryId },
      });
      if (raced) return ok({ entry: formatEntryResult(raced, true), duplicate: true });
    }
    throw e;
  }
}

export async function listJournalEntries(
  ctx: IntegrationContext,
  sourceNumber: string | null,
): Promise<Result> {
  const entries = await prisma.journalEntry.findMany({
    where: {
      companyId: ctx.company.id,
      ...(sourceNumber ? { sourceNumber } : {}),
    },
    orderBy: { entryNo: "asc" },
    take: 10000,
    include: { lines: true },
  });
  return ok({
    entries: entries.map((e) => ({
      id: e.id,
      entryNo: e.entryNo,
      hash: e.hash,
      prevHash: e.prevHash,
      sourceEntryId: e.sourceEntryId,
      sourceType: e.sourceType,
      sourceNumber: e.sourceNumber,
      status: e.status,
      entryDate: formatDate(e.entryDate),
      description: e.description,
      lines: e.lines.map((l) => ({
        accountCode: l.accountCode,
        debit: l.debit.toFixed(2),
        credit: l.credit.toFixed(2),
        description: l.description,
      })),
    })),
  });
}

const voidSchema = z.object({ sourceEntryId: z.string().min(1).max(200) });

export async function voidJournal(ctx: IntegrationContext, rawBody: Buffer): Promise<Result> {
  const { sourceEntryId } = parseWith(voidSchema, parseJsonBody(rawBody));
  const entry = await prisma.journalEntry.findFirst({
    where: { companyId: ctx.company.id, sourceEntryId },
    select: { id: true, entryNo: true, status: true, entryDate: true },
  });
  if (!entry) {
    // 仲喺待批核：直接拒絕
    const pending = await prisma.integrationApproval.findFirst({
      where: { companyId: ctx.company.id, sourceEntryId, status: "PENDING" },
      orderBy: { createdAt: "desc" },
    });
    if (pending) {
      const payload = pending.payload as unknown as ApprovalPayload;
      await prisma.integrationApproval.update({
        where: { id: pending.id },
        data: {
          status: "REJECTED",
          reviewNote: "作廢（批核前取消）",
          reviewedById: ctx.client.createdById,
          reviewedAt: new Date(),
        },
      });
      await emitEvent(ctx, "journal.rejected", {
        entity: "IntegrationApproval",
        entityId: pending.id,
        data: { sourceEntryId, sourceNumber: payload.sourceNumber ?? null, note: "作廢（批核前取消）" },
      });
      return ok({ ok: true, alreadyVoid: true, entryId: null, entryNo: null });
    }
    throw new IntegrationError(404, "NOT_FOUND", `找不到分錄：${sourceEntryId}`);
  }
  if (entry.status === "VOID") {
    return ok({ ok: true, alreadyVoid: true, entryId: entry.id, entryNo: entry.entryNo });
  }
  await assertPeriodOpen(ctx.company.id, formatDate(entry.entryDate).slice(0, 7));
  await voidEntry({
    companyId: ctx.company.id,
    userId: ctx.client.createdById,
    entryId: entry.id,
    ip: ctx.ip,
  });
  await emitEvent(ctx, "journal.voided", {
    entity: "JournalEntry",
    entityId: entry.id,
    data: { sourceEntryId, entryId: entry.id, entryNo: entry.entryNo },
  });
  return ok({ ok: true, alreadyVoid: false, entryId: entry.id, entryNo: entry.entryNo });
}

// ---------- approvals ----------

function formatApproval(a: IntegrationApproval): Record<string, unknown> {
  const p = (a.payload ?? {}) as Partial<ApprovalPayload>;
  return {
    id: a.id,
    sourceEntryId: a.sourceEntryId,
    status: a.status,
    postedEntryId: a.postedEntryId,
    reviewNote: a.reviewNote,
    sourceNumber: p.sourceNumber ?? null,
    entryDate: p.entryDate ?? null,
    description: p.description ?? null,
    lines: p.lines ?? [],
    createdAt: a.createdAt.toISOString(),
    reviewedAt: a.reviewedAt ? a.reviewedAt.toISOString() : null,
  };
}

export async function listApprovals(
  ctx: IntegrationContext,
  statusParam: string | null,
): Promise<Result> {
  const status = statusParam?.trim().toUpperCase();
  const valid = status === "PENDING" || status === "APPROVED" || status === "REJECTED";
  const approvals = await prisma.integrationApproval.findMany({
    where: { companyId: ctx.company.id, ...(valid ? { status } : {}) },
    orderBy: { createdAt: "desc" },
    take: 500,
  });
  return ok({ approvals: approvals.map(formatApproval) });
}

const reviewSchema = z.object({ note: z.string().max(500).optional() }).passthrough();

export async function approveApproval(
  ctx: IntegrationContext,
  approvalId: string,
  rawBody: Buffer,
): Promise<Result> {
  const { note } = parseWith(reviewSchema, parseJsonBody(rawBody));
  const approval = await prisma.integrationApproval.findFirst({
    where: { id: approvalId, companyId: ctx.company.id },
  });
  if (!approval) throw new IntegrationError(404, "NOT_FOUND", "找不到批核項目");
  if (approval.status === "APPROVED") {
    return ok({ approval: formatApproval(approval), duplicate: true });
  }
  if (approval.status === "REJECTED") {
    throw new IntegrationError(409, "ALREADY_REVIEWED", "此分錄已被拒絕");
  }
  const payload = approval.payload as unknown as ApprovalPayload;
  const period = payload.entryDate.slice(0, 7);
  await assertPeriodOpen(ctx.company.id, period);

  const reviewerId = ctx.client.createdById;
  const now = new Date();
  // 樂觀鎖搶佔：只有 PENDING 先可以轉 APPROVED，防並發重複入帳
  const claimed = await prisma.integrationApproval.updateMany({
    where: { id: approval.id, status: "PENDING" },
    data: { status: "APPROVED", reviewedById: reviewerId, reviewedAt: now, reviewNote: note ?? null },
  });
  if (claimed.count === 0) {
    const fresh = await prisma.integrationApproval.findUniqueOrThrow({ where: { id: approval.id } });
    if (fresh.status === "APPROVED") return ok({ approval: formatApproval(fresh), duplicate: true });
    throw new IntegrationError(409, "ALREADY_REVIEWED", "此分錄已被處理");
  }

  let posted: Awaited<ReturnType<typeof postEntry>>;
  try {
    posted = await postMapped(ctx, payload, reviewerId);
  } catch (e) {
    // 入帳失敗（例如科目被停用）→ 還原為 PENDING，唔好卡死
    await prisma.integrationApproval
      .updateMany({
        where: { id: approval.id, status: "APPROVED", postedEntryId: null },
        data: { status: "PENDING", reviewedById: null, reviewedAt: null, reviewNote: null },
      })
      .catch(() => {});
    throw e;
  }

  const updated = await prisma.integrationApproval.update({
    where: { id: approval.id },
    data: { postedEntryId: posted.entryId },
  });
  await audit(ctx, "INTEGRATION_APPROVAL_APPROVE", "IntegrationApproval", approval.id, {
    sourceEntryId: payload.sourceEntryId,
    entryId: posted.entryId,
    entryNo: posted.entryNo,
    note: note ?? null,
  });
  await emitEvent(ctx, "journal.approved", {
    entity: "IntegrationApproval",
    entityId: approval.id,
    data: {
      sourceEntryId: payload.sourceEntryId,
      sourceNumber: payload.sourceNumber,
      entryId: posted.entryId,
      entryNo: posted.entryNo,
      hash: posted.hash,
      note: note ?? null,
    },
  });
  return ok({
    approval: formatApproval(updated),
    entry: {
      status: "POSTED",
      entryId: posted.entryId,
      entryNo: posted.entryNo,
      hash: posted.hash,
      prevHash: posted.prevHash,
      sourceEntryId: payload.sourceEntryId,
    },
  });
}

export async function rejectApproval(
  ctx: IntegrationContext,
  approvalId: string,
  rawBody: Buffer,
): Promise<Result> {
  const { note } = parseWith(reviewSchema, parseJsonBody(rawBody));
  const approval = await prisma.integrationApproval.findFirst({
    where: { id: approvalId, companyId: ctx.company.id },
  });
  if (!approval) throw new IntegrationError(404, "NOT_FOUND", "找不到批核項目");
  if (approval.status === "REJECTED") {
    return ok({ approval: formatApproval(approval), duplicate: true });
  }
  if (approval.status === "APPROVED") {
    throw new IntegrationError(409, "ALREADY_APPROVED", "此分錄已批核入帳");
  }
  const payload = approval.payload as unknown as ApprovalPayload;
  const reviewerId = ctx.client.createdById;
  const claimed = await prisma.integrationApproval.updateMany({
    where: { id: approval.id, status: "PENDING" },
    data: {
      status: "REJECTED",
      reviewedById: reviewerId,
      reviewedAt: new Date(),
      reviewNote: note ?? "rejected by reviewer",
    },
  });
  if (claimed.count === 0) {
    const fresh = await prisma.integrationApproval.findUniqueOrThrow({ where: { id: approval.id } });
    if (fresh.status === "REJECTED") return ok({ approval: formatApproval(fresh), duplicate: true });
    throw new IntegrationError(409, "ALREADY_APPROVED", "此分錄已批核入帳");
  }
  const updated = await prisma.integrationApproval.findUniqueOrThrow({ where: { id: approval.id } });
  await audit(ctx, "INTEGRATION_APPROVAL_REJECT", "IntegrationApproval", approval.id, {
    sourceEntryId: payload.sourceEntryId,
    note: updated.reviewNote,
  });
  await emitEvent(ctx, "journal.rejected", {
    entity: "IntegrationApproval",
    entityId: approval.id,
    data: {
      sourceEntryId: payload.sourceEntryId,
      sourceNumber: payload.sourceNumber,
      note: updated.reviewNote,
    },
  });
  return ok({ approval: formatApproval(updated) });
}

// ---------- periods ----------

export async function listPeriods(ctx: IntegrationContext): Promise<Result> {
  const locks = await prisma.periodLock.findMany({
    where: { companyId: ctx.company.id },
    orderBy: { period: "asc" },
  });
  return ok({
    periodLocks: locks.map((l) => ({
      period: l.period,
      note: l.note,
      lockedAt: l.createdAt.toISOString(),
    })),
  });
}

const periodSchema = z.object({
  period: z.string().regex(PERIOD_RE, "期間格式應為 YYYY-MM"),
  note: z.string().max(500).optional(),
});

export async function lockPeriod(ctx: IntegrationContext, rawBody: Buffer): Promise<Result> {
  const { period, note } = parseWith(periodSchema, parseJsonBody(rawBody));
  const lock = await prisma.periodLock.upsert({
    where: { companyId_period: { companyId: ctx.company.id, period } },
    create: {
      companyId: ctx.company.id,
      period,
      note: note ?? null,
      lockedById: ctx.client.createdById,
    },
    update: { note: note ?? null, lockedById: ctx.client.createdById },
  });
  await audit(ctx, "PERIOD_LOCK", "PeriodLock", lock.id, { period, note: lock.note });
  await emitEvent(ctx, "period.locked", {
    entity: "PeriodLock",
    entityId: lock.id,
    data: { period, note: lock.note },
  });
  return ok({
    periodLock: { period: lock.period, note: lock.note, lockedAt: lock.createdAt.toISOString() },
  });
}

export async function unlockPeriod(ctx: IntegrationContext, rawBody: Buffer): Promise<Result> {
  const { period } = parseWith(
    z.object({ period: z.string().regex(PERIOD_RE, "期間格式應為 YYYY-MM") }),
    parseJsonBody(rawBody),
  );
  const deleted = await prisma.periodLock.deleteMany({
    where: { companyId: ctx.company.id, period },
  });
  if (deleted.count > 0) {
    await audit(ctx, "PERIOD_UNLOCK", "PeriodLock", null, { period });
    await emitEvent(ctx, "period.unlocked", {
      entity: "PeriodLock",
      data: { period },
    });
  }
  return ok({ ok: true, removed: deleted.count > 0 });
}

// ---------- documents ----------

function formatDocument(d: IntegrationDocument): Record<string, unknown> {
  return {
    id: d.id,
    documentType: d.documentType,
    documentNo: d.documentNo,
    fileName: d.fileName,
    mimeType: d.mimeType,
    sizeBytes: d.sizeBytes,
    sha256: d.sha256,
    sourceId: d.sourceId,
    partyExternalId: d.partyExternalId,
    entrySourceId: d.entrySourceId,
    entryId: d.entryId,
    createdAt: d.createdAt.toISOString(),
  };
}

function optStr(v: FormDataEntryValue | null, maxLen = 200): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s) return null;
  if (s.length > maxLen) {
    throw new IntegrationError(422, "VALIDATION_ERROR", `欄位長度超過上限（${maxLen}）`);
  }
  return s;
}

export async function uploadDocument(
  ctx: IntegrationContext,
  rawBody: Buffer,
  contentType: string | null,
): Promise<Result> {
  if (!contentType || !contentType.toLowerCase().startsWith("multipart/form-data")) {
    throw new IntegrationError(400, "INVALID_MULTIPART", "Content-Type 必須是 multipart/form-data");
  }
  let form: FormData;
  try {
    form = await new Request("http://internal.local/upload", {
      method: "POST",
      headers: { "content-type": contentType },
      body: new Uint8Array(rawBody),
    }).formData();
  } catch {
    throw new IntegrationError(400, "INVALID_MULTIPART", "無法解析 multipart 表單");
  }
  const file = form.get("file");
  if (!(file instanceof File)) {
    throw new IntegrationError(422, "VALIDATION_ERROR", "缺少 file 欄位");
  }
  const content = Buffer.from(await file.arrayBuffer());
  if (content.length === 0) {
    throw new IntegrationError(422, "VALIDATION_ERROR", "file 內容為空");
  }
  const documentType = optStr(form.get("documentType"), 100) ?? "other";
  const documentNo = optStr(form.get("documentNo"), 200);
  const sourceId = optStr(form.get("sourceId"), 200);
  const partyExternalId = optStr(form.get("partyExternalId"), 200);
  const entrySourceId = optStr(form.get("entrySourceId"), 200);
  const sha256 = sha256Hex(content);

  const existing = await prisma.integrationDocument.findFirst({
    where: {
      companyId: ctx.company.id,
      sha256,
      documentType,
      documentNo,
      sourceId,
    },
  });
  if (existing) {
    return ok({ document: formatDocument(existing), duplicate: true });
  }

  const entry = entrySourceId
    ? await prisma.journalEntry.findFirst({
        where: { companyId: ctx.company.id, sourceEntryId: entrySourceId },
        select: { id: true },
      })
    : null;
  const party = partyExternalId
    ? await prisma.party.findUnique({
        where: { companyId_externalId: { companyId: ctx.company.id, externalId: partyExternalId } },
        select: { id: true },
      })
    : null;

  const doc = await prisma.integrationDocument.create({
    data: {
      companyId: ctx.company.id,
      clientId: ctx.client.id,
      documentType,
      documentNo,
      fileName: (file.name || `upload-${sha256.slice(0, 8)}`).slice(0, 255),
      mimeType: file.type ? file.type.slice(0, 100) : null,
      sizeBytes: content.length,
      sha256,
      content,
      sourceId,
      partyExternalId,
      entrySourceId,
      entryId: entry?.id ?? null,
      partyId: party?.id ?? null,
    },
  });
  await audit(ctx, "INTEGRATION_DOCUMENT_UPLOAD", "IntegrationDocument", doc.id, {
    documentType,
    documentNo,
    fileName: doc.fileName,
    sha256,
    sizeBytes: doc.sizeBytes,
  });
  return ok({ document: formatDocument(doc), duplicate: false }, 201);
}

export async function listDocuments(
  ctx: IntegrationContext,
  params: URLSearchParams,
): Promise<Result> {
  const pick = (k: string): string | undefined => {
    const v = params.get(k)?.trim();
    return v ? v : undefined;
  };
  const documentType = pick("documentType");
  const documentNo = pick("documentNo");
  const sourceId = pick("sourceId");
  const entrySourceId = pick("entrySourceId");
  const docs = await prisma.integrationDocument.findMany({
    where: {
      companyId: ctx.company.id,
      ...(documentType ? { documentType } : {}),
      ...(documentNo ? { documentNo } : {}),
      ...(sourceId ? { sourceId } : {}),
      ...(entrySourceId ? { entrySourceId } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 500,
    select: {
      id: true,
      documentType: true,
      documentNo: true,
      fileName: true,
      mimeType: true,
      sizeBytes: true,
      sha256: true,
      sourceId: true,
      partyExternalId: true,
      entrySourceId: true,
      entryId: true,
      createdAt: true,
    },
  });
  return ok({ documents: docs.map((d) => formatDocument(d as IntegrationDocument)) });
}

// ---------- events ----------

export async function flushIntegrationEvents(ctx: IntegrationContext): Promise<Result> {
  return ok(await flushEvents(ctx));
}

// ============================================================
// T1 貿易文件整合 API
//  POST trade-documents（建立＋發出；發票／收據經 postEntry 入帳）
//  GET  trade-documents
//  GET  trade-documents/:id（含 PDF base64）
// ============================================================

const tradeDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式應為 YYYY-MM-DD");

const tradeLineSchema = z.object({
  description: z.string().min(1).max(500),
  qty: z.union([z.string(), z.number()]),
  unit: z.string().max(50).nullable().optional(),
  unitPrice: z.union([z.string(), z.number()]),
  amount: z.union([z.string(), z.number()]).nullable().optional(),
});

const tradeInstallmentsSchema = z.union([
  z
    .array(z.object({ dueDate: tradeDateSchema, amount: z.union([z.string(), z.number()]) }))
    .max(120),
  z.object({
    count: z.number().int().min(1).max(120),
    firstDueDate: tradeDateSchema.optional(),
    intervalMonths: z.number().int().min(1).max(12).optional(),
    amounts: z.array(z.union([z.string(), z.number()])).max(120).optional(),
  }),
]);

const createTradeDocSchema = z.object({
  docType: z.enum(["QUOTE", "INVOICE", "RECEIPT", "STATEMENT"]),
  partyId: z.string().min(1).max(100).optional(),
  partyExternalId: z.string().min(1).max(200).optional(),
  issueDate: tradeDateSchema,
  dueDate: tradeDateSchema.nullable().optional(),
  currency: z.string().length(3).optional(),
  discount: z.union([z.string(), z.number()]).optional(),
  lines: z.array(tradeLineSchema).max(200).default([]),
  notes: z.string().max(5000).nullable().optional(),
  terms: z.string().max(5000).nullable().optional(),
  installments: tradeInstallmentsSchema.optional(),
  revenueAccountCode: z.string().regex(/^\d{4}$/).nullable().optional(),
  applyToDocumentId: z.string().max(100).nullable().optional(),
  bankAccountCode: z.enum(["1101", "1102"]).optional(),
  sourceSystem: z.string().max(50).optional(),
  sourceId: z.string().max(200).optional(),
});

function mapTradeDocumentError(e: unknown): never {
  // 避免循環 import：以 code 屬性辨識 TradeDocumentError
  if (e && typeof e === "object" && "code" in e && "message" in e) {
    const code = String((e as { code: unknown }).code);
    const message = String((e as { message: unknown }).message);
    const known = [
      "VALIDATION",
      "NOT_FOUND",
      "CONFLICT",
      "INVALID_STATUS",
      "PERIOD_CLOSED",
      "ACCOUNT_NOT_FOUND",
      "FORBIDDEN",
      "POSTING",
    ];
    if (known.includes(code)) {
      if (code === "NOT_FOUND") throw new IntegrationError(404, "NOT_FOUND", message);
      if (code === "FORBIDDEN") throw new IntegrationError(403, "FORBIDDEN", message);
      if (code === "PERIOD_CLOSED") throw new IntegrationError(409, "PERIOD_CLOSED", message);
      if (code === "CONFLICT" || code === "INVALID_STATUS") {
        throw new IntegrationError(409, code, message);
      }
      if (code === "ACCOUNT_NOT_FOUND") {
        throw new IntegrationError(422, "ACCOUNT_NOT_FOUND", message);
      }
      if (code === "POSTING") throw new IntegrationError(409, "POSTING_FAILED", message);
      throw new IntegrationError(422, "VALIDATION_ERROR", message);
    }
  }
  throw e;
}

export function formatTradeDocument(
  d: TradeDocument & {
    lines?: { lineNo: number; description: string; qty: Prisma.Decimal; unit: string | null; unitPrice: Prisma.Decimal; amount: Prisma.Decimal }[];
    installments?: { seq: number; dueDate: Date; amount: Prisma.Decimal; paidAt: Date | null; journalEntryId?: string | null }[];
    party?: Pick<Party, "name"> | null;
  },
): Record<string, unknown> {
  return {
    id: d.id,
    docType: d.docType,
    docNo: d.docNo,
    status: d.status,
    partyId: d.partyId,
    ...(d.party ? { partyName: d.party.name } : {}),
    issueDate: formatDate(d.issueDate),
    dueDate: d.dueDate ? formatDate(d.dueDate) : null,
    currency: d.currency,
    subtotal: d.subtotal.toFixed(2),
    discount: d.discount.toFixed(2),
    total: d.total.toFixed(2),
    notes: d.notes,
    terms: d.terms,
    revenueAccountCode: d.revenueAccountCode,
    sourceSystem: d.sourceSystem,
    sourceId: d.sourceId,
    journalEntryId: d.journalEntryId,
    pdfSha256: d.pdfSha256,
    pdfPath: d.pdfPath,
    ...(d.lines
      ? {
          lines: d.lines.map((l) => ({
            lineNo: l.lineNo,
            description: l.description,
            qty: l.qty.toFixed(3),
            unit: l.unit,
            unitPrice: l.unitPrice.toFixed(2),
            amount: l.amount.toFixed(2),
          })),
        }
      : {}),
    ...(d.installments
      ? {
          installments: d.installments.map((it) => ({
            seq: it.seq,
            dueDate: formatDate(it.dueDate),
            amount: it.amount.toFixed(2),
            paidAt: it.paidAt ? it.paidAt.toISOString() : null,
            journalEntryId: it.journalEntryId ?? null,
          })),
        }
      : {}),
    createdAt: d.createdAt.toISOString(),
  };
}

export async function createTradeDocumentApi(
  ctx: IntegrationContext,
  rawBody: Buffer,
): Promise<Result> {
  const input = parseWith(createTradeDocSchema, parseJsonBody(rawBody));

  let partyId = input.partyId ?? null;
  if (!partyId && input.partyExternalId) {
    const party = await prisma.party.findUnique({
      where: {
        companyId_externalId: { companyId: ctx.company.id, externalId: input.partyExternalId },
      },
      select: { id: true },
    });
    if (party) partyId = party.id;
  }
  if (!partyId) {
    throw new IntegrationError(
      422,
      "VALIDATION_ERROR",
      "必須提供有效嘅 partyId 或 partyExternalId",
    );
  }

  try {
    const created = await createTradeDocument({
      companyId: ctx.company.id,
      userId: ctx.client.createdById,
      docType: input.docType,
      partyId,
      issueDate: input.issueDate,
      dueDate: input.dueDate ?? null,
      currency: input.currency ?? "HKD",
      discount: input.discount,
      lines: input.lines,
      notes: input.notes ?? null,
      terms: input.terms ?? null,
      installments: input.installments,
      revenueAccountCode: input.revenueAccountCode,
      sourceSystem: input.sourceSystem ?? "integration",
      sourceId: input.sourceId ?? ctx.client.keyId,
      ip: ctx.ip,
    });

    const issued = await issueTradeDocument({
      companyId: ctx.company.id,
      userId: ctx.client.createdById,
      documentId: created.id,
      bankAccountCode: input.bankAccountCode,
      applyToDocumentId: input.applyToDocumentId ?? null,
      ip: ctx.ip,
    });

    await audit(ctx, "TRADE_DOC_ISSUE", "TradeDocument", issued.document.id, {
      docType: issued.document.docType,
      docNo: issued.document.docNo,
      total: issued.document.total.toFixed(2),
      journalEntryId: issued.journalEntryId,
      journalEntryNo: issued.journalEntryNo,
      sha256: issued.sha256,
      pdfPath: issued.pdfPath,
      duplicate: issued.alreadyIssued,
    });

    await emitEvent(ctx, "trade_document.issued", {
      entity: "TradeDocument",
      entityId: issued.document.id,
      data: {
        docType: issued.document.docType,
        docNo: issued.document.docNo,
        partyId: issued.document.partyId,
        total: issued.document.total.toFixed(2),
        journalEntryId: issued.journalEntryId,
        sha256: issued.sha256,
      },
    }).catch(() => {});

    return ok(
      {
        document: formatTradeDocument(issued.document),
        duplicate: issued.alreadyIssued,
        entry: issued.journalEntryId
          ? {
              entryId: issued.journalEntryId,
              entryNo: issued.journalEntryNo,
              sourceEntryId:
                issued.document.docType === "INVOICE"
                  ? `tdoc:invoice:${issued.document.id}`
                  : issued.document.docType === "RECEIPT"
                    ? `tdoc:receipt:${issued.document.id}`
                    : null,
            }
          : null,
        pdf: {
          sha256: issued.sha256,
          pdfPath: issued.pdfPath,
          archiveMode: issued.archiveMode,
        },
      },
      201,
    );
  } catch (e) {
    mapTradeDocumentError(e);
  }
}

export async function listTradeDocumentsApi(
  ctx: IntegrationContext,
  params: URLSearchParams,
): Promise<Result> {
  const pick = (k: string): string | undefined => {
    const v = params.get(k)?.trim();
    return v ? v : undefined;
  };
  const docType = pick("docType");
  const status = pick("status");
  const partyId = pick("partyId");
  const fromDate = pick("fromDate");
  const toDate = pick("toDate");
  const limitRaw = Number(pick("limit") ?? "100");
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 500) : 100;

  const validDocTypes = ["QUOTE", "INVOICE", "RECEIPT", "STATEMENT"];
  const validStatuses = ["DRAFT", "ISSUED", "ACCEPTED", "PAID", "VOID"];
  if (docType && !validDocTypes.includes(docType)) {
    throw new IntegrationError(422, "VALIDATION_ERROR", `docType 無效：${docType}`);
  }
  if (status && !validStatuses.includes(status)) {
    throw new IntegrationError(422, "VALIDATION_ERROR", `status 無效：${status}`);
  }
  try {
    const documents = await listTradeDocuments({
      companyId: ctx.company.id,
      docType: docType as "QUOTE" | "INVOICE" | "RECEIPT" | "STATEMENT" | undefined,
      status: status as "DRAFT" | "ISSUED" | "ACCEPTED" | "PAID" | "VOID" | undefined,
      partyId,
      fromDate,
      toDate,
      limit,
    });
    return ok({
      documents: documents.map((d) => formatTradeDocument(d)),
    });
  } catch (e) {
    mapTradeDocumentError(e);
  }
}

export async function getTradeDocumentApi(
  ctx: IntegrationContext,
  documentId: string,
  params: URLSearchParams,
): Promise<Result> {
  const includePdf = params.get("pdf") !== "0";
  try {
    const result = await getTradeDocumentPdf({
      companyId: ctx.company.id,
      documentId,
    });
    return ok({
      document: formatTradeDocument(result.document),
      ...(includePdf
        ? {
            pdf: {
              filename: result.filename,
              sha256: result.sha256,
              sizeBytes: result.sizeBytes,
              pdfBase64: result.buffer.toString("base64"),
            },
          }
        : {}),
    });
  } catch (e) {
    mapTradeDocumentError(e);
  }
}

// ============================================================
// T0 報告 PDF 整合 API：POST reports/pdf
// ============================================================

const reportPdfSchema = z.object({
  type: z.enum([
    "journal-logic",
    "asset-classification",
    "ad-spend",
    "cost-reduction",
    "profitability",
    "automation-efficiency",
    "company-workflow",
  ]),
  period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "期間格式應為 YYYY-MM"),
  selectedEntryIds: z.array(z.string()).max(50).optional(),
});

export async function generateReportPdfApi(
  ctx: IntegrationContext,
  rawBody: Buffer,
): Promise<Result> {
  const input = parseWith(reportPdfSchema, parseJsonBody(rawBody));
  try {
    const result = await generateReportPdf({
      companyId: ctx.company.id,
      userId: ctx.client.createdById,
      type: input.type,
      period: input.period,
      selectedEntryIds: input.selectedEntryIds,
      ip: ctx.ip,
    });
    await audit(ctx, "REPORT_PDF_GENERATE", "Report", `${input.type}:${input.period}`, {
      type: input.type,
      period: input.period,
      sha256: result.sha256,
      sizeBytes: result.sizeBytes,
      pdfPath: result.pdfPath,
      archiveMode: result.archiveMode,
      via: "integration",
    });
    return ok({
      type: result.type,
      period: result.period,
      title: result.title,
      ecst: result.ecst,
      filename: result.filename,
      sha256: result.sha256,
      sizeBytes: result.sizeBytes,
      pdfPath: result.pdfPath,
      archiveMode: result.archiveMode,
      pdfBase64: result.buffer.toString("base64"),
    });
  } catch (e) {
    if (e instanceof Error && e.name === "ReportPdfError") {
      const code = (e as Error & { code?: string }).code;
      throw new IntegrationError(
        code === "VALIDATION" ? 422 : 404,
        code ?? "REPORT_ERROR",
        e.message,
      );
    }
    throw e;
  }
}

// ============================================================
// Pack C — 教育／課程管理 API
//   POST education/students
//   GET  education/students
//   POST education/enrollments
//   POST education/tuition-invoices
//   GET  education/tuition-invoices
//   POST education/receipts
//   GET  education/receipts
//   POST education/receipts/:id/confirm
//   GET/POST education/courses
//   GET/POST education/classes
//   GET/POST education/attendance
//   GET  education/attendance/summary
//  學費單／收據均重用 createTradeDocument + issueTradeDocument（postEntry）
// ============================================================

function mapEducationError(e: unknown): never {
  if (e instanceof EducationError) {
    if (e.code === "NOT_FOUND") throw new IntegrationError(404, "NOT_FOUND", e.message);
    if (e.code === "CONFLICT" || e.code === "INVALID_STATUS") {
      throw new IntegrationError(409, "CONFLICT", e.message);
    }
    throw new IntegrationError(422, "VALIDATION_ERROR", e.message);
  }
  if (e instanceof TradeDocumentError) mapTradeDocumentError(e);
  throw e;
}

const educationStudentSchema = z.object({
  name: z.string().min(1).max(120),
  nameEn: z.string().max(120).nullable().optional(),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  school: z.string().max(200).nullable().optional(),
  phone: z.string().max(40).nullable().optional(),
  email: z.string().max(200).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  guardian: z
    .object({
      name: z.string().min(1).max(120),
      phone: z.string().max(40).nullable().optional(),
      whatsappPhone: z.string().max(40).nullable().optional(),
      email: z.string().max(200).nullable().optional(),
      relationship: z.string().max(40).nullable().optional(),
    })
    .nullable()
    .optional(),
});

export async function createEducationStudentApi(
  ctx: IntegrationContext,
  rawBody: Buffer,
): Promise<Result> {
  const input = parseWith(educationStudentSchema, parseJsonBody(rawBody));
  try {
    const student = await createEducationStudent({
      companyId: ctx.company.id,
      userId: ctx.client.createdById,
      ...input,
      ip: ctx.ip,
    });
    await audit(ctx, "EDUCATION_STUDENT_CREATE", "Student", student.id, {
      studentNo: student.studentNo,
      name: student.name,
      guardians: student.guardians.length,
    });
    return ok(
      {
        student: {
          id: student.id,
          studentNo: student.studentNo,
          name: student.name,
          status: student.status,
          guardians: student.guardians.map((link) => ({
            guardianId: link.guardianId,
            name: link.guardian.name,
            whatsappPhone: link.guardian.whatsappPhone,
            partyId: link.guardian.partyId,
            isPrimary: link.isPrimary,
          })),
        },
      },
      201,
    );
  } catch (e) {
    mapEducationError(e);
  }
}

export async function listEducationStudentsApi(
  ctx: IntegrationContext,
  params: URLSearchParams,
): Promise<Result> {
  const status = params.get("status")?.trim() || undefined;
  const students = await listEducationStudents(ctx.company.id, status ? { status } : {});
  return ok({
    students: students.map((student) => ({
      id: student.id,
      studentNo: student.studentNo,
      name: student.name,
      status: student.status,
      guardians: student.guardians.map((link) => ({
        guardianId: link.guardianId,
        name: link.guardian.name,
        whatsappPhone: link.guardian.whatsappPhone,
      })),
    })),
  });
}

const educationEnrollmentSchema = z.object({
  studentId: z.string().optional(),
  studentRef: z.string().optional(),
  courseId: z.string().optional(),
  courseCode: z.string().optional(),
  classId: z.string().nullable().optional(),
  classCode: z.string().nullable().optional(),
  guardianId: z.string().nullable().optional(),
  planType: z.enum(["PER_LESSON", "MONTHLY", "PER_TERM"]).optional(),
  fee: z.union([z.string(), z.number()]).optional(),
  discountType: z.enum(["NONE", "PERCENT", "FIXED"]).optional(),
  discountValue: z.union([z.string(), z.number()]).optional(),
  lessonsPerPeriod: z.number().int().min(1).max(200).nullable().optional(),
  termName: z.string().max(60).nullable().optional(),
  billingDay: z.number().int().min(1).max(28).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});

export async function createEducationEnrollmentApi(
  ctx: IntegrationContext,
  rawBody: Buffer,
): Promise<Result> {
  const input = parseWith(educationEnrollmentSchema, parseJsonBody(rawBody));
  try {
    const enrollment = await enrollEducationStudent({
      companyId: ctx.company.id,
      userId: ctx.client.createdById,
      ...input,
      startDate: input.startDate ?? new Date().toISOString().slice(0, 10),
      ip: ctx.ip,
    });
    await audit(ctx, "EDUCATION_ENROLL", "Enrollment", enrollment.id, {
      enrollmentNo: enrollment.enrollmentNo,
      studentId: enrollment.studentId,
      courseId: enrollment.courseId,
      planType: enrollment.planType,
      netFee: enrollment.netFee.toFixed(2),
    });
    return ok(
      {
        enrollment: {
          id: enrollment.id,
          enrollmentNo: enrollment.enrollmentNo,
          studentId: enrollment.studentId,
          studentName: enrollment.student.name,
          courseId: enrollment.courseId,
          courseCode: enrollment.course.code,
          classId: enrollment.classId,
          classCode: enrollment.courseClass?.code ?? null,
          partyId: enrollment.partyId,
          partyName: enrollment.party.name,
          planType: enrollment.planType,
          fee: enrollment.fee.toFixed(2),
          discountType: enrollment.discountType,
          discountValue: enrollment.discountValue.toFixed(2),
          netFee: enrollment.netFee.toFixed(2),
          lessonsPerPeriod: enrollment.lessonsPerPeriod,
          termName: enrollment.termName,
          startDate: formatDate(enrollment.startDate),
          endDate: enrollment.endDate ? formatDate(enrollment.endDate) : null,
          status: enrollment.status,
        },
      },
      201,
    );
  } catch (e) {
    mapEducationError(e);
  }
}

const educationTuitionSchema = z.object({
  enrollmentId: z.string().optional(),
  enrollmentNo: z.string().optional(),
  period: z.string().min(1).max(60),
  issueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});

export async function generateEducationTuitionApi(
  ctx: IntegrationContext,
  rawBody: Buffer,
): Promise<Result> {
  const input = parseWith(educationTuitionSchema, parseJsonBody(rawBody));
  if (!input.enrollmentId && !input.enrollmentNo) {
    throw new IntegrationError(422, "VALIDATION_ERROR", "必須提供 enrollmentId 或 enrollmentNo");
  }
  try {
    const result = await generateEducationTuitionInvoice({
      companyId: ctx.company.id,
      userId: ctx.client.createdById,
      ...input,
      ip: ctx.ip,
    });
    await audit(ctx, "EDUCATION_TUITION_INVOICE", "TuitionInvoice", result.tuitionInvoice.id, {
      enrollmentNo: result.tuitionInvoice.enrollmentNo,
      period: result.tuitionInvoice.period,
      docNo: result.tuitionInvoice.docNo,
      total: result.tuitionInvoice.total,
      duplicate: !result.created,
    });
    return ok(result, result.created ? 201 : 200);
  } catch (e) {
    mapEducationError(e);
  }
}

export async function listEducationTuitionApi(
  ctx: IntegrationContext,
  params: URLSearchParams,
): Promise<Result> {
  const pick = (key: string): string | undefined => {
    const value = params.get(key)?.trim();
    return value ? value : undefined;
  };
  const invoices = await listEducationTuitionInvoices(ctx.company.id, {
    period: pick("period"),
    status: pick("status"),
    studentId: pick("studentId"),
  });
  return ok({ invoices });
}

const educationReceiptSchema = z.object({
  invoiceDocNo: z.string().max(60).nullable().optional(),
  amount: z.union([z.string(), z.number()]),
  paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  payerName: z.string().max(120).nullable().optional(),
  studentName: z.string().max(120).nullable().optional(),
  bankRef: z.string().max(120).nullable().optional(),
  rawText: z.string().max(5000).nullable().optional(),
  sourceFilename: z.string().max(255).nullable().optional(),
  sourceSha256: z.string().max(64).nullable().optional(),
  extractedJson: z.unknown().optional(),
  autoConfirm: z.boolean().optional(),
  sourceMimeType: z.string().max(80).nullable().optional(),
  sourceContentBase64: z.string().max(12_000_000).nullable().optional(),
});

export async function createEducationReceiptApi(
  ctx: IntegrationContext,
  rawBody: Buffer,
): Promise<Result> {
  const input = parseWith(educationReceiptSchema, parseJsonBody(rawBody));
  try {
    const { autoConfirm: _autoConfirm, sourceContentBase64, ...receiptInput } = input;
    const result = await createEducationTuitionReceipt({
      companyId: ctx.company.id,
      userId: ctx.client.createdById,
      ...receiptInput,
      extractedJson: input.extractedJson ?? null,
      sourceContent: sourceContentBase64 ? Buffer.from(sourceContentBase64, "base64") : null,
      ip: ctx.ip,
    });
    let auto = null;
    if (input.autoConfirm && !result.duplicate) {
      auto = await maybeAutoConfirmTuitionReceipt({
        companyId: ctx.company.id,
        userId: ctx.client.createdById,
        receiptId: result.receipt.id,
        ip: ctx.ip,
      });
    }
    await audit(ctx, "EDUCATION_TUITION_RECEIPT", "TuitionReceipt", result.receipt.id, {
      status: auto?.receipt.status ?? result.receipt.status,
      invoiceDocNo: result.receipt.invoiceDocNo,
      amount: result.receipt.amount,
      duplicate: result.duplicate,
      autoConfirmed: auto?.autoConfirmed ?? false,
    });
    return ok(
      { ...result, receipt: auto?.receipt ?? result.receipt, autoConfirm: auto },
      result.duplicate ? 200 : 201,
    );
  } catch (e) {
    mapEducationError(e);
  }
}

export async function confirmEducationReceiptApi(
  ctx: IntegrationContext,
  receiptId: string,
): Promise<Result> {
  try {
    const result = await confirmEducationTuitionReceipt({
      companyId: ctx.company.id,
      userId: ctx.client.createdById,
      receiptId,
      ip: ctx.ip,
    });
    await audit(ctx, "EDUCATION_TUITION_RECEIPT_CONFIRM", "TuitionReceipt", receiptId, {
      invoiceDocNo: result.receipt.invoiceDocNo,
      receiptDocNo: result.receipt.receiptDocNo,
      amount: result.receipt.amount,
      duplicate: result.alreadyConfirmed,
    });
    return ok(result);
  } catch (e) {
    mapEducationError(e);
  }
}

export async function getEducationParentContextApi(
  ctx: IntegrationContext,
  params: URLSearchParams,
): Promise<Result> {
  const phone = params.get("phone")?.trim() ?? "";
  if (!phone) throw new IntegrationError(422, "VALIDATION_ERROR", "缺少 phone");
  try {
    return ok(await findParentEducationContext(ctx.company.id, phone));
  } catch (e) {
    mapEducationError(e);
  }
}

const educationLeaveSchema = z.object({
  phone: z.string().min(8).max(20).nullable().optional(),
  sessionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  enrollmentNo: z.string().max(40).nullable().optional(),
  remark: z.string().max(500).nullable().optional(),
});

export async function createEducationLeaveApi(
  ctx: IntegrationContext,
  rawBody: Buffer,
): Promise<Result> {
  const input = parseWith(educationLeaveSchema, parseJsonBody(rawBody));
  try {
    const result = await requestParentLeave({
      companyId: ctx.company.id,
      userId: ctx.client.createdById,
      phone: input.phone ?? "",
      sessionDate: input.sessionDate,
      enrollmentNo: input.enrollmentNo,
      remark: input.remark,
      ip: ctx.ip,
    });
    await audit(ctx, "EDUCATION_PARENT_LEAVE", "AttendanceRecord", result.record.id, {
      enrollmentNo: result.enrollment.enrollmentNo,
      sessionDate: input.sessionDate,
      makeupDate: result.makeup?.makeupDate ?? null,
      needsStaff: result.needsStaff,
    });
    return ok(result, 201);
  } catch (e) {
    mapEducationError(e);
  }
}

export async function listEducationMakeupsApi(
  ctx: IntegrationContext,
  params: URLSearchParams,
): Promise<Result> {
  const enrollmentId = params.get("enrollmentId")?.trim() || undefined;
  return ok({ makeups: await listEducationMakeups(ctx.company.id, { enrollmentId }) });
}

const educationMakeupSchema = z.object({
  enrollmentNo: z.string().min(1).max(40),
  originalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  makeupDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  remark: z.string().max(500).nullable().optional(),
});

export async function createEducationMakeupApi(
  ctx: IntegrationContext,
  rawBody: Buffer,
): Promise<Result> {
  const input = parseWith(educationMakeupSchema, parseJsonBody(rawBody));
  try {
    const makeup = await scheduleEducationMakeup({
      companyId: ctx.company.id,
      userId: ctx.client.createdById,
      enrollmentNo: input.enrollmentNo,
      originalDate: input.originalDate,
      makeupDate: input.makeupDate,
      remark: input.remark ?? null,
    });
    await audit(ctx, "EDUCATION_MAKEUP_SCHEDULE", "MakeupLesson", makeup.id, {
      enrollmentNo: input.enrollmentNo,
      originalDate: input.originalDate,
      makeupDate: input.makeupDate,
    });
    return ok({ makeup }, 201);
  } catch (e) {
    mapEducationError(e);
  }
}

export async function listEducationCoursesApi(ctx: IntegrationContext): Promise<Result> {
  const rows = await listEducationCourses(ctx.company.id);
  return ok({
    courses: rows.map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      planType: row.planType,
      fee: row.fee.toFixed(2),
      maxLeavePerTerm: row.maxLeavePerTerm,
      status: row.status,
    })),
  });
}

const educationCourseSchema = z.object({
  name: z.string().min(1).max(120),
  fee: z.union([z.string(), z.number()]),
  code: z.string().max(40).nullable().optional(),
  planType: z.enum(["PER_LESSON", "MONTHLY", "PER_TERM"]).optional(),
  maxLeavePerTerm: z.number().int().nonnegative().nullable().optional(),
});

export async function createEducationCourseApi(
  ctx: IntegrationContext,
  rawBody: Buffer,
): Promise<Result> {
  const input = parseWith(educationCourseSchema, parseJsonBody(rawBody));
  try {
    const course = await createEducationCourse({
      companyId: ctx.company.id,
      userId: ctx.client.createdById,
      name: input.name,
      fee: input.fee,
      code: input.code,
      planType: input.planType,
      maxLeavePerTerm: input.maxLeavePerTerm,
      ip: ctx.ip,
    });
    await audit(ctx, "EDUCATION_COURSE_CREATE", "Course", course.id, {
      code: course.code,
      name: course.name,
    });
    return ok(
      {
        course: {
          id: course.id,
          code: course.code,
          name: course.name,
          planType: course.planType,
          fee: course.fee.toFixed(2),
          maxLeavePerTerm: course.maxLeavePerTerm,
        },
      },
      201,
    );
  } catch (e) {
    mapEducationError(e);
  }
}

export async function listEducationClassesApi(
  ctx: IntegrationContext,
  params: URLSearchParams,
): Promise<Result> {
  const courseId = params.get("courseId")?.trim() || undefined;
  const rows = await listEducationClasses(ctx.company.id, { courseId });
  return ok({
    classes: rows.map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      room: row.room,
      kind: row.kind,
      courseCode: row.course.code,
      courseName: row.course.name,
      tutorName: row.tutor?.name ?? null,
      schedules: row.schedules.map((slot) => ({
        weekday: slot.weekday,
        startTime: slot.startTime,
        endTime: slot.endTime,
        room: slot.room,
      })),
    })),
  });
}

const educationClassSchema = z.object({
  courseCode: z.string().min(1).max(40),
  name: z.string().min(1).max(120),
  room: z.string().min(1).max(40),
  tutorNo: z.string().max(40).nullable().optional(),
  kind: z.enum(["regular", "practice"]).nullable().optional(),
  schedules: z
    .array(
      z.object({
        weekday: z.number().int().min(0).max(6),
        startTime: z.string().regex(/^\d{2}:\d{2}$/),
        endTime: z.string().regex(/^\d{2}:\d{2}$/),
        room: z.string().max(40).nullable().optional(),
      }),
    )
    .optional(),
});

export async function createEducationClassApi(
  ctx: IntegrationContext,
  rawBody: Buffer,
): Promise<Result> {
  const input = parseWith(educationClassSchema, parseJsonBody(rawBody));
  try {
    const klass = await createEducationClass({
      companyId: ctx.company.id,
      userId: ctx.client.createdById,
      courseCode: input.courseCode,
      name: input.name,
      room: input.room,
      tutorNo: input.tutorNo,
      kind: input.kind,
      schedules: input.schedules,
      ip: ctx.ip,
    });
    await audit(ctx, "EDUCATION_CLASS_CREATE", "CourseClass", klass.id, {
      code: klass.code,
      name: klass.name,
      room: klass.room,
    });
    return ok(
      {
        class: {
          id: klass.id,
          code: klass.code,
          name: klass.name,
          room: klass.room,
          kind: klass.kind,
          courseCode: klass.course.code,
          tutorName: klass.tutor?.name ?? null,
        },
      },
      201,
    );
  } catch (e) {
    mapEducationError(e);
  }
}

export async function listEducationAttendanceApi(
  ctx: IntegrationContext,
  params: URLSearchParams,
): Promise<Result> {
  const sessionDate = params.get("sessionDate")?.trim() || undefined;
  const rows = await listEducationAttendance(ctx.company.id, { sessionDate });
  return ok({
    attendance: rows.map((row) => ({
      id: row.id,
      sessionDate: row.sessionDate.toISOString().slice(0, 10),
      status: row.status,
      studentName: row.student.name,
      studentNo: row.student.studentNo,
      enrollmentNo: row.enrollment.enrollmentNo,
      classCode: row.enrollment.courseClass?.code ?? null,
    })),
  });
}

const educationAttendanceSchema = z.object({
  classRef: z.string().min(1).max(80),
  sessionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  entries: z
    .array(
      z.object({
        studentRef: z.string().min(1).max(80),
        status: z.string().min(1).max(20),
        remark: z.string().max(500).nullable().optional(),
      }),
    )
    .min(1),
});

export async function rollEducationAttendanceApi(
  ctx: IntegrationContext,
  rawBody: Buffer,
): Promise<Result> {
  const input = parseWith(educationAttendanceSchema, parseJsonBody(rawBody));
  try {
    const result = await rollCallAttendance({
      companyId: ctx.company.id,
      userId: ctx.client.createdById,
      ...input,
      recordedBy: ctx.actor ?? ctx.client.createdById,
      ip: ctx.ip,
    });
    await audit(ctx, "EDUCATION_ATTENDANCE_ROLL", "CourseClass", result.klass.id, {
      classCode: result.klass.code,
      sessionDate: result.sessionDate,
      count: result.records.length,
    });
    return ok(result, 201);
  } catch (e) {
    mapEducationError(e);
  }
}

export async function summarizeEducationAttendanceApi(
  ctx: IntegrationContext,
  params: URLSearchParams,
): Promise<Result> {
  const studentRef = params.get("student")?.trim() || "";
  const summary = await getEducationAttendanceSummary({ companyId: ctx.company.id });
  const rows = studentRef
    ? summary.rows.filter(
        (row) => row.studentNo === studentRef || row.studentName === studentRef,
      )
    : summary.rows;
  if (studentRef && rows.length === 0) {
    throw new IntegrationError(404, "NOT_FOUND", `找不到學生出席紀錄：${studentRef}`);
  }
  const totals = rows.reduce(
    (acc, row) => {
      acc.present += row.present;
      acc.absent += row.absent;
      acc.late += row.late;
      acc.leave += row.leave;
      acc.makeup += row.makeup;
      acc.total += row.total;
      return acc;
    },
    { present: 0, absent: 0, late: 0, leave: 0, makeup: 0, total: 0 },
  );
  const attended = totals.present + totals.late + totals.makeup;
  return ok({
    summary: {
      ...totals,
      attendanceRate: totals.total ? attended / totals.total : 0,
    },
  });
}

export async function listEducationReceiptsApi(
  ctx: IntegrationContext,
  params: URLSearchParams,
): Promise<Result> {
  const status = params.get("status")?.trim() || undefined;
  return ok({ receipts: await listEducationTuitionReceipts(ctx.company.id, { status }) });
}

export async function listEducationTutorsApi(ctx: IntegrationContext): Promise<Result> {
  const rows = await listEducationTutors(ctx.company.id);
  return ok({
    tutors: rows.map((row) => ({
      id: row.id,
      tutorNo: row.tutorNo,
      name: row.name,
      phone: row.phone,
    })),
  });
}

export async function createEducationTutorApi(
  ctx: IntegrationContext,
  rawBody: Buffer,
): Promise<Result> {
  const input = parseWith(z.object({ name: z.string().min(1).max(120) }), parseJsonBody(rawBody));
  try {
    const tutor = await createEducationTutor({
      companyId: ctx.company.id,
      userId: ctx.client.createdById,
      name: input.name,
    });
    return ok({ tutor: { id: tutor.id, tutorNo: tutor.tutorNo, name: tutor.name } }, 201);
  } catch (e) {
    mapEducationError(e);
  }
}

export async function generateEducationTuitionBatchApi(
  ctx: IntegrationContext,
  rawBody: Buffer,
): Promise<Result> {
  const input = parseWith(z.object({ period: z.string().min(1).max(60) }), parseJsonBody(rawBody));
  try {
    return ok(
      await generateTuitionInvoicesForPeriod({
        companyId: ctx.company.id,
        userId: ctx.client.createdById,
        period: input.period,
        ip: ctx.ip,
      }),
    );
  } catch (e) {
    mapEducationError(e);
  }
}

export async function attachEducationReceiptApi(
  ctx: IntegrationContext,
  receiptId: string,
  rawBody: Buffer,
): Promise<Result> {
  const input = parseWith(z.object({ invoiceDocNo: z.string().min(1).max(60) }), parseJsonBody(rawBody));
  try {
    const receipt = await attachTuitionReceiptInvoice({
      companyId: ctx.company.id,
      userId: ctx.client.createdById,
      receiptId,
      invoiceDocNo: input.invoiceDocNo,
      ip: ctx.ip,
    });
    return ok({ receipt });
  } catch (e) {
    mapEducationError(e);
  }
}

export async function rejectEducationReceiptApi(
  ctx: IntegrationContext,
  receiptId: string,
): Promise<Result> {
  try {
    const receipt = await rejectTuitionReceipt({
      companyId: ctx.company.id,
      userId: ctx.client.createdById,
      receiptId,
      ip: ctx.ip,
    });
    return ok({ receipt });
  } catch (e) {
    mapEducationError(e);
  }
}

export async function updateEducationMakeupApi(
  ctx: IntegrationContext,
  makeupId: string,
  status: "completed" | "cancelled",
): Promise<Result> {
  try {
    const makeup = await updateMakeupStatus({
      companyId: ctx.company.id,
      userId: ctx.client.createdById,
      makeupId,
      status,
      recordAttendance: status === "completed",
    });
    return ok({ makeup });
  } catch (e) {
    mapEducationError(e);
  }
}

export async function listEducationNotificationsApi(
  ctx: IntegrationContext,
  params: URLSearchParams,
): Promise<Result> {
  const status = params.get("status")?.trim() || undefined;
  return ok({
    notifications: await listEducationNotifications(ctx.company.id, { status, limit: 50 }),
  });
}

export async function markEducationNotificationSentApi(
  ctx: IntegrationContext,
  notificationId: string,
): Promise<Result> {
  try {
    return ok({
      notification: await sendNotificationNow({
        companyId: ctx.company.id,
        userId: ctx.client.createdById,
        notificationId,
        ip: ctx.ip,
      }),
    });
  } catch (e) {
    mapEducationError(e);
  }
}

export async function queueEducationClassRemindersApi(
  ctx: IntegrationContext,
  rawBody: Buffer,
): Promise<Result> {
  const input = parseWith(
    z.object({
      classRef: z.string().min(1).max(80),
      sessionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }),
    parseJsonBody(rawBody),
  );
  try {
    return ok(
      await queueClassReminders({
        companyId: ctx.company.id,
        userId: ctx.client.createdById,
        ...input,
      }),
      201,
    );
  } catch (e) {
    mapEducationError(e);
  }
}

export async function educationStatementPdfApi(
  ctx: IntegrationContext,
  params: URLSearchParams,
): Promise<Result> {
  const studentRef = params.get("student")?.trim() ?? "";
  const period = params.get("period")?.trim() ?? "";
  if (!studentRef || !period) {
    throw new IntegrationError(422, "VALIDATION_ERROR", "缺少 student 或 period");
  }
  try {
    const students = await listEducationStudents(ctx.company.id);
    const student = students.find(
      (row) => row.studentNo === studentRef || row.name === studentRef || row.id === studentRef,
    );
    if (!student) throw new EducationError("NOT_FOUND", `找不到學生：${studentRef}`);
    const partyId =
      student.guardians.find((link) => link.guardian.partyId)?.guardian.partyId ??
      (
        await prisma.enrollment.findFirst({
          where: { companyId: ctx.company.id, studentId: student.id, status: "ACTIVE" },
          select: { partyId: true },
        })
      )?.partyId;
    if (!partyId) throw new EducationError("NOT_FOUND", "呢個學生未有家長帳戶");
    const pdf = await generateParentStatementPdf({
      companyId: ctx.company.id,
      partyId,
      period,
    });
    return ok({
      filename: pdf.filename,
      pdfBase64: pdf.buffer.toString("base64"),
    });
  } catch (e) {
    mapEducationError(e);
  }
}

export async function educationTimetablePdfApi(
  ctx: IntegrationContext,
  params: URLSearchParams,
): Promise<Result> {
  const classRef = params.get("class")?.trim() || "";
  try {
    let classId: string | null = null;
    if (classRef) {
      const klass = await prisma.courseClass.findFirst({
        where: {
          companyId: ctx.company.id,
          OR: [{ id: classRef }, { code: classRef.toUpperCase() }, { name: classRef }],
        },
        select: { id: true },
      });
      if (!klass) throw new EducationError("NOT_FOUND", `找不到班別：${classRef}`);
      classId = klass.id;
    }
    const pdf = await generateTimetablePdf({ companyId: ctx.company.id, classId });
    return ok({
      filename: pdf.filename,
      pdfBase64: pdf.buffer.toString("base64"),
    });
  } catch (e) {
    mapEducationError(e);
  }
}
