export type CompanyLike = {
  code?: string | null;
  companyNo?: string | null;
  company_no?: string | null;
  legalName?: string | null;
  legal_name?: string | null;
  displayName?: string | null;
  display_name?: string | null;
};

export const UNBOUND_GROUP_MESSAGE =
  '⚠️ 此群組未綁定公司。\n請由 會計 / ITE 用 /group bind <公司CODE或公司名> 綁定。';

export function partyNumberReference(
  value: string | null | undefined,
): string | null {
  const text = String(value ?? '').trim().replace(/^#/, '');
  return /^\d{3}$/.test(text) ? text : null;
}

export function companyCode(company: CompanyLike | null | undefined): string {
  return String(company?.code ?? '').trim().toUpperCase();
}

export function companyNumber(
  company: CompanyLike | null | undefined,
): string {
  return String(
    company?.companyNo ?? company?.company_no ?? '',
  ).trim();
}

export function companyName(
  company: CompanyLike | null | undefined,
): string {
  return String(
    company?.legalName ??
      company?.legal_name ??
      company?.displayName ??
      company?.display_name ??
      companyCode(company),
  ).trim();
}

export function companyLabel(
  company: CompanyLike | null | undefined,
): string {
  const code = companyCode(company) || '-';
  const number = companyNumber(company);
  const name = companyName(company) || code;
  const numberPart = number ? ` (${number})` : '';
  if (name === code) return `${code}${numberPart}`;
  return `${code}${numberPart} — ${name}`;
}

export function companyContextLine(
  company: CompanyLike | null | undefined,
  source: 'group' | 'dm',
): string {
  return `🏢 目前公司（${
    source === 'group' ? 'group 綁定' : 'DM'
  }）\n${companyLabel(company)}`;
}

export function companyReplyPrefix(
  code: string | null | undefined,
  isGroup: boolean,
  name?: string | null,
): string {
  const value = String(name ?? code ?? '').trim();
  return isGroup && value ? `🏢 ${value}\n` : '';
}

export type CompanySwitchDecision =
  | { action: 'switch'; code: string }
  | { action: 'already'; code: string; message: string }
  | { action: 'blocked'; code: string; message: string }
  | { action: 'unbound'; message: string };

export function decideCompanySwitch(input: {
  isGroup: boolean;
  boundCompany?: string | null;
  requestedCode: string;
}): CompanySwitchDecision {
  const requested = String(input.requestedCode ?? '')
    .trim()
    .toUpperCase();
  if (!input.isGroup) {
    return { action: 'switch', code: requested };
  }
  const bound = String(input.boundCompany ?? '')
    .trim()
    .toUpperCase();
  if (!bound) {
    return { action: 'unbound', message: UNBOUND_GROUP_MESSAGE };
  }
  if (requested && requested !== bound) {
    return {
      action: 'blocked',
      code: bound,
      message: `⛔ 呢個 group 已綁定 ${bound}。\n要轉公司：\n- 由 會計 / ITE 喺目標 group 打 /group bind ${requested}\n- 或喺 DM 用 /company ${requested}`,
    };
  }
  return {
    action: 'already',
    code: bound,
    message: `ℹ️ 呢個 group 已經係 ${bound}，唔需要切換。`,
  };
}
