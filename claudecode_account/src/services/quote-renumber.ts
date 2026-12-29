import type { Db } from '../db/connection.ts';
import { withTransaction } from '../db/connection.ts';
import { nowISO } from '../lib/dates.ts';
import { auditCompany } from './audit.ts';
import { getCompanyNo } from './company-profile.ts';

export type QuoteRenumberRow = {
  id: string;
  oldNumber: string;
  newNumber: string;
  oldVersion: number;
  newVersion: number;
  collision: boolean;
};

type LegacyQuote = {
  id: string;
  case_id: string;
  number: string;
  version: number;
  issue_date: string;
  created_at: string;
  case_date: string;
  case_seq: number;
  pdf_path: string | null;
  html_path: string | null;
};

function candidateNumber(
  quote: LegacyQuote,
  companyNo: string,
  version: number,
): string {
  return `${quote.case_date.replace(/-/g, '')}${companyNo}${String(
    quote.case_seq,
  ).padStart(2, '0')}${String(version).padStart(2, '0')}`;
}

function planQuoteRenumber(
  db: Db,
  companyNo: string,
): QuoteRenumberRow[] {
  const legacy = db
    .prepare(
      `SELECT q.id, q.case_id, q.number, q.version, q.issue_date,
              q.created_at, qc.case_date, qc.case_seq, q.pdf_path,
              q.html_path
       FROM quotations q
       JOIN quote_cases qc ON qc.id = q.case_id
       WHERE length(q.number) = 12
       ORDER BY q.issue_date DESC, q.created_at DESC, q.number DESC`,
    )
    .all() as LegacyQuote[];

  const usedNumbers = new Set(
    (
      db
        .prepare(
          `SELECT number FROM quotations WHERE length(number) <> 12`,
        )
        .all() as Array<{ number: string }>
    ).map((row) => row.number),
  );
  const usedVersions = new Map<string, Set<number>>();
  for (const row of db
    .prepare('SELECT case_id, version FROM quotations')
    .all() as Array<{ case_id: string; version: number }>) {
    if (!usedVersions.has(row.case_id)) {
      usedVersions.set(row.case_id, new Set());
    }
    usedVersions.get(row.case_id)!.add(row.version);
  }

  const result: QuoteRenumberRow[] = [];
  for (const quote of legacy) {
    let version = quote.version;
    let number = candidateNumber(quote, companyNo, version);
    let collision = usedNumbers.has(number);
    if (collision) {
      const versions = usedVersions.get(quote.case_id)!;
      const free = [];
      for (let candidate = 1; candidate <= 99; candidate += 1) {
        if (!versions.has(candidate)) free.push(candidate);
      }
      if (!free.length) {
        throw new Error(
          `No free quote version for ${quote.number} (case ${quote.case_id}).`,
        );
      }
      version = free[0]!;
      number = candidateNumber(quote, companyNo, version);
    }
    usedNumbers.add(number);
    if (!usedVersions.has(quote.case_id)) {
      usedVersions.set(quote.case_id, new Set());
    }
    usedVersions.get(quote.case_id)!.add(version);
    result.push({
      id: quote.id,
      oldNumber: quote.number,
      newNumber: number,
      oldVersion: quote.version,
      newVersion: version,
      collision,
    });
  }
  return result;
}

export function previewQuoteRenumber(
  db: Db,
  companyNo = getCompanyNo(db),
): QuoteRenumberRow[] {
  return planQuoteRenumber(db, companyNo);
}

export function renumberLegacyQuotes(
  db: Db,
  input: { companyNo?: string; actorUserId?: string | null } = {},
): QuoteRenumberRow[] {
  const companyNo = input.companyNo ?? getCompanyNo(db);
  return withTransaction(db, () => {
    const plan = planQuoteRenumber(db, companyNo);
    const updateQuote = db.prepare(
      `UPDATE quotations
       SET number = ?, version = ?, pdf_path = NULL,
           html_path = NULL, data_hash = NULL
       WHERE id = ?`,
    );
    const updateAccepted = db.prepare(
      `UPDATE quote_cases
       SET accepted_number = ?
       WHERE accepted_number = ?`,
    );
    const ingestRows = db
      .prepare('SELECT id, extracted_json FROM receipt_ingests')
      .all() as Array<{ id: string; extracted_json: string }>;
    const updateIngest = db.prepare(
      'UPDATE receipt_ingests SET extracted_json = ? WHERE id = ?',
    );

    for (const row of plan) {
      updateQuote.run(row.newNumber, row.newVersion, row.id);
      updateAccepted.run(row.newNumber, row.oldNumber);
      for (const ingest of ingestRows) {
        try {
          const extraction = JSON.parse(ingest.extracted_json);
          if (extraction.quote_number === row.oldNumber) {
            extraction.quote_number = row.newNumber;
            updateIngest.run(
              JSON.stringify(extraction),
              ingest.id,
            );
          }
        } catch {
          // Ignore malformed historical OCR JSON.
        }
      }
      auditCompany(db, {
        actorUserId: input.actorUserId,
        action: 'quote.renumber',
        entityType: 'quotation',
        entityId: row.id,
        before: { number: row.oldNumber, version: row.oldVersion },
        after: {
          number: row.newNumber,
          version: row.newVersion,
          company_no: companyNo,
        },
      });
    }
    return plan.map((row) => ({ ...row }));
  });
}
