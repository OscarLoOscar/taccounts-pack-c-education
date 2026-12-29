/**
 * 總帳／報表共用查詢（由 trpc ledger router 抽出來，供 tRPC 及 T0 報告 PDF 共用）
 * 效能鐵律：試算表／資產負債表／損益表基於 account_period_balances 快照，
 * 絕不對 journal_lines 全表 SUM()。現金流量表及逐筆明細屬「本期索引範圍」查詢。
 */
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { allAccountBalancesAt } from "@/server/snapshots";
import { prevPeriod, nextPeriod } from "@/server/accounting";
import { CASH_ACCOUNT_CODES, summarizeCashFlow } from "@/server/cashflow";
import { recomputeChain } from "@/server/hashchain";

export type QueryDb = PrismaClient;

function toTrialRow(a: {
  code: string;
  name: string;
  type: string;
  normal: string;
  balance: Prisma.Decimal;
}) {
  const debit = a.balance.greaterThan(0) ? a.balance : new Prisma.Decimal(0);
  const credit = a.balance.lessThan(0) ? a.balance.negated() : new Prisma.Decimal(0);
  return { ...a, debit, credit };
}

export async function getTrialBalance(db: QueryDb, companyId: string, period: string) {
  const [accounts, balances] = await Promise.all([
    db.accountChart.findMany({
      where: { companyId, isActive: true },
      select: { code: true, name: true, type: true, normal: true },
      orderBy: { code: "asc" },
    }),
    allAccountBalancesAt(db, companyId, period),
  ]);

  const rows = accounts.map((a) =>
    toTrialRow({ ...a, balance: balances.get(a.code) ?? new Prisma.Decimal(0) }),
  );
  const totalDebit = rows.reduce((s, r) => s.plus(r.debit), new Prisma.Decimal(0));
  const totalCredit = rows.reduce((s, r) => s.plus(r.credit), new Prisma.Decimal(0));
  return { period, rows, totalDebit, totalCredit, balanced: totalDebit.equals(totalCredit) };
}

export async function getEntriesByPeriod(
  db: QueryDb,
  companyId: string,
  startPeriod: string,
  endPeriod: string,
) {
  return db.journalEntry.findMany({
    where: {
      companyId,
      entryDate: {
        gte: new Date(`${startPeriod}-01T00:00:00.000Z`),
        lt: new Date(`${nextPeriod(endPeriod)}-01T00:00:00.000Z`),
      },
    },
    orderBy: { entryNo: "asc" },
    select: {
      id: true,
      entryNo: true,
      entryDate: true,
      description: true,
      status: true,
      lines: {
        select: {
          accountCode: true,
          account: { select: { name: true } },
          debit: true,
          credit: true,
        },
        orderBy: { accountCode: "asc" },
      },
    },
  });
}

export async function getBalanceSheet(db: QueryDb, companyId: string, period: string) {
  const [accounts, balances] = await Promise.all([
    db.accountChart.findMany({
      where: { companyId, isActive: true },
      select: { code: true, name: true, type: true },
      orderBy: { code: "asc" },
    }),
    allAccountBalancesAt(db, companyId, period),
  ]);
  const bal = (code: string) => balances.get(code) ?? new Prisma.Decimal(0);

  const group = (types: string[]) =>
    accounts
      .filter((a) => types.includes(a.type))
      .map((a) => ({ code: a.code, name: a.name, balance: bal(a.code) }));

  const assets = group(["ASSET"]);
  const liabilities = group(["LIABILITY"]);
  const equity = group(["EQUITY"]);
  const revenue = group(["REVENUE"]);
  const cogs = group(["COGS"]);
  const expenses = group(["EXPENSE"]);

  const sum = (rows: { balance: Prisma.Decimal }[]) =>
    rows.reduce((s, r) => s.plus(r.balance), new Prisma.Decimal(0));

  const totalAssets = sum(assets);
  const totalLiabilities = sum(liabilities);
  const totalEquity = sum(equity);
  const netIncome = sum(revenue)
    .plus(sum(cogs))
    .plus(sum(expenses));

  const lhs = totalAssets.plus(sum(cogs)).plus(sum(expenses));
  const rhs = totalLiabilities.plus(totalEquity).plus(sum(revenue));
  const identityHolds = lhs.plus(rhs).isZero();

  return {
    period,
    assets,
    liabilities,
    equity,
    netIncome,
    totalAssets,
    totalLiabilities,
    totalEquity,
    identityHolds,
  };
}

export async function getIncomeStatement(
  db: QueryDb,
  companyId: string,
  startPeriod: string,
  endPeriod: string,
) {
  const prev = prevPeriod(startPeriod);
  const [accounts, cur, pre] = await Promise.all([
    db.accountChart.findMany({
      where: { companyId, isActive: true, type: { in: ["REVENUE", "COGS", "EXPENSE"] } },
      select: { code: true, name: true, type: true },
      orderBy: { code: "asc" },
    }),
    allAccountBalancesAt(db, companyId, endPeriod),
    allAccountBalancesAt(db, companyId, prev),
  ]);

  const rows = accounts.map((a) => {
    const curBal = cur.get(a.code) ?? new Prisma.Decimal(0);
    const preBal = pre.get(a.code) ?? new Prisma.Decimal(0);
    const movement = curBal.minus(preBal);
    const amount = a.type === "REVENUE" ? movement.negated() : movement;
    return { code: a.code, name: a.name, type: a.type, amount };
  });
  const sumBy = (t: string) =>
    rows.filter((r) => r.type === t).reduce((s, r) => s.plus(r.amount), new Prisma.Decimal(0));

  const revenue = sumBy("REVENUE");
  const cogs = sumBy("COGS");
  const expenses = sumBy("EXPENSE");
  return {
    startPeriod,
    endPeriod,
    rows,
    revenue,
    cogs,
    grossProfit: revenue.minus(cogs),
    expenses,
    netIncome: revenue.minus(cogs).minus(expenses),
  };
}

