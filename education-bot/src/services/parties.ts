import type { Db } from '../db/connection.ts';
import { newId } from '../lib/ids.ts';
import { auditCompany } from './audit.ts';

export type PartyType = 'customer' | 'supplier' | 'both';

export type PartyRow = {
  id: string;
  type: PartyType;
  code: string | null;
  party_no: string | null;
  name: string;
  br_number: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  payment_terms_days: number;
  status: string;
};

export function findPartyByName(
  db: Db,
  name: string,
): PartyRow | undefined {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new Error('Party name is required.');
  }
  return db
    .prepare('SELECT * FROM parties WHERE name = ? COLLATE NOCASE LIMIT 1')
    .get(trimmed) as PartyRow | undefined;
}

function nextPartyNo(db: Db): string {
  const row = db
    .prepare(
      `SELECT MAX(CAST(party_no AS INTEGER)) AS max_no
       FROM parties
       WHERE party_no GLOB '[0-9][0-9][0-9]'`,
    )
    .get() as { max_no: number | null } | undefined;
  const next = (row?.max_no ?? 0) + 1;
  if (next > 999) {
    throw new Error('Maximum 999 parties per company.');
  }
  return String(next).padStart(3, '0');
}

export function createParty(
  db: Db,
  input: {
    name: string;
    type: PartyType;
    code?: string;
    partyNo?: string;
    brNumber?: string;
    address?: string;
    phone?: string;
    email?: string;
    paymentTermsDays?: number;
  },
): PartyRow {
  const name = input.name.trim();
  if (!name) {
    throw new Error('Party name is required.');
  }
  const id = newId('pty');
  const partyNo = input.partyNo ?? nextPartyNo(db);
  db.prepare(
    `INSERT INTO parties
       (id, type, code, party_no, name, br_number, address, phone, email,
        payment_terms_days, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
  ).run(
    id,
    input.type,
    input.code ?? null,
    partyNo,
    name,
    input.brNumber ?? null,
    input.address ?? null,
    input.phone ?? null,
    input.email ?? null,
    input.paymentTermsDays ?? 0,
  );

  auditCompany(db, {
    action: 'party.create',
    entityType: 'party',
    entityId: id,
    after: { name, type: input.type, party_no: partyNo },
  });

  return db
    .prepare('SELECT * FROM parties WHERE id = ?')
    .get(id) as PartyRow;
}

/**
 * Return an existing party by name, or create one. If an existing party has
 * the opposite role (customer vs supplier), its type is widened to "both".
 */
export function resolveParty(
  db: Db,
  name: string,
  type: 'customer' | 'supplier',
): PartyRow {
  const existing = findPartyByName(db, name);
  if (existing) {
    if (existing.type !== type && existing.type !== 'both') {
      db.prepare('UPDATE parties SET type = ? WHERE id = ?').run(
        'both',
        existing.id,
      );
      auditCompany(db, {
        action: 'party.widen-type',
        entityType: 'party',
        entityId: existing.id,
        before: { type: existing.type },
        after: { type: 'both' },
      });
      return { ...existing, type: 'both' };
    }
    return existing;
  }
  return createParty(db, { name, type });
}

export function listParties(db: Db): PartyRow[] {
  return db
    .prepare('SELECT * FROM parties ORDER BY name')
    .all() as PartyRow[];
}
