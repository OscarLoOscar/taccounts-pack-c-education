import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain-JS router module has no type declarations
import { createReadCommands } from '../src/bridge/router/lib/read-commands.mjs';

function fakeRunAcc(args: string[]): any {
  const [group, action] = args;
  if (group === 'accounts') {
    return {
      accounts: [
        {
          code: '1010',
          name_en: 'Bank',
          name_zh: '銀行',
          type: 'asset',
          normal_balance: 'debit',
        },
      ],
    };
  }
  if (group === 'party') {
    return {
      parties: [
        {
          partyNo: '001',
          type: 'customer',
          name: 'ABC Ltd',
        },
      ],
    };
  }
  if (group === 'quote') {
    if (action === 'show') {
      return {
        quotation: {
          number: '202601010010101',
          version: 1,
          status: 'accepted',
          issue_date: '2026-01-01',
          total_cents: 100000,
        },
        party: { name: 'ABC Ltd' },
        items: [
          {
            description: 'Service',
            qty: 1,
            unit_price_cents: 100000,
            amount_cents: 100000,
          },
        ],
      };
    }
    return [
      {
        number: '202601010010101',
        version: 1,
        status: 'accepted',
        party_name: 'ABC Ltd',
        total_cents: 100000,
      },
    ];
  }
  if (group === 'invoice') {
    if (action === 'show') {
      return {
        invoice: {
          number: 'INV-20260101-001-01',
          status: 'issued',
          issue_date: '2026-01-01',
          due_date: '2026-01-31',
          total_cents: 100000,
          paid_cents: 0,
          credited_cents: 0,
        },
        party: { name: 'ABC Ltd' },
        items: [],
      };
    }
    if (action === 'plan') {
      return {
        quote: { number: '202601010010101' },
        action: 'issue',
        pendingPayments: [],
      };
    }
    return {
      invoices: [
        {
          number: 'INV-20260101-001-01',
          status: 'issued',
          party_name: 'ABC Ltd',
          issue_date: '2026-01-01',
          total_cents: 100000,
          balance_cents: 100000,
        },
      ],
    };
  }
  if (group === 'bill') {
    if (action === 'show') {
      return {
        bill: {
          number: 'BILL-20260101-01',
          status: 'open',
          bill_date: '2026-01-01',
          due_date: '2026-01-31',
          total_cents: 50000,
          paid_cents: 0,
        },
        party: { name: 'Supplier A' },
        items: [],
      };
    }
    return {
      bills: [
        {
          number: 'BILL-20260101-01',
          status: 'open',
          party_name: 'Supplier A',
          bill_date: '2026-01-01',
          total_cents: 50000,
          balance_cents: 50000,
        },
      ],
    };
  }
  if (group === 'payment') {
    if (action === 'show') {
      return {
        payment: {
          id: 'pay_1',
          number: 'RCT-20260101-001-01',
          status: 'confirmed',
          direction: 'in',
          payment_date: '2026-01-01',
          amount_cents: 50000,
        },
        party: { name: 'ABC Ltd' },
        allocations: [],
      };
    }
    return {
      payments: [
        {
          id: 'pay_1',
          number: 'RCT-20260101-001-01',
          status: 'confirmed',
          direction: 'in',
          party_name: 'ABC Ltd',
          payment_date: '2026-01-01',
          amount_cents: 50000,
        },
      ],
    };
  }
  if (group === 'journal') {
    if (action === 'show') {
      return {
        entry: {
          entry_no: 'JE-20260101-0001',
          status: 'posted',
          entry_date: '2026-01-01',
          memo: 'Test',
        },
        lines: [
          {
            account_code: '1010',
            account_name: 'Bank',
            debit_cents: 1000,
            credit_cents: 0,
          },
        ],
      };
    }
    return {
      entries: [
        {
          entry_date: '2026-01-01',
          entry_no: 'JE-20260101-0001',
          status: 'posted',
          source_type: 'manual',
          memo: 'Test',
        },
      ],
    };
  }
  if (group === 'credit-note') {
    if (action === 'show') {
      return {
        creditNote: {
          number: 'CN-20260101-01',
          status: 'issued',
          issue_date: '2026-01-01',
          total_cents: 10000,
          applied_cents: 0,
        },
        invoiceNumber: 'INV-20260101-001-01',
        party: { name: 'ABC Ltd' },
        applications: [],
      };
    }
    return {
      creditNotes: [
        {
          number: 'CN-20260101-01',
          status: 'issued',
          invoice_number: 'INV-20260101-001-01',
          party_name: 'ABC Ltd',
          total_cents: 10000,
          applied_cents: 0,
        },
      ],
    };
  }
  if (group === 'opening') {
    return {
      fiscalYear: 2026,
      balances: [],
      items: [],
      totalDebitCents: 0,
      totalCreditCents: 0,
      journal: null,
    };
  }
  if (group === 'report') {
    if (action === 'trial-balance') {
      return {
        rows: [
          {
            account_code: '1010',
            account_name: 'Bank',
            debit_cents: 1000,
            credit_cents: 0,
          },
        ],
        totalDebitCents: 1000,
        totalCreditCents: 1000,
      };
    }
    if (action === 'cashbook') {
      return {
        accountCode: '1010',
        month: '2026-01',
        openingBalanceCents: 0,
        rows: [],
        totalInCents: 0,
        totalOutCents: 0,
        closingBalanceCents: 0,
      };
    }
    if (action === 'journal') {
      return { entries: [] };
    }
    if (action === 'ar-aging' || action === 'ap-aging') {
      return {
        parties: [
          {
            partyName: 'ABC Ltd',
            current: 1000,
            days1to30: 0,
            days31to60: 0,
            days61to90: 0,
            days90plus: 0,
            total: 1000,
          },
        ],
        totals: { total: 1000 },
      };
    }
    if (action === 'pnl') {
      return {
        income: [
          {
            account_code: '4100',
            account_name: 'Service',
            amount_cents: 1000,
          },
        ],
        expenses: [],
        totalIncomeCents: 1000,
        totalExpenseCents: 0,
        netProfitCents: 1000,
      };
    }
    return {
      assets: { rows: [], totalCents: 0 },
      liabilities: { rows: [], totalCents: 0 },
      equity: { rows: [], totalCents: 0 },
      balanced: true,
    };
  }
  if (group === 'month') {
    if (action === 'check') {
      return {
        yearMonth: '2026-01',
        ledgerBalanced: true,
        draftEntries: 0,
        banks: [],
        ready: true,
      };
    }
    return { closings: [] };
  }
  if (group === 'year') {
    if (action === 'show') {
      return {
        closing: {
          fiscal_year: 2026,
          status: 'closed',
          start_date: '2026-01-01',
          end_date: '2026-12-31',
          net_income_cents: 1000,
        },
        journal: null,
      };
    }
    return { closings: [] };
  }
  if (group === 'audit') {
    return [
      {
        created_at: '2026-01-01T00:00:00.000Z',
        action: 'test.action',
        entity_type: 'test',
        entity_id: '1',
      },
    ];
  }
  if (group === 'bank') {
    if (action === 'adapters') {
      return {
        adapters: [{ name: 'standard', label: 'Standard CSV' }],
      };
    }
    if (action === 'reconciliation') {
      return {
        accountCode: '1010',
        month: '2026-01',
        ledgerMovementCents: 0,
        statementMovementCents: 0,
        differenceCents: 0,
        unmatchedCount: 0,
      };
    }
    return { transactions: [] };
  }
  if (group === 'user') {
    return [
      {
        phone: '+15550000001',
        name: 'QA User',
        role: 'viewer',
        status: 'active',
      },
    ];
  }
  if (group === 'dropbox') {
    if (action === 'backups' || action === 'platform-backups') {
      return {
        backups: [{ path_display: '/backups/QA.db.enc', size: 1 }],
      };
    }
    return { connected: false, connection: null };
  }
  throw new Error(`Unexpected acc call: ${args.join(' ')}`);
}

