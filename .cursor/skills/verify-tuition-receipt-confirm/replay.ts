/**
 * Replay TLC counterexamples against real confirmTuitionReceipt.
 * Run from education-cloud:
 *   npx tsx ../.cursor/skills/verify-tuition-receipt-confirm/replay.ts
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "../../../education-cloud/src/generated/prisma/client";
import { prisma } from "../../../education-cloud/src/server/db";
import { STANDARD_CHART } from "../../../education-cloud/src/server/chartOfAccounts";
import { genesisHash } from "../../../education-cloud/src/server/accounting";
import {
  confirmTuitionReceipt,
  createCourse,
  createStudent,
  createTuitionReceipt,
  enrollStudent,
  generateTuitionInvoice,
} from "../../../education-cloud/src/server/services/education";
import {
  createTradeDocument,
  issueTradeDocument,
} from "../../../education-cloud/src/server/services/trade-documents";
import { closePdfRenderer } from "../../../education-cloud/src/server/pdf/render";

type Fixture = {
  companyId: string;
  userId: string;
  invoiceId: string;
  invoiceDocNo: string;
  invoiceTotal: string;
  partyId: string;
};

async function setupInvoice(fee: string, period: string): Promise<Fixture> {
  const suffix = randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
  const companyId = `vrf_${suffix.toLowerCase()}`;
  const company = await prisma.company.create({
    data: {
      id: companyId,
      name: `Verify ${suffix}`,
      code: `VF${suffix.slice(0, 4)}`,
      genesisHash: genesisHash(companyId),
      subscriptionStatus: "ACTIVE",
    },
  });
  const user = await prisma.user.create({
    data: { email: `verify+${suffix.toLowerCase()}@example.test`, name: "Verify Owner" },
  });
  await prisma.userCompany.create({
    data: { userId: user.id, companyId: company.id, role: "OWNER" },
  });
  await prisma.accountChart.createMany({
    data: STANDARD_CHART.map((a) => ({ companyId: company.id, ...a })),
  });
  const student = await createStudent({
    companyId,
    userId: user.id,
    name: "陳小明",
    guardian: { name: "陳太", phone: "91234567", relationship: "母親" },
  });
  const course = await createCourse({
    companyId,
    userId: user.id,
    name: "小學數學",
    fee,
    planType: "MONTHLY",
  });
  const enrolled = await enrollStudent({
    companyId,
    userId: user.id,
    studentId: student.id,
    courseId: course.id,
    startDate: "2027-01-01",
    billingDay: 1,
  });
  const invoice = await generateTuitionInvoice({
    companyId,
    userId: user.id,
    enrollmentId: enrolled.id,
    period,
    issueDate: "2027-01-01",
  });
  const docNo = invoice.tuitionInvoice.docNo;
  if (!docNo) throw new Error("invoice docNo missing");
  const row = await prisma.tuitionInvoice.findFirstOrThrow({
    where: { id: invoice.tuitionInvoice.id },
    include: { tradeDocument: true, enrollment: true },
  });
  return {
    companyId,
    userId: user.id,
    invoiceId: row.id,
    invoiceDocNo: docNo,
    invoiceTotal: row.total.toFixed(2),
    partyId: row.enrollment.partyId,
  };
}

async function pendingReceipt(fx: Fixture, amount: string) {
  const created = await createTuitionReceipt({
    companyId: fx.companyId,
    userId: fx.userId,
    invoiceDocNo: fx.invoiceDocNo,
    amount,
    paymentDate: "2027-01-05",
    payerName: "陳太",
  });
  if (created.duplicate) throw new Error("unexpected duplicate receipt");
  if (created.receipt.status !== "PENDING") {
    throw new Error(`expected PENDING receipt, got ${created.receipt.status}`);
  }
  return created.receipt.id;
}

async function postedReceiptJournals(companyId: string) {
  return prisma.journalEntry.findMany({
    where: {
      companyId,
      sourceType: "receipt",
      status: "POSTED",
    },
    include: { lines: true },
    orderBy: { entryNo: "asc" },
  });
}

function bankDebit(entries: Awaited<ReturnType<typeof postedReceiptJournals>>) {
  return entries.reduce((sum, entry) => {
    const line = entry.lines.find((l) => l.accountCode === "1102");
    return sum.plus(line?.debit ?? 0);
  }, new Prisma.Decimal(0));
}

async function cleanup(_companyId: string, _userId: string) {
  // Journal lines restrict account deletes; leave the throwaway company in the local DB.
}

async function replaySameReceiptRace() {
  const fx = await setupInvoice("1000", "2027-01");
  try {
    const receiptId = await pendingReceipt(fx, "1000.00");
    const results = await Promise.allSettled([
      confirmTuitionReceipt({ companyId: fx.companyId, userId: fx.userId, receiptId }),
      confirmTuitionReceipt({ companyId: fx.companyId, userId: fx.userId, receiptId }),
    ]);
    const journals = await postedReceiptJournals(fx.companyId);
    const receipt = await prisma.tuitionReceipt.findUniqueOrThrow({ where: { id: receiptId } });
    const docs = await prisma.tradeDocument.count({
      where: { companyId: fx.companyId, docType: "RECEIPT", sourceId: `tuition-receipt:${receiptId}` },
    });
    return {
      name: "same-receipt concurrent confirm",
      settled: results.map((r) =>
        r.status === "fulfilled" ? "fulfilled" : `rejected:${(r.reason as Error).message}`,
      ),
      receiptStatus: receipt.status,
      receiptDocs: docs,
      postedReceiptJournals: journals.length,
      bankDebit: bankDebit(journals).toFixed(2),
      invoiceTotal: fx.invoiceTotal,
      bug:
        journals.length !== 1 ||
        docs !== 1 ||
        receipt.status !== "CONFIRMED" ||
        results.some((r) => r.status !== "fulfilled"),
    };
  } finally {
    await cleanup(fx.companyId, fx.userId);
  }
}

async function replayTwoReceiptRace() {
  const fx = await setupInvoice("1000", "2027-02");
  try {
    const a = await pendingReceipt(fx, "600.00");
    const b = await pendingReceipt(fx, "600.00");
    const results = await Promise.allSettled([
      confirmTuitionReceipt({ companyId: fx.companyId, userId: fx.userId, receiptId: a }),
      confirmTuitionReceipt({ companyId: fx.companyId, userId: fx.userId, receiptId: b }),
    ]);
    const journals = await postedReceiptJournals(fx.companyId);
    const invoice = await prisma.tuitionInvoice.findUniqueOrThrow({ where: { id: fx.invoiceId } });
    const confirmed = await prisma.tuitionReceipt.findMany({
      where: { tuitionInvoiceId: fx.invoiceId, status: "CONFIRMED" },
    });
    const confirmedSum = confirmed.reduce(
      (s, r) => s.plus(r.amount),
      new Prisma.Decimal(0),
    );
    return {
      name: "two partial receipts concurrent confirm",
      settled: results.map((r) =>
        r.status === "fulfilled" ? "fulfilled" : `rejected:${(r.reason as Error).message}`,
      ),
      invoiceStatus: invoice.status,
      confirmedReceipts: confirmed.length,
      confirmedSum: confirmedSum.toFixed(2),
      postedReceiptJournals: journals.length,
      bankDebit: bankDebit(journals).toFixed(2),
      invoiceTotal: fx.invoiceTotal,
      bug:
        bankDebit(journals).gt(fx.invoiceTotal) ||
        confirmedSum.gt(fx.invoiceTotal) ||
        confirmed.length !== 1 ||
        journals.length !== 1,
    };
  } finally {
    await cleanup(fx.companyId, fx.userId);
  }
}

async function replayCrashAfterPost(amount: string, period: string) {
  const fx = await setupInvoice("1000", period);
  try {
    const receiptId = await pendingReceipt(fx, amount);
    const receipt = await prisma.tuitionReceipt.findUniqueOrThrow({
      where: { id: receiptId },
      include: { tuitionInvoice: { include: { tradeDocument: true } } },
    });
    const invoiceDoc = receipt.tuitionInvoice!.tradeDocument!;
    // Same steps confirmTuitionReceipt takes before it marks CONFIRMED.
    const receiptDoc = await createTradeDocument({
      companyId: fx.companyId,
      userId: fx.userId,
      docType: "RECEIPT",
      partyId: fx.partyId,
      issueDate: "2027-01-05",
      lines: [
        {
          description: `學費收據（沖銷 ${invoiceDoc.docNo}）`,
          qty: 1,
          unitPrice: amount,
          amount,
        },
      ],
      sourceSystem: "education",
      sourceId: `tuition-receipt:${receiptId}`,
    });
    await issueTradeDocument({
      companyId: fx.companyId,
      userId: fx.userId,
      documentId: receiptDoc.id,
      bankAccountCode: "1102",
      applyToDocumentId: invoiceDoc.id,
    });
    const mid = await prisma.tuitionReceipt.findUniqueOrThrow({ where: { id: receiptId } });
    const journalsAfterCrash = await postedReceiptJournals(fx.companyId);
    let retry: string;
    try {
      const res = await confirmTuitionReceipt({
        companyId: fx.companyId,
        userId: fx.userId,
        receiptId,
      });
      retry = res.alreadyConfirmed ? "alreadyConfirmed" : "confirmed-again";
    } catch (error) {
      retry = `rejected:${error instanceof Error ? error.message : String(error)}`;
    }
    const journals = await postedReceiptJournals(fx.companyId);
    const after = await prisma.tuitionReceipt.findUniqueOrThrow({ where: { id: receiptId } });
    const docs = await prisma.tradeDocument.count({
      where: { companyId: fx.companyId, docType: "RECEIPT", sourceId: `tuition-receipt:${receiptId}` },
    });
    return {
      name: `crash after post then retry amount=${amount}`,
      statusAfterCrash: mid.status,
      journalsAfterCrash: journalsAfterCrash.length,
      retry,
      statusAfterRetry: after.status,
      receiptDocs: docs,
      postedReceiptJournals: journals.length,
      bankDebit: bankDebit(journals).toFixed(2),
      invoiceTotal: fx.invoiceTotal,
      bug:
        journalsAfterCrash.length !== 1 ||
        journals.length !== 1 ||
        docs !== 1 ||
        after.status !== "CONFIRMED" ||
        retry !== "confirmed-again",
    };
  } finally {
    await cleanup(fx.companyId, fx.userId);
  }
}

async function replaySequentialGuards() {
  const fx = await setupInvoice("1000", "2027-05");
  try {
    const fullId = await pendingReceipt(fx, "1000.00");
    const first = await confirmTuitionReceipt({
      companyId: fx.companyId,
      userId: fx.userId,
      receiptId: fullId,
    });
    const second = await confirmTuitionReceipt({
      companyId: fx.companyId,
      userId: fx.userId,
      receiptId: fullId,
    });
    const journals = await postedReceiptJournals(fx.companyId);
    return {
      name: "sequential confirm is idempotent",
      firstAlready: first.alreadyConfirmed,
      secondAlready: second.alreadyConfirmed,
      postedReceiptJournals: journals.length,
      bankDebit: bankDebit(journals).toFixed(2),
      bug: journals.length !== 1 || !second.alreadyConfirmed,
    };
  } finally {
    await cleanup(fx.companyId, fx.userId);
  }
}

async function replaySequentialPartials() {
  const fx = await setupInvoice("1000", "2027-06");
  try {
    const a = await pendingReceipt(fx, "600.00");
    const b = await pendingReceipt(fx, "600.00");
    await confirmTuitionReceipt({ companyId: fx.companyId, userId: fx.userId, receiptId: a });
    let second: string;
    try {
      await confirmTuitionReceipt({ companyId: fx.companyId, userId: fx.userId, receiptId: b });
      second = "fulfilled";
    } catch (error) {
      second = `rejected:${error instanceof Error ? error.message : String(error)}`;
    }
    const journals = await postedReceiptJournals(fx.companyId);
    return {
      name: "sequential partials cannot overpay",
      second,
      postedReceiptJournals: journals.length,
      bankDebit: bankDebit(journals).toFixed(2),
      invoiceTotal: fx.invoiceTotal,
      bug: bankDebit(journals).gt(fx.invoiceTotal) || journals.length !== 1,
    };
  } finally {
    await cleanup(fx.companyId, fx.userId);
  }
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const mode = process.env.VERIFY_MODE ?? "all";
  if (mode === "sequential") {
    const sequential = await replaySequentialGuards();
    const partials = await replaySequentialPartials();
    console.log(JSON.stringify({ sequential, partials }, null, 2));
    if (sequential.bug || partials.bug) process.exitCode = 2;
    return;
  }
  const trials = Number(process.env.VERIFY_TRIALS ?? "8");
  const same = [];
  const two = [];
  for (let i = 0; i < trials; i++) {
    same.push(await replaySameReceiptRace());
    two.push(await replayTwoReceiptRace());
  }
  const crashPartial = await replayCrashAfterPost("400.00", "2027-03");
  const crashFull = await replayCrashAfterPost("1000.00", "2027-04");
  const sequential = await replaySequentialGuards();
  const sequentialPartials = await replaySequentialPartials();
  const report = {
    sequential,
    sequentialPartials,
    sameReceiptRace: {
      trials,
      bugs: same.filter((r) => r.bug).length,
      samples: same,
    },
    twoReceiptRace: {
      trials,
      bugs: two.filter((r) => r.bug).length,
      samples: two,
    },
    crashPartial,
    crashFull,
  };
  console.log(JSON.stringify(report, null, 2));
  if (sequential.bug || sequentialPartials.bug) {
    console.error("SEQUENTIAL GUARD FAILED");
    process.exitCode = 2;
    return;
  }
  const found =
    report.sameReceiptRace.bugs > 0 ||
    report.twoReceiptRace.bugs > 0 ||
    crashPartial.bug ||
    crashFull.bug;
  if (found) {
    console.error("CONFIRM INVARIANT FAILED");
    process.exitCode = 2;
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePdfRenderer().catch(() => undefined);
    await prisma.$disconnect();
  });
