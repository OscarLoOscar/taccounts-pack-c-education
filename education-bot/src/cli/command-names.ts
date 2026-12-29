// Chinese command-name mapping for the `acc` CLI.
//
// Plain-Chinese accounting terms (Type 3: 會計文員日常行話) are accepted
// as aliases for the canonical English CLI command paths. Old English
// commands keep working unchanged.

type PathPair = { zh: string[]; en: string[] };

export const CLI_PATH_PAIRS: PathPair[] = [
  { zh: ['檢查'], en: ['doctor'] },
  { zh: ['初始化'], en: ['init'] },
  { zh: ['更新資料庫'], en: ['migrate'] },
  { zh: ['指令清單'], en: ['commands'] },

  { zh: ['公司'], en: ['company'] },
  { zh: ['公司', '新增'], en: ['company', 'create'] },
  { zh: ['公司', '清單'], en: ['company', 'list'] },
  { zh: ['公司', '睇'], en: ['company', 'show'] },
  { zh: ['公司', '確保'], en: ['company', 'ensure'] },
  { zh: ['公司', '切換'], en: ['company', 'use'] },
  { zh: ['公司', '目前'], en: ['company', 'current'] },
  { zh: ['公司', '改名'], en: ['company', 'rename'] },
  { zh: ['公司', '編號'], en: ['company', 'number'] },
  { zh: ['公司', '編號', '設定'], en: ['company', 'number', 'set'] },
  { zh: ['公司', '銀行'], en: ['company', 'bank'] },
  { zh: ['公司', '銀行', '設定'], en: ['company', 'bank', 'set'] },
  { zh: ['公司', '銀行', '睇'], en: ['company', 'bank', 'show'] },
  { zh: ['公司', '通道'], en: ['company', 'channel'] },
  { zh: ['公司', '通道', '設定'], en: ['company', 'channel', 'set'] },
  { zh: ['公司', '通道', '清單'], en: ['company', 'channel', 'list'] },

  { zh: ['科目'], en: ['accounts'] },
  { zh: ['會計科目'], en: ['accounts'] },
  { zh: ['客商'], en: ['party'] },
  { zh: ['客戶供應商'], en: ['party'] },
  { zh: ['報價'], en: ['quote'] },
  { zh: ['發票'], en: ['invoice'] },
  { zh: ['供應商單'], en: ['bill'] },
  { zh: ['收支'], en: ['payment'] },
  { zh: ['分錄'], en: ['journal'] },
  { zh: ['期初'], en: ['opening'] },
  { zh: ['報表'], en: ['report'] },
  { zh: ['月結'], en: ['month'] },
  { zh: ['年結'], en: ['year'] },
  { zh: ['退款單'], en: ['credit-note'] },
  { zh: ['紀錄'], en: ['audit'] },
  { zh: ['對數'], en: ['bank'] },
  { zh: ['列印'], en: ['pdf'] },
  { zh: ['雲端'], en: ['dropbox'] },
  { zh: ['收據'], en: ['receipt'] },
  { zh: ['續期'], en: ['renewal'] },
  { zh: ['上載'], en: ['upload'] },
  { zh: ['群組'], en: ['group'] },
  { zh: ['會計公司'], en: ['tenant'] },
  { zh: ['掃描'], en: ['ocr'] },
  { zh: ['用戶'], en: ['user'] },
  { zh: ['監察'], en: ['monitor'] },

  { zh: ['科目', '清單'], en: ['accounts', 'list'] },
  { zh: ['會計科目', '清單'], en: ['accounts', 'list'] },

  { zh: ['客商', '新增'], en: ['party', 'create'] },
  { zh: ['客商', '清單'], en: ['party', 'list'] },
  { zh: ['客戶供應商', '新增'], en: ['party', 'create'] },
  { zh: ['客戶供應商', '清單'], en: ['party', 'list'] },

  { zh: ['報價', '新增'], en: ['quote', 'new'] },
  { zh: ['報價', '改版'], en: ['quote', 'revise'] },
  { zh: ['報價', '發出'], en: ['quote', 'send'] },
  { zh: ['報價', '接受'], en: ['quote', 'accept'] },
  { zh: ['報價', '重編號'], en: ['quote', 'renumber'] },
  { zh: ['報價', '睇'], en: ['quote', 'show'] },
  { zh: ['報價', '清單'], en: ['quote', 'list'] },

  { zh: ['發票', '開立'], en: ['invoice', 'issue'] },
  { zh: ['發票', '預覽'], en: ['invoice', 'plan'] },
  { zh: ['發票', '按版本開立'], en: ['invoice', 'issue-version'] },
  { zh: ['發票', '清單'], en: ['invoice', 'list'] },
  { zh: ['發票', '睇'], en: ['invoice', 'show'] },
  { zh: ['發票', '作廢'], en: ['invoice', 'void'] },

  { zh: ['供應商單', '新增'], en: ['bill', 'create'] },
  { zh: ['供應商單', '清單'], en: ['bill', 'list'] },
  { zh: ['供應商單', '睇'], en: ['bill', 'show'] },
  { zh: ['供應商單', '作廢'], en: ['bill', 'void'] },

  { zh: ['收支', '新增'], en: ['payment', 'record'] },
  { zh: ['收支', '確認'], en: ['payment', 'confirm'] },
  { zh: ['收支', '睇'], en: ['payment', 'show'] },
  { zh: ['收支', '清單'], en: ['payment', 'list'] },

  { zh: ['分錄', '新增'], en: ['journal', 'post'] },
  { zh: ['分錄', '清單'], en: ['journal', 'list'] },
  { zh: ['分錄', '睇'], en: ['journal', 'show'] },
  { zh: ['分錄', '沖銷'], en: ['journal', 'reverse'] },

  { zh: ['期初', '設定'], en: ['opening', 'set'] },
  { zh: ['期初', '睇'], en: ['opening', 'show'] },
  { zh: ['期初', '確認'], en: ['opening', 'confirm'] },
  { zh: ['期初', '匯入'], en: ['opening', 'import'] },
  { zh: ['期初', '範本'], en: ['opening', 'template'] },

  { zh: ['報表', '試算表'], en: ['report', 'trial-balance'] },
  { zh: ['報表', '現金簿'], en: ['report', 'cashbook'] },
  { zh: ['報表', '日記帳'], en: ['report', 'journal'] },
  { zh: ['報表', '應收帳齡'], en: ['report', 'ar-aging'] },
  { zh: ['報表', '應付帳齡'], en: ['report', 'ap-aging'] },
  { zh: ['報表', '損益表'], en: ['report', 'pnl'] },
  { zh: ['報表', '資產負債表'], en: ['report', 'balance-sheet'] },

  { zh: ['月結', '結帳'], en: ['month', 'close'] },
  { zh: ['月結', '檢查'], en: ['month', 'check'] },
  { zh: ['月結', '清單'], en: ['month', 'list'] },

  { zh: ['年結', '結帳'], en: ['year', 'close'] },
  { zh: ['年結', '清單'], en: ['year', 'list'] },
  { zh: ['年結', '睇'], en: ['year', 'show'] },

  { zh: ['退款單', '開立'], en: ['credit-note', 'issue'] },
  { zh: ['退款單', '清單'], en: ['credit-note', 'list'] },
  { zh: ['退款單', '睇'], en: ['credit-note', 'show'] },
  { zh: ['退款單', '作廢'], en: ['credit-note', 'void'] },
  { zh: ['退款單', '核銷'], en: ['credit-note', 'apply'] },
  { zh: ['退款單', '取消核銷'], en: ['credit-note', 'unapply'] },

  { zh: ['紀錄', '清單'], en: ['audit', 'list'] },
  { zh: ['紀錄', '匯出'], en: ['audit', 'export'] },

  { zh: ['對數', '匯入'], en: ['bank', 'import'] },
  { zh: ['對數', '匯出'], en: ['bank', 'export'] },
  { zh: ['對數', '格式'], en: ['bank', 'adapters'] },
  { zh: ['對數', '紀錄'], en: ['bank', 'list'] },
  { zh: ['對數', '清單'], en: ['bank', 'list'] },
  { zh: ['對數', '自動配對'], en: ['bank', 'auto-match'] },
  { zh: ['對數', '人手配對'], en: ['bank', 'match'] },
  { zh: ['對數', '對數'], en: ['bank', 'reconciliation'] },

  { zh: ['列印', '報價'], en: ['pdf', 'quote'] },
  { zh: ['列印', '發票'], en: ['pdf', 'invoice'] },
  { zh: ['列印', '供應商單'], en: ['pdf', 'bill'] },
  { zh: ['列印', '退款單'], en: ['pdf', 'credit-note'] },
  { zh: ['列印', '收據'], en: ['pdf', 'receipt'] },
  { zh: ['列印', '單張收據'], en: ['pdf', 'standalone-receipt'] },

  { zh: ['分期'], en: ['installment'] },
  { zh: ['分期', '設定'], en: ['installment', 'set'] },
  { zh: ['分期', '睇'], en: ['installment', 'show'] },
  { zh: ['報價', '分期'], en: ['installment', 'set'] },
  { zh: ['分期付款'], en: ['installment'] },
  { zh: ['分期付款', '設定'], en: ['installment', 'set'] },

  { zh: ['對帳單'], en: ['statement'] },
  { zh: ['月結對帳'], en: ['statement', 'pdf'] },
  { zh: ['月結對帳單'], en: ['statement', 'pdf'] },
  { zh: ['對帳單', 'pdf'], en: ['statement', 'pdf'] },
  { zh: ['對帳單', 'PDF'], en: ['statement', 'pdf'] },

  { zh: ['報表', 'pdf'], en: ['report', 'pdf'] },
  { zh: ['報表', 'PDF'], en: ['report', 'pdf'] },
  { zh: ['報告', 'pdf'], en: ['report', 'pdf'] },
  { zh: ['報告', 'PDF'], en: ['report', 'pdf'] },
  { zh: ['營商智庫', 'PDF'], en: ['report', 'pdf'] },
  { zh: ['營商智庫', 'pdf'], en: ['report', 'pdf'] },

  { zh: ['後台'], en: ['web'] },
  { zh: ['存貨後台'], en: ['web'] },
  { zh: ['產品'], en: ['product'] },
  { zh: ['產品', '清單'], en: ['product', 'list'] },
  { zh: ['產品', '新增'], en: ['product', 'add'] },
  { zh: ['產品', '睇'], en: ['product', 'show'] },
  { zh: ['產品', '修改'], en: ['product', 'update'] },
  { zh: ['產品', '換算'], en: ['product', 'conv'] },
  { zh: ['產品', '別名'], en: ['product', 'alias'] },

  { zh: ['庫存'], en: ['stock'] },
  { zh: ['庫存', '清單'], en: ['stock', 'list'] },
  { zh: ['庫存', '睇'], en: ['stock', 'show'] },
  { zh: ['庫存', '紀錄'], en: ['stock', 'movements'] },
  { zh: ['庫存', '調整'], en: ['stock', 'adjust'] },

  { zh: ['入貨'], en: ['goods-receipt'] },
  { zh: ['入貨單'], en: ['goods-receipt'] },
  { zh: ['入庫單'], en: ['goods-receipt'] },
  { zh: ['進貨單'], en: ['goods-receipt'] },
  { zh: ['入貨', '清單'], en: ['goods-receipt', 'list'] },
  { zh: ['入貨', '睇'], en: ['goods-receipt', 'show'] },
  { zh: ['入貨', '接收'], en: ['goods-receipt', 'intake'] },
  { zh: ['入貨', '掃描'], en: ['goods-receipt', 'intake'] },
  { zh: ['入貨', '新增'], en: ['goods-receipt', 'add-item'] },
  { zh: ['入貨', '改'], en: ['goods-receipt', 'set-item'] },
  { zh: ['入貨', '刪除'], en: ['goods-receipt', 'remove-item'] },
  { zh: ['入貨', '更正'], en: ['goods-receipt', 'correct'] },
  { zh: ['入貨', '確認'], en: ['goods-receipt', 'confirm'] },
  { zh: ['入貨', '列印'], en: ['goods-receipt', 'pdf'] },
  { zh: ['入貨', '標題'], en: ['goods-receipt', 'header'] },
  { zh: ['列印', '進貨單'], en: ['pdf', 'goods-receipt'] },

  { zh: ['雲端', '連接'], en: ['dropbox', 'connect'] },
  { zh: ['雲端', '上載服務'], en: ['dropbox', 'upload-service'] },
  { zh: ['雲端', '狀態'], en: ['dropbox', 'status'] },
  { zh: ['雲端', '測試'], en: ['dropbox', 'test'] },
  { zh: ['雲端', '目錄'], en: ['dropbox', 'tree'] },
  { zh: ['雲端', '搵'], en: ['dropbox', 'find'] },
  { zh: ['雲端', '下載'], en: ['dropbox', 'download'] },
  { zh: ['雲端', '上載'], en: ['dropbox', 'upload'] },
  { zh: ['雲端', '清單'], en: ['dropbox', 'list'] },
  { zh: ['雲端', '移動'], en: ['dropbox', 'move'] },
  { zh: ['雲端', '同步'], en: ['dropbox', 'sync'] },
  { zh: ['雲端', '備份'], en: ['dropbox', 'backup'] },
  { zh: ['雲端', '備份清單'], en: ['dropbox', 'backups'] },
  { zh: ['雲端', '還原'], en: ['dropbox', 'restore'] },
  { zh: ['雲端', '平台備份'], en: ['dropbox', 'backup-platform'] },
  { zh: ['雲端', '平台備份清單'], en: ['dropbox', 'platform-backups'] },
  { zh: ['雲端', '還原平台'], en: ['dropbox', 'restore-platform'] },
  { zh: ['雲端', '中斷'], en: ['dropbox', 'disconnect'] },

  { zh: ['收據', '掃描'], en: ['receipt', 'ingest'] },
  { zh: ['收據', '入數'], en: ['receipt', 'confirm'] },
  { zh: ['收據', '附加'], en: ['receipt', 'attach'] },
  { zh: ['收據', '睇'], en: ['receipt', 'show'] },
  { zh: ['收據', '清單'], en: ['receipt', 'list'] },

  { zh: ['續期', '清單'], en: ['renewal', 'list'] },
  { zh: ['續期', '新增'], en: ['renewal', 'add'] },
  { zh: ['續期', '完成'], en: ['renewal', 'done'] },
  { zh: ['續期', '取消'], en: ['renewal', 'cancel'] },
  { zh: ['續期', '到期'], en: ['renewal', 'due'] },
  { zh: ['續期', '標記'], en: ['renewal', 'mark'] },

  { zh: ['上載', '接收'], en: ['upload', 'intake'] },
  { zh: ['上載', '批次'], en: ['upload', 'batch'] },
  { zh: ['上載', '清單'], en: ['upload', 'list'] },
  { zh: ['上載', '紀錄'], en: ['upload', 'history'] },
  { zh: ['上載', '文件'], en: ['upload', 'file'] },
  { zh: ['上載', '入數'], en: ['upload', 'confirm'] },
  { zh: ['上載', '改'], en: ['upload', 'edit'] },
  { zh: ['上載', '配單'], en: ['upload', 'match'] },
  { zh: ['上載', '略過'], en: ['upload', 'skip'] },

  { zh: ['群組', '綁定'], en: ['group', 'bind'] },
  { zh: ['群組', '解析'], en: ['group', 'resolve'] },
  { zh: ['群組', '搵'], en: ['group', 'find'] },
  { zh: ['群組', '邀請'], en: ['group', 'invite'] },
  { zh: ['群組', '完成'], en: ['group', 'complete'] },
  { zh: ['群組', '職級'], en: ['group', 'role'] },
  { zh: ['群組', '職級', '清單'], en: ['group', 'role', 'list'] },
  { zh: ['群組', '職級', '設定'], en: ['group', 'role', 'set'] },

  { zh: ['會計公司', '清單'], en: ['tenant', 'list'] },
  { zh: ['會計公司', '檢查'], en: ['tenant', 'status'] },

  { zh: ['掃描', '準確度測試'], en: ['ocr', 'benchmark'] },

  { zh: ['用戶', '清單'], en: ['user', 'list'] },
  { zh: ['用戶', '設職級'], en: ['user', 'set-role'] },
  { zh: ['用戶', '停用'], en: ['user', 'disable'] },
  { zh: ['用戶', '啟用'], en: ['user', 'enable'] },
  { zh: ['用戶', '邀請'], en: ['user', 'invite'] },
  { zh: ['用戶', '邀請清單'], en: ['user', 'invites'] },
  { zh: ['用戶', '撤銷'], en: ['user', 'revoke'] },
  { zh: ['用戶', '接受'], en: ['user', 'accept'] },
  { zh: ['用戶', '建立負責人'], en: ['user', 'bootstrap-owner'] },
  { zh: ['用戶', '接受待處理'], en: ['user', 'accept-pending'] },
  { zh: ['用戶', '解析'], en: ['user', 'resolve'] },
  { zh: ['用戶', '檢查'], en: ['user', 'check'] },

  { zh: ['監察', '狀態'], en: ['monitor', 'status'] },
  { zh: ['監察', '檢查'], en: ['monitor', 'check'] },

  // Pack C — 教育／課程管理
  { zh: ['教育'], en: ['education'] },
  { zh: ['學生'], en: ['education', 'student'] },
  { zh: ['學生', '新增'], en: ['education', 'student', 'add'] },
  { zh: ['學生', '清單'], en: ['education', 'student', 'list'] },
  { zh: ['學生', '睇'], en: ['education', 'student', 'show'] },
  { zh: ['學生', '狀態'], en: ['education', 'student', 'status'] },
  { zh: ['家長', '連結'], en: ['education', 'guardian', 'link'] },
  { zh: ['導師'], en: ['education', 'tutor'] },
  { zh: ['導師', '新增'], en: ['education', 'tutor', 'add'] },
  { zh: ['導師', '清單'], en: ['education', 'tutor', 'list'] },
  { zh: ['課程'], en: ['education', 'course'] },
  { zh: ['課程', '新增'], en: ['education', 'course', 'add'] },
  { zh: ['課程', '清單'], en: ['education', 'course', 'list'] },
  { zh: ['班別'], en: ['education', 'class'] },
  { zh: ['班別', '新增'], en: ['education', 'class', 'add'] },
  { zh: ['班別', '清單'], en: ['education', 'class', 'list'] },
  { zh: ['班別', '睇'], en: ['education', 'class', 'show'] },
  { zh: ['班別', '時間表'], en: ['education', 'class', 'schedule'] },
  { zh: ['報讀'], en: ['education', 'enroll'] },
  { zh: ['報讀', '清單'], en: ['education', 'enrollment', 'list'] },
  { zh: ['報讀', '狀態'], en: ['education', 'enrollment', 'status'] },
  { zh: ['報讀', '收費'], en: ['education', 'enrollment', 'fee'] },
  { zh: ['學費'], en: ['education', 'tuition'] },
  { zh: ['學費', '出單'], en: ['education', 'tuition', 'generate'] },
  { zh: ['學費單'], en: ['education', 'tuition'] },
  { zh: ['學費單', '出單'], en: ['education', 'tuition', 'generate'] },
  { zh: ['學費單', '產生'], en: ['education', 'tuition', 'generate'] },
  { zh: ['學費單', '清單'], en: ['education', 'tuition', 'list'] },
  { zh: ['學費單', '睇'], en: ['education', 'tuition', 'show'] },
  { zh: ['收據核對'], en: ['education', 'receipt'] },
  { zh: ['收據核對', '掃描'], en: ['education', 'receipt', 'ingest'] },
  { zh: ['收據核對', '清單'], en: ['education', 'receipt', 'list'] },
  { zh: ['收據核對', '配單'], en: ['education', 'receipt', 'attach'] },
  { zh: ['收據核對', '確認'], en: ['education', 'receipt', 'confirm'] },
  { zh: ['收據核對', '拒絕'], en: ['education', 'receipt', 'reject'] },
  { zh: ['催繳'], en: ['education', 'reminder'] },
  { zh: ['催繳', '清單'], en: ['education', 'reminder', 'due'] },
  { zh: ['催繳', '排隊'], en: ['education', 'reminder', 'queue'] },
  { zh: ['催繳', '訊息'], en: ['education', 'reminder', 'message'] },
  { zh: ['家長通知'], en: ['education', 'notification'] },
  { zh: ['家長通知', '清單'], en: ['education', 'notification', 'list'] },
  { zh: ['家長通知', '已發'], en: ['education', 'notification', 'sent'] },
  { zh: ['家長對帳單'], en: ['education', 'statement', 'parent'] },
  { zh: ['時間表'], en: ['education', 'timetable'] },
  { zh: ['時間表', 'PDF'], en: ['education', 'timetable', 'pdf'] },
  { zh: ['時間表', 'pdf'], en: ['education', 'timetable', 'pdf'] },
  { zh: ['點名'], en: ['education', 'attendance'] },
  { zh: ['點名', '記錄'], en: ['education', 'attendance', 'mark'] },
  { zh: ['點名', '班'], en: ['education', 'attendance', 'roll'] },
  { zh: ['點名', '清單'], en: ['education', 'attendance', 'list'] },
  { zh: ['點名', '統計'], en: ['education', 'attendance', 'summary'] },
  { zh: ['請假'], en: ['education', 'leave'] },
  { zh: ['請假', '記錄'], en: ['education', 'leave', 'record'] },
  { zh: ['補堂'], en: ['education', 'makeup'] },
  { zh: ['補堂', '安排'], en: ['education', 'makeup', 'schedule'] },
  { zh: ['補堂', '完成'], en: ['education', 'makeup', 'complete'] },
  { zh: ['補堂', '取消'], en: ['education', 'makeup', 'cancel'] },
  { zh: ['補堂', '清單'], en: ['education', 'makeup', 'list'] },
];

