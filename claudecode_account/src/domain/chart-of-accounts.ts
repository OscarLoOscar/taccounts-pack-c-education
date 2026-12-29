export type AccountType =
  | 'asset'
  | 'liability'
  | 'equity'
  | 'income'
  | 'expense';

export type NormalBalance = 'debit' | 'credit';

export type ChartAccount = {
  code: string;
  nameEn: string;
  nameZh: string;
  type: AccountType;
  normalBalance: NormalBalance;
};

/**
 * Default Hong Kong SME chart of accounts.
 * It is a starting point; each company can edit its own chart.
 */
export const DEFAULT_CHART_OF_ACCOUNTS: ChartAccount[] = [
  { code: '1000', nameEn: 'Cash', nameZh: '現金', type: 'asset', normalBalance: 'debit' },
  { code: '1010', nameEn: 'Bank – HKD Current', nameZh: '銀行－港幣往來', type: 'asset', normalBalance: 'debit' },
  { code: '1100', nameEn: 'Accounts Receivable', nameZh: '應收帳款', type: 'asset', normalBalance: 'debit' },
  { code: '1200', nameEn: 'Prepayments', nameZh: '預付款', type: 'asset', normalBalance: 'debit' },
  { code: '1300', nameEn: 'Inventory', nameZh: '存貨', type: 'asset', normalBalance: 'debit' },
  { code: '1500', nameEn: 'Fixed Assets – Cost', nameZh: '固定資產－成本', type: 'asset', normalBalance: 'debit' },
  { code: '1510', nameEn: 'Accumulated Depreciation', nameZh: '累計折舊', type: 'asset', normalBalance: 'credit' },

  { code: '2000', nameEn: 'Accounts Payable', nameZh: '應付帳款', type: 'liability', normalBalance: 'credit' },
  { code: '2100', nameEn: 'Accruals', nameZh: '應計費用', type: 'liability', normalBalance: 'credit' },
  { code: '2200', nameEn: 'Loans', nameZh: '貸款', type: 'liability', normalBalance: 'credit' },

  { code: '3000', nameEn: 'Share Capital', nameZh: '股本', type: 'equity', normalBalance: 'credit' },
  { code: '3100', nameEn: 'Retained Earnings', nameZh: '保留盈利', type: 'equity', normalBalance: 'credit' },
  { code: '3900', nameEn: 'Opening Balance Equity', nameZh: '開帳權益', type: 'equity', normalBalance: 'credit' },

  { code: '4000', nameEn: 'Sales Revenue', nameZh: '銷售收入', type: 'income', normalBalance: 'credit' },
  { code: '4100', nameEn: 'Service Income', nameZh: '服務收入', type: 'income', normalBalance: 'credit' },
  { code: '4900', nameEn: 'Other Income', nameZh: '其他收入', type: 'income', normalBalance: 'credit' },

  { code: '5000', nameEn: 'Cost of Sales', nameZh: '銷售成本', type: 'expense', normalBalance: 'debit' },

  { code: '6000', nameEn: 'Rent', nameZh: '租金', type: 'expense', normalBalance: 'debit' },
  { code: '6100', nameEn: 'Salaries', nameZh: '薪金', type: 'expense', normalBalance: 'debit' },
  { code: '6110', nameEn: 'MPF Contributions', nameZh: '強積金供款', type: 'expense', normalBalance: 'debit' },
  { code: '6200', nameEn: 'Utilities', nameZh: '水電費', type: 'expense', normalBalance: 'debit' },
  { code: '6300', nameEn: 'Marketing', nameZh: '市場推廣', type: 'expense', normalBalance: 'debit' },
  { code: '6400', nameEn: 'Professional Fees', nameZh: '專業費用', type: 'expense', normalBalance: 'debit' },
  { code: '6500', nameEn: 'Bank Charges', nameZh: '銀行費用', type: 'expense', normalBalance: 'debit' },
  { code: '6600', nameEn: 'Depreciation Expense', nameZh: '折舊費用', type: 'expense', normalBalance: 'debit' },
  { code: '6900', nameEn: 'Other Expenses', nameZh: '其他費用', type: 'expense', normalBalance: 'debit' },
];