export async function getCashFlow(
  db: QueryDb,
  companyId: string,
  startPeriod: string,
  endPeriod: string,
) {
  const prev = prevPeriod(startPeriod);
  const [entries, curBalances, preBalances] = await Promise.all([
    db.journalEntry.findMany({
      where: {
        companyId,
        status: "POSTED",
        entryDate: {
          gte: new Date(`${startPeriod}-01T00:00:00.000Z`),
          lt: new Date(`${nextPeriod(endPeriod)}-01T00:00:00.000Z`),
        },
        lines: { some: { accountCode: { in: [...CASH_ACCOUNT_CODES] } } },
      },
      select: {
        lines: {
          select: { accountCode: true, debit: true, credit: true },
        },
      },
    }),
    allAccountBalancesAt(db, companyId, endPeriod),
    allAccountBalancesAt(db, companyId, prev),
  ]);

  const cashTotal = (balances: Map<string, Prisma.Decimal>) =>
    CASH_ACCOUNT_CODES.reduce(
      (sum, code) => sum.plus(balances.get(code) ?? new Prisma.Decimal(0)),
      new Prisma.Decimal(0),
    );

  const openingCash = cashTotal(preBalances);
  const closingCash = cashTotal(curBalances);
  const netChange = closingCash.minus(openingCash);
  const flows = summarizeCashFlow(entries);

  return {
    startPeriod,
    endPeriod,
    openingCash,
    closingCash,
    netChange,
    operating: flows.operating,
    investing: flows.investing,
    financing: flows.financing,
    totalFlows: flows.totalFlows,
    reconciled: flows.totalFlows.equals(netChange),
  };
}

export async function getTAccount(
  db: QueryDb,
  companyId: string,
  accountCode: string,
  startPeriod: string,
  endPeriod: string,
) {
  const account = await db.accountChart.findFirst({
    where: { companyId, code: accountCode, isActive: true },
    select: { code: true, name: true, type: true, normal: true },
  });
  if (!account) return null;

  const entries = await db.journalEntry.findMany({
    where: {
      companyId,
      status: "POSTED",
      entryDate: {
        gte: new Date(`${startPeriod}-01T00:00:00.000Z`),
        lt: new Date(`${nextPeriod(endPeriod)}-01T00:00:00.000Z`),
      },
      lines: { some: { accountCode } },
    },
    orderBy: [{ entryDate: "asc" }, { entryNo: "asc" }],
    select: {
      entryNo: true,
      entryDate: true,
      description: true,
      lines: {
        select: { accountCode: true, account: { select: { name: true } }, debit: true, credit: true },
      },
    },
  });

  const rows = entries.map((e) => {
    const mine = e.lines.filter((l) => l.accountCode === accountCode);
    const debit = mine.reduce((s, l) => s.plus(l.debit), new Prisma.Decimal(0));
    const credit = mine.reduce((s, l) => s.plus(l.credit), new Prisma.Decimal(0));
    // 對方科目：彙總所有非本科目明細（一對多分錄不可只顯示第一筆）
    const others = new Map<string, string>();
    for (const l of e.lines) {
      if (l.accountCode !== accountCode) {
        others.set(l.accountCode, l.account?.name ?? l.accountCode);
      }
    }
    return {
      entryNo: e.entryNo,
      entryDate: e.entryDate,
      description: e.description,
      debit,
      credit,
      counterpartCode: [...others.keys()].join("、"),
      counterpartName: [...others.values()].join("、"),
    };
  });

  const totalDebit = rows.reduce((s, r) => s.plus(r.debit), new Prisma.Decimal(0));
  const totalCredit = rows.reduce((s, r) => s.plus(r.credit), new Prisma.Decimal(0));

  return { account, rows, totalDebit, totalCredit };
}

export async function verifyCompanyChain(db: QueryDb, companyId: string) {
  const company = await db.company.findUniqueOrThrow({
    where: { id: companyId },
    select: { genesisHash: true },
  });
  const entries = await db.journalEntry.findMany({
    where: { companyId },
    orderBy: { entryNo: "asc" },
    include: {
      lines: {
        select: { accountCode: true, debit: true, credit: true, description: true },
        orderBy: { accountCode: "asc" },
      },
    },
  });
  const broken = recomputeChain(
    company.genesisHash,
    entries.map((e) => ({
      entryNo: e.entryNo,
      entryDate: e.entryDate,
      description: e.description,
      hash: e.hash,
      prevHash: e.prevHash,
      status: e.status,
      lines: e.lines.map((l) => ({
        accountCode: l.accountCode,
        debit: l.debit.toFixed(2),
        credit: l.credit.toFixed(2),
        description: l.description,
      })),
    })),
  );
  return {
    ok: broken.length === 0,
    checked: entries.length,
    genesisHash: company.genesisHash,
    broken: broken.map((b) => ({ entryNo: b.entryNo, expected: b.expected, stored: b.stored })),
  };
}