test('parses read subcommands without stealing document commands', () => {
  const { parseReadCommand } = createReadCommands({
    runAcc: fakeRunAcc,
    currentCompanyCode: async () => 'TEST01',
    errorMessage: (error: unknown) =>
      error instanceof Error ? error.message : String(error),
    DEFAULT_ACCOUNT_ID: 'test01',
  });
  assert.equal(parseReadCommand('/quote list', 'quote')?.action, 'list');
  assert.equal(parseReadCommand('/quote show 202601010010101', 'quote')?.action, 'show');
  assert.equal(parseReadCommand('/invoice list', 'invoice')?.action, 'list');
  assert.equal(parseReadCommand('/invoice plan 202601010010101', 'invoice')?.action, 'plan');
  assert.equal(parseReadCommand('/invoice INV-20260101-001-01', 'invoice'), null);
  assert.equal(parseReadCommand('/quote 202601010010101', 'quote'), null);
  assert.equal(parseReadCommand('/bill list', 'bill')?.action, 'list');
  assert.equal(parseReadCommand('/credit-note show CN-1', 'credit-note')?.action, 'show');
  assert.equal(parseReadCommand('/report pnl 2026-01', 'report')?.action, 'pnl');
  assert.equal(parseReadCommand('/dropbox backups', 'dropbox')?.action, 'backups');
});