const FLAG_MAP: Record<string, string> = {
  '--銀行名': '--bank-name',
  '--戶名': '--account-name',
  '--戶口號碼': '--account-number',
  '--轉數快號碼': '--fps-id',
  '--由': '--from',
  '--至': '--to',
  '--動作': '--action',
  '--對象類型': '--entity-type',
  '--對象': '--entity-id',
  '--上限': '--limit',
};

const SORTED_PAIRS = [...CLI_PATH_PAIRS].sort(
  (a, b) => b.zh.length - a.zh.length,
);

const EN_TO_ZH = new Map(
  CLI_PATH_PAIRS.map((pair) => [pair.en.join(' '), pair.zh.join(' ')]),
);

export function translateCliArgs(args: string[]): string[] {
  const out = [...args];
  // Match the longest Chinese command path against the leading words
  // (before the first option flag).
  let prefixLength = 0;
  while (
    prefixLength < out.length &&
    !(out[prefixLength] ?? '').startsWith('-')
  ) {
    prefixLength += 1;
  }
  // `公司 <公司编号> 動作 ...` has the code before the action.
  const companySimple = new Set([
    '新增',
    '清單',
    '睇',
    '確保',
    '切換',
    '目前',
    '改名',
    '編號',
    '銀行',
    '通道',
    '說明',
  ]);
  if (out[0] === '公司' && out[1] && !companySimple.has(out[1])) {
    out[0] = 'company';
    const actions: Record<string, string> = {
      睇: 'show',
      改名: 'rename',
      編號: 'number',
      銀行: 'bank',
      通道: 'channel',
      說明: 'help',
    };
    if (out[2] && actions[out[2]]) out[1] = out[1];
    if (out[2] && actions[out[2]]) out[2] = actions[out[2]] as string;
    if (
      out[2] === 'number' ||
      out[2] === 'bank' ||
      out[2] === 'channel'
    ) {
      if (out[3] === '睇') out[3] = 'show';
      if (out[3] === '設定') out[3] = 'set';
    }
    for (let i = 0; i < out.length; i += 1) {
      const token = out[i];
      if (token && FLAG_MAP[token]) out[i] = FLAG_MAP[token] as string;
    }
    return out;
  }
  for (const pair of SORTED_PAIRS) {
    if (pair.zh.length > prefixLength) continue;
    let matched = true;
    for (let i = 0; i < pair.zh.length; i += 1) {
      if (out[i] !== pair.zh[i]) {
        matched = false;
        break;
      }
    }
    if (matched) {
      out.splice(0, pair.zh.length, ...pair.en);
      break;
    }
  }
  for (let i = 0; i < out.length; i += 1) {
    const token = out[i];
    if (token && FLAG_MAP[token]) out[i] = FLAG_MAP[token] as string;
  }
  return out;
}

export function chineseCliPath(englishPath: string): string {
  return EN_TO_ZH.get(englishPath) ?? englishPath;
}
