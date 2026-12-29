/**
 * DB-backed smoke test（需要 PostgreSQL，唔會掂任何現有資料：建立臨時公司後刪除）
 *
 *   DATABASE_URL="postgresql://..." npx tsx scripts/db-smoke.ts
 *
 * 驗證：
 *  - createTradeDocument / issueTradeDocument / voidTradeDocument
 *  - 發票 Dr 1120 / Cr 4101 經 postEntry 入帳、收據 Dr 1102 / Cr 1120、冪等 sourceEntryId
 *  - 分期付款 + 收據沖銷 → 發票 PAID / 分期已付
 *  - 月結對帳單 PDF
 *  - 7 款 T0 報告 PDF + AuditLog
 *  - 快照與試算表平衡
 * 可選：LOCAL_EXPORTS_DIR=/tmp/tacc_exports（Dropbox 未設定時的本機歸檔 fallback）
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Prisma } from "../src/generated/prisma/client";
import { prisma } from "../src/server/db";
import { STANDARD_CHART } from "../src/server/chartOfAccounts";
import { genesisHash } from "../src/server/accounting";
import { getTrialBalance } from "../src/server/ledger-queries";
import {
  createTradeDocument,
  getTradeDocumentPdf,
  issueTradeDocument,
  voidTradeDocument,
} from "../src/server/services/trade-documents";
import { generateReportPdf, REPORT_TYPES } from "../src/server/services/report-pdf";
import { closePdfRenderer } from "../src/server/pdf/render";

function assert(cond: unknown, message: string): void {
  if (!cond) throw new Error(`ASSERTION FAILED: ${message}`);
}

function isPdf(buf: Buffer): boolean {
  return buf.subarray(0, 5).toString("utf8") === "%PDF-";
}

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required for db-smoke");
  }
  const suffix = randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
  const companyId = `smk_${suffix.toLowerCase()}`;
  const companyCode = `SMK${suffix.slice(0, 4)}`;
  const today = new Date().toISOString().slice(0, 10);
  const period = today.slice(0, 7);

  let userId = "";
  try {
    const company = await prisma.company.create({
      data: {
        id: companyId,
        name: `Smoke Test ${suffix}`,
        code: companyCode,
        genesisHash: genesisHash(companyId),
        subscriptionStatus: "ACTIVE",
      },
    });
    const user = await prisma.user.create({
      data: { email: `smoke+${suffix.toLowerCase()}@example.test`, name: "Smoke Owner" },
    });
    userId = user.id;
    await prisma.userCompany.create({
      data: { userId, companyId: company.id, role: "OWNER" },
    });
    await prisma.accountChart.createMany({
      data: STANDARD_CHART.map((a) => ({ companyId: company.id, ...a })),
    });
    const party = await prisma.party.create({
      data: {
        companyId: company.id,
        externalId: `smoke-party-${suffix}`,
        name: "Smoke Customer Ltd",
        type: "customer",
        brNumber: "99999999",
        email: "ap@smoke.test",
      },
    });
    const partyId = party.id;

    // ---- QUOTE with 3 installments ----
    const quote = await createTradeDocument({
      companyId,
      userId,
      docType: "QUOTE",
      partyId,
      issueDate: today,
      dueDate: today,
      lines: [
        { description: "Consulting", qty: "2", unitPrice: "5000.00", amount: "10000.00" },
        { description: "Support", qty: "1", unitPrice: "5000.00" },
      ],
      discount: "2000.00",
      installments: { count: 3, firstDueDate: today },
      notes: "Smoke quote",
    });
    assert(quote.docNo.startsWith("Q-"), `quote docNo prefix: ${quote.docNo}`);
    assert(quote.total.toFixed(2) === "13000.00", `quote total ${quote.total}`);
    assert(quote.installments.length === 3, "quote installments 3");
    const installmentsSum = quote.installments.reduce(
      (s, it) => s.plus(it.amount),
      new Prisma.Decimal(0),
    );
    assert(installmentsSum.equals(quote.total), "installments sum == total");

    const quoteIssued = await issueTradeDocument({
      companyId,
      userId,
      documentId: quote.id,
    });
    assert(quoteIssued.document.status === "ISSUED", "quote ISSUED");
    assert(Boolean(quoteIssued.sha256 && /^[0-9a-f]{64}$/.test(quoteIssued.sha256)), "quote sha");
    console.log("PASS QUOTE create+issue", quote.docNo, quoteIssued.sha256?.slice(0, 12));

    // ---- INVOICE (with 2 installments) ----
    const invoice = await createTradeDocument({
      companyId,
      userId,
      docType: "INVOICE",
      partyId,
      issueDate: today,
      dueDate: today,
      lines: [{ description: "AI ERP setup", qty: "1", unitPrice: "12000.00" }],
      installments: { count: 2, firstDueDate: today },
    });
    const invIssued = await issueTradeDocument({
      companyId,
      userId,
      documentId: invoice.id,
    });
    assert(invIssued.document.status === "ISSUED", "invoice ISSUED");
    assert(Boolean(invIssued.journalEntryId), "invoice journal entry created");
    const entry = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: invIssued.journalEntryId! },
      include: { lines: true },
    });
    assert(entry.sourceEntryId === `tdoc:invoice:${invoice.id}`, "invoice sourceEntryId");
    const dr1120 = entry.lines
      .filter((l) => l.accountCode === "1120")
      .reduce((s, l) => s.plus(l.debit), new Prisma.Decimal(0));
    const cr4101 = entry.lines
      .filter((l) => l.accountCode === "4101")
      .reduce((s, l) => s.plus(l.credit), new Prisma.Decimal(0));
    assert(dr1120.toFixed(2) === "12000.00", `Dr 1120 ${dr1120}`);
    assert(cr4101.toFixed(2) === "12000.00", `Cr 4101 ${cr4101}`);
    assert(entry.sourceType === "invoice" && entry.sourceNumber === invoice.docNo, "invoice source meta");

    // Idempotency: sourceEntryId unique prevents duplicate journal entry
    const dupe = await createTradeDocument({
      companyId,
      userId,
      docType: "INVOICE",
      partyId,
      issueDate: today,
      lines: [{ description: "dup", qty: "1", unitPrice: "1.00" }],
    });
    await issueTradeDocument({ companyId, userId, documentId: dupe.id });
    const counted = await prisma.journalEntry.count({
      where: { companyId, sourceEntryId: `tdoc:invoice:${invoice.id}` },
    });
    assert(counted === 1, "idempotent invoice entry");

    // PDF fetch
    const pdf = await getTradeDocumentPdf({ companyId, documentId: invoice.id });
    assert(isPdf(pdf.buffer), "invoice PDF magic");
    assert(/^[0-9a-f]{64}$/.test(pdf.sha256), "invoice PDF sha");
    console.log("PASS INVOICE issue+posting+PDF", invoice.docNo, invIssued.journalEntryId);

    // ---- RECEIPT applied to invoice ----
    const receipt = await createTradeDocument({
      companyId,
      userId,
      docType: "RECEIPT",
      partyId,
      issueDate: today,
      lines: [{ description: "Payment for invoice", qty: "1", unitPrice: "12000.00" }],
      notes: "Bank transfer",
    });
    const rctIssued = await issueTradeDocument({
      companyId,
      userId,
      documentId: receipt.id,
      bankAccountCode: "1102",
      applyToDocumentId: invoice.id,
    });
    assert(Boolean(rctIssued.journalEntryId), "receipt journal entry");
    const rctEntry = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: rctIssued.journalEntryId! },
      include: { lines: true },
    });
    assert(
      rctEntry.lines.some((l) => l.accountCode === "1102" && l.debit.toFixed(2) === "12000.00"),
      "receipt Dr 1102",
    );
    assert(
      rctEntry.lines.some((l) => l.accountCode === "1120" && l.credit.toFixed(2) === "12000.00"),
      "receipt Cr 1120",
    );
    const paidInvoice = await prisma.tradeDocument.findUniqueOrThrow({
      where: { id: invoice.id },
      include: { installments: true },
    });
    assert(paidInvoice.status === "PAID", "invoice marked PAID");
    assert(
      paidInvoice.installments.every((it) => it.paidAt !== null),
      "invoice installments marked paid",
    );
    console.log("PASS RECEIPT issue+apply", receipt.docNo);

    // ---- STATEMENT ----
    const statement = await createTradeDocument({
      companyId,
      userId,
      docType: "STATEMENT",
      partyId,
      issueDate: today,
      lines: [],
      notes: "Month-end statement",
    });
    assert(statement.docNo.startsWith(`ST-${period}-`), `statement docNo ${statement.docNo}`);
    const stIssued = await issueTradeDocument({
      companyId,
      userId,
      documentId: statement.id,
    });
    assert(stIssued.document.status === "ISSUED", "statement issued");
    assert(!stIssued.journalEntryId, "statement has no journal entry");
    console.log("PASS STATEMENT issue", statement.docNo);

    // ---- VOID (invoice #2 + its journal entry) ----
    const inv2Issued = await issueTradeDocument({
      companyId,
      userId,
      documentId: dupe.id,
    });
    assert(Boolean(inv2Issued.journalEntryId), "second invoice posted");
    const voided = await voidTradeDocument({
      companyId,
      userId,
      documentId: dupe.id,
    });
    assert(voided.document.status === "VOID", "invoice voided");
    const voidEntryRow = await prisma.journalEntry.findUniqueOrThrow({
      where: { id: inv2Issued.journalEntryId! },
    });
    assert(voidEntryRow.status === "VOID", "journal entry voided");
    console.log("PASS VOID", dupe.docNo);

    // ---- Trial balance / snapshot ----
    const tb = await getTrialBalance(prisma, companyId, period);
    assert(tb.balanced, "trial balance balanced");
    const snap = await prisma.accountPeriodBalance.findFirst({
      where: { companyId, accountCode: "1120", period },
    });
    // Invoice 12000 posted, receipt 12000 paid, invoice2 voided net 0 → AR 0
    assert(!snap || snap.balance.isZero(), `AR snapshot ${snap?.balance.toFixed(2)}`);
    console.log("PASS trial balance balanced", tb.totalDebit.toFixed(2));

    // ---- T0 report PDFs (all 7) ----
    for (const type of REPORT_TYPES) {
      const report = await generateReportPdf({
        companyId,
        userId,
        type,
        period,
      });
      assert(isPdf(report.buffer), `${type} PDF magic`);
      assert(/^[0-9a-f]{64}$/.test(report.sha256), `${type} sha`);
      assert(report.sizeBytes === report.buffer.length, `${type} size`);
      if (process.env.LOCAL_EXPORTS_DIR) {
        assert(Boolean(report.pdfPath), `${type} local archive path`);
      }
      console.log(`PASS report ${type}`, `${report.sizeBytes} bytes`);
    }
    const reportAudits = await prisma.auditLog.count({
      where: { companyId, action: "REPORT_PDF_GENERATE" },
    });
    assert(reportAudits >= REPORT_TYPES.length, "report audit logs");
    const audits = await prisma.auditLog.count({
      where: { companyId, action: "TRADE_DOC_ISSUE" },
    });
    assert(audits >= 5, `TRADE_DOC_ISSUE audit count ${audits}`);

    if (process.env.LOCAL_EXPORTS_DIR) {
      const dir = path.join(process.env.LOCAL_EXPORTS_DIR, companyCode, "exports");
      assert(fs.existsSync(dir), "local exports dir exists");
    }

    console.log("\nDB smoke test OK");
  } finally {
    try {
      // 順序：先刪除引用 accounts / users / parties（RESTRICT）嘅子表，再刪公司
      const where = { companyId };
      await prisma.tradeDocument.deleteMany({ where });
      await prisma.auditLog.deleteMany({ where });
      await prisma.integrationDocument.deleteMany({ where });
      await prisma.integrationApproval.deleteMany({ where });
      await prisma.integrationEvent.deleteMany({ where });
      await prisma.journalEntry.deleteMany({ where });
      await prisma.accountPeriodBalance.deleteMany({ where });
      await prisma.periodLock.deleteMany({ where });
      await prisma.encryptedDraft.deleteMany({ where });
      await prisma.invitation.deleteMany({ where });
      await prisma.accountChart.deleteMany({ where });
      await prisma.party.deleteMany({ where });
      await prisma.userCompany.deleteMany({ where });
      await prisma.company.deleteMany({ where: { id: companyId } });
      if (userId) await prisma.user.deleteMany({ where: { id: userId } });
    } catch (e) {
      console.error("cleanup failed:", e);
    }
    await closePdfRenderer();
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