test('formats every WhatsApp read command', async () => {
  const { parseReadCommand, handleReadCommand } = createReadCommands({
    runAcc: fakeRunAcc,
    currentCompanyCode: async () => 'TEST01',
    errorMessage: (error: unknown) =>
      error instanceof Error ? error.message : String(error),
    DEFAULT_ACCOUNT_ID: 'test01',
  });
  const cases: Array<[string, RegExp]> = [
    ['/accounts', /Chart of accounts/],
    ['/party list', /Parties/],
    ['/quote list', /Quotations/],
    ['/quote show 202601010010101', /Quote 202601010010101/],
    ['/invoice list', /Invoices/],
    ['/invoice show INV-20260101-001-01', /Invoice INV-20260101-001-01/],
    ['/invoice plan 202601010010101', /Invoice plan/],
    ['/bill list', /Supplier bills/],
    ['/bill show BILL-20260101-01', /Bill BILL-20260101-01/],
    ['/payment list', /Payments/],
    ['/payment show pay_1', /Payment RCT-20260101-001-01/],
    ['/journal list 2026-01', /Journal 2026-01/],
    ['/journal show je_1', /Journal JE-20260101-0001/],
    ['/credit-note list', /Credit notes/],
    ['/credit-note show CN-20260101-01', /Credit note CN-20260101-01/],
    ['/opening show 2026', /Opening FY2026/],
    ['/report trial-balance', /Trial balance/],
    ['/report cashbook 2026-01', /Cash book/],
    ['/report journal 2026-01', /General journal/],
    ['/report ar-aging', /AR-AGING aging/],
    ['/report ap-aging', /AP-AGING aging/],
    ['/report pnl 2026-01', /P&L/],
    ['/report balance-sheet', /Balance sheet/],
    ['/month list', /Month closings/],
    ['/month check 2026-01', /Month check/],
    ['/year list', /Fiscal year closings/],
    ['/year show 2026', /Fiscal year 2026/],
    ['/audit list', /Audit log/],
    ['/bank adapters', /Bank CSV adapters/],
    ['/bank list 2026-01', /Bank transactions/],
    ['/bank reconciliation 2026-01', /Bank reconciliation/],
    ['/user list', /Users/],
    ['/user invites', /Invites/],
    ['/dropbox status', /Dropbox/],
    ['/dropbox backups', /Dropbox backups/],
    ['/dropbox platform-backups', /Platform backups/],
  ];
  for (const [body, expected] of cases) {
    const tokens = body.replace(/^\//, '').split(/\s+/);
    const verb = tokens[0];
    const spec = parseReadCommand(body, verb);
    assert.ok(spec, `parse failed: ${body}`);
    const result = await handleReadCommand(
      spec,
      {},
      {},
      'TEST01',
    );
    assert.match(result?.text ?? '', expected, body);
  }
});
