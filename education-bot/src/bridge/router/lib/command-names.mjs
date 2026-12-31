// Chinese command-name normalisation for the WhatsApp router.
//
// Users type plain-Chinese accounting terms (Type 3: 會計文員日常行話).
// This module rewrites the recognised Chinese command words into the
// canonical internal English words before the existing parsers see them.
// Old English commands keep working unchanged (they are the canonical form
// internally), so existing chats, scripts and tests are not broken.

function scanTokens(text) {
  const tokens = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match;
  while ((match = re.exec(text))) {
    tokens.push({
      text: match[1] ?? match[2] ?? match[3],
      quoted: match[1] !== undefined || match[2] !== undefined,
      start: match.index,
      end: match.index + match[0].length,
      raw: match[0],
    });
  }
  return tokens;
}

function rebuild(text, tokens, replacements) {
  let out = text.slice(0, tokens[0].start);
  out += replacements[0] ?? tokens[0].raw;
  for (let i = 1; i < tokens.length; i += 1) {
    if (replacements[i - 1] !== '') {
      out += text.slice(tokens[i - 1].end, tokens[i].start);
    }
    out += replacements[i] ?? tokens[i].raw;
  }
  out += text.slice(tokens[tokens.length - 1].end);
  return out;
}

const VERB_MAP = {
  收據: 'receipt',
  上載: 'file',
  入數: 'confirm',
  改: 'edit',
  配單: 'match',
  唔要: 'skip',
  掃描: 'ocr',
  續期: 'renewal',
  提醒: 'remind',
  自動出單: 'recurring',
  公司: 'company',
  會計: 'acc',
  群組: 'group',
  會計公司: 'tenant',
  接受: 'accept',
  目錄: 'tree',
  已歸檔: 'files',
  攞檔: 'get',
  搵: 'find',
  傳送: 'sendme',
  打包: 'zip',
  報表: 'report',
  月結: 'month',
  年結: 'year',
  分錄: 'journal',
  期初: 'opening',
  退款單: 'credit-note',
  收支: 'payment',
  供應商單: 'bill',
  客戶供應商: 'party',
  會計科目: 'accounts',
  紀錄: 'audit',
  用戶: 'user',
  雲端: 'dropbox',
  狀態: 'status',
  監察: 'monitor',
  說明: 'help',
  我的資料: 'myid',
  授權: 'allow',
  取消全部授權: 'closeall',
  移除授權: 'remove',
  封鎖: 'ban',
  解封: 'unban',
  名單: 'list',
  授權群組: 'addgroup',
  取消群組授權: 'ungroup',
  移除群組授權: 'leave',
};

const REPORT_TYPES = {
  試算表: 'trial-balance',
  現金簿: 'cashbook',
  日記帳: 'journal',
  應收帳齡: 'ar-aging',
  應付帳齡: 'ap-aging',
  損益表: 'pnl',
  資產負債表: 'balance-sheet',
};

const TENANT_ROLES = {
  客戶: 'client',
  會計: 'accountant',
  檢視: 'viewer',
  管理員: 'admin',
  公司管理員: 'company_admin',
  平台管理員: 'platform_admin',
};

const GROUP_ROLES = {
  客戶: 'client',
  會計: 'accountant',
  檢視: 'viewer',
  管理員: 'admin',
  公司管理員: 'company_admin',
};

const RENEWAL_TYPES = {
  商業登記: 'br',
  週年申報表: 'nar1',
  年報: 'nar1',
  其他: 'other',
};

const UPLOAD_TYPES = {
  收據: 'receipt',
  發票: 'invoice',
  報價: 'quotation',
  報價單: 'quotation',
  供應商單: 'bill',
  其他: 'other',
  全部: 'all',
};

const AUDIT_FLAGS = {
  '--由': '--from',
  '--至': '--to',
  '--動作': '--action',
  '--對象類型': '--entity-type',
  '--對象': '--entity-id',
  '--上限': '--limit',
};

const COMPANY_BANK_FLAGS = {
  '--銀行名': '--bank-name',
  '--戶名': '--account-name',
  '--戶口號碼': '--account-number',
  '--轉數快號碼': '--fps-id',
};

function mapCompanyArgs(tokens, out) {
  // tokens / out start at the word right after the `company` verb.
  if (!tokens.length) return;
  const simple = {
    清單: 'list',
    會計公司清單: 'tenants',
    客戶清單: 'customers',
    目前: 'current',
    說明: 'help',
  };
  if (simple[tokens[0]]) {
    out[0] = simple[tokens[0]];
    return;
  }
  // Otherwise tokens[0] is the company code; translate the action at [1].
  const actions = {
    睇: 'show',
    改名: 'rename',
    編號: 'number',
    銀行: 'bank',
    說明: 'help',
  };
  if (tokens[1] && actions[tokens[1]]) out[1] = actions[tokens[1]];
  if (out[1] === 'number' || out[1] === 'bank') {
    if (tokens[2] === '睇') out[2] = 'show';
    if (tokens[2] === '設定') out[2] = 'set';
  }
  for (let i = 0; i < tokens.length; i += 1) {
    if (COMPANY_BANK_FLAGS[tokens[i]]) out[i] = COMPANY_BANK_FLAGS[tokens[i]];
  }
}

// Returns an array the same length as `tokens`; each item is the replacement
// text for that token (or null/undefined to keep it as-is, '' to drop it).
function translateVerbTokens(tokens) {
  if (!tokens.length) return null;
  // Exact acknowledgement words.
  if (
    tokens.length === 1 &&
    (tokens[0] === '要' || tokens[0] === '要報價')
  ) {
    return ['yes'];
  }
  const verb = tokens[0];
  const out = new Array(tokens.length).fill(null);

  // Multi-word admin commands.
  if (verb === '管理員') {
    if (tokens[1] === '新增') {
      out[0] = 'admin';
      out[1] = '';
      return out;
    }
    if (tokens[1] === '移除') {
      out[0] = 'unadmin';
      out[1] = '';
      return out;
    }
    out[0] = 'admin';
    return out;
  }

  if (verb === '對數') {
    const sub = tokens[1];
    if (!sub) {
      out[0] = 'bank reconciliation';
      return out;
    }
    if (sub === '記錄') {
      out[0] = 'bank';
      out[1] = 'list';
      return out;
    }
    if (sub === '格式') {
      out[0] = 'bank';
      out[1] = 'adapters';
      return out;
    }
    if (sub === '匯出') {
      out[0] = 'bankfile';
      out[1] = '';
      return out;
    }
    if (sub === '匯入') {
      out[0] = 'bank';
      out[1] = 'import';
      return out;
    }
    if (sub === '自動配對') {
      out[0] = 'bank';
      out[1] = 'auto-match';
      return out;
    }
    if (sub === '人手配對') {
      out[0] = 'bank';
      out[1] = 'match';
      return out;
    }
    const bankActions = {
      清單: 'list',
      紀錄: 'list',
      對數: 'reconciliation',
    };
    if (bankActions[sub]) {
      out[0] = 'bank';
      out[1] = bankActions[sub];
      return out;
    }
    if (/^\d{4}-\d{2}$/.test(sub)) {
      // /對數 YYYY-MM → bank reconciliation YYYY-MM
      out[0] = 'bank reconciliation';
      return out;
    }
    out[0] = 'bank';
    return out;
  }

  if (verb === '已歸檔') {
    out[0] = 'files';
    if (tokens[1] === '記錄') {
      out[1] = 'filed';
      for (let i = 2; i < tokens.length; i += 1) {
        if (tokens[i] === '全部') out[i] = 'all';
        else if (tokens[i] === '下一頁') out[i] = 'next';
        else if (tokens[i] === '上一頁') out[i] = 'prev';
      }
    } else {
      for (let i = 1; i < tokens.length; i += 1) {
        if (tokens[i] === '下一頁') out[i] = 'next';
        else if (tokens[i] === '上一頁') out[i] = 'prev';
      }
    }
    return out;
  }

  if (verb === '攞檔') {
    out[0] = 'get';
    for (let i = 1; i < tokens.length; i += 1) {
      if (tokens[i] === '最近發票') out[i] = 'last invoice';
    }
    return out;
  }

  if (verb === '報價' || verb === '報價單') {
    out[0] = 'quote';
    if (tokens[1] === '由發票') {
      // /報價 由發票 INV-... → quote INV-...
      out[1] = '';
    } else if (tokens[1] === '接受') out[1] = 'accept';
    else if (tokens[1] === '清單') out[1] = 'list';
    else if (tokens[1] === '睇') out[1] = 'show';
    return out;
  }

  if (verb === '發票') {
    out[0] = 'invoice';
    if (tokens[1] === '清單') out[1] = 'list';
    else if (tokens[1] === '睇') out[1] = 'show';
    else if (tokens[1] === '預覽') out[1] = 'plan';
    return out;
  }

  if (verb === '收據') {
    out[0] = 'receipt';
    return out;
  }

  if (verb === '上載') {
    out[0] = 'file';
    if (tokens[1] === '清單') out[1] = 'list';
    for (let i = 1; i < tokens.length; i += 1) {
      if (tokens[i] === '批次') out[i] = 'batch';
      else if (UPLOAD_TYPES[tokens[i]]) out[i] = UPLOAD_TYPES[tokens[i]];
    }
    return out;
  }

  if (verb === '入數') {
    out[0] = 'confirm';
    for (let i = 1; i < tokens.length; i += 1) {
      if (tokens[i] === '批次') out[i] = 'batch';
      else if (tokens[i] === '全部') out[i] = 'all';
    }
    return out;
  }

  if (verb === '配單') {
    out[0] = 'match';
    for (let i = 1; i < tokens.length; i += 1) {
      const inv = tokens[i].match(/^發票([=:：])(.*)$/);
      if (inv) {
        out[i] = `invoice${inv[1]}${inv[2]}`;
        continue;
      }
      const quote = tokens[i].match(/^報價([=:：])(.*)$/);
      if (quote) out[i] = `quote${quote[1]}${quote[2]}`;
    }
    return out;
  }

  if (verb === '唔要') {
    out[0] = 'skip';
    for (let i = 1; i < tokens.length; i += 1) {
      if (tokens[i] === '批次') out[i] = 'batch';
      else if (tokens[i] === '全部') out[i] = 'all';
    }
    return out;
  }

  if (verb === '掃描') {
    out[0] = 'ocr';
    if (tokens[1] === '清單') out[1] = 'list';
    return out;
  }

  if (verb === '續期') {
    const actions = {
      清單: 'list',
      新增: 'add',
      完成: 'done',
      已續期: 'done',
      取消: 'cancel',
      到期: 'due',
      標記: 'mark',
    };
    out[0] = 'renewal';
    if (tokens[1] && actions[tokens[1]]) out[1] = actions[tokens[1]];
    for (let i = 1; i < tokens.length; i += 1) {
      if (RENEWAL_TYPES[tokens[i]]) out[i] = RENEWAL_TYPES[tokens[i]];
    }
    return out;
  }

  if (verb === '提醒') {
    const actions = {
      清單: 'list',
      列表: 'list',
      刪除: 'del',
      每日: 'everyday',
      每週: 'weekly',
      每月: 'monthly',
      新聞: 'news',
    };
    out[0] = 'remind';
    if (tokens[1] && actions[tokens[1]]) out[1] = actions[tokens[1]];
    return out;
  }

  if (verb === '自動出單') {
    const actions = {
      新增: 'create',
      清單: 'list',
      執行: 'run',
      暫停: 'pause',
      恢復: 'resume',
      刪除: 'delete',
      群組: 'group',
      私訊: 'dm',
      通知: 'dm',
    };
    const words = {
      每日: 'daily',
      每週: 'weekly',
      每月: 'monthly',
      每年: 'yearly',
      強制: 'force',
      開: 'on',
      關: 'off',
    };
    out[0] = 'recurring';
    if (tokens[1] && actions[tokens[1]]) out[1] = actions[tokens[1]];
    for (let i = 2; i < tokens.length; i += 1) {
      if (words[tokens[i]]) out[i] = words[tokens[i]];
    }
    return out;
  }

  if (verb === '公司') {
    out[0] = 'company';
    const inner = new Array(tokens.length - 1).fill(null);
    mapCompanyArgs(tokens.slice(1), inner);
    for (let i = 1; i < tokens.length; i += 1) out[i] = inner[i - 1];
    return out;
  }

  if (verb === '會計') {
    out[0] = 'acc';
    if (tokens[1] === '公司') {
      out[1] = 'company';
      const inner = new Array(tokens.length - 2).fill(null);
      mapCompanyArgs(tokens.slice(2), inner);
      for (let i = 2; i < tokens.length; i += 1) out[i] = inner[i - 2];
      return out;
    }
    if (tokens[1] === '說明') {
      out[1] = 'help';
      return out;
    }
    return out;
  }

  if (verb === '群組') {
    const actions = {
      綁定: 'bind',
      建組: 'build',
      睇: 'show',
      職級: 'role',
      邀請: 'invite',
      搵: 'find',
      完成: 'complete',
      解析: 'resolve',
    };
    out[0] = 'group';
    if (tokens[1] && actions[tokens[1]]) out[1] = actions[tokens[1]];
    if (out[1] === 'role') {
      if (tokens[2] === '清單') out[2] = 'list';
      else if (tokens[2] === '設定') out[2] = 'set';
      if (out[2] === 'set' && tokens[4] && GROUP_ROLES[tokens[4]]) {
        out[4] = GROUP_ROLES[tokens[4]];
      }
    }
    return out;
  }

  if (verb === '會計公司') {
    const actions = {
      檢查: 'check',
      清單: 'list',
      設管理員: 'admin',
      降為客戶: 'client',
      取消管理員: 'unadmin',
      邀請: 'invite',
      職級: 'role',
      邀請清單: 'invites',
    };
    out[0] = 'tenant';
    if (tokens[1] && actions[tokens[1]]) out[1] = actions[tokens[1]];
    if (out[1] === 'invite') {
      if (tokens[2] && TENANT_ROLES[tokens[2]]) out[2] = TENANT_ROLES[tokens[2]];
    } else if (out[1] === 'role') {
      if (tokens[2] === '設定') out[2] = 'set';
      if (tokens[4] && TENANT_ROLES[tokens[4]]) out[4] = TENANT_ROLES[tokens[4]];
    }
    return out;
  }

  if (verb === '報表') {
    out[0] = 'report';
    if (tokens[1] && REPORT_TYPES[tokens[1]]) out[1] = REPORT_TYPES[tokens[1]];
    return out;
  }

  if (verb === '月結' || verb === '年結') {
    const actions = {
      清單: 'list',
      檢查: 'check',
      結帳: 'close',
      睇: 'show',
    };
    out[0] = tokens[0] === '月結' ? 'month' : 'year';
    if (tokens[1] && actions[tokens[1]]) out[1] = actions[tokens[1]];
    return out;
  }

  if (verb === '分錄') {
    const actions = {
      清單: 'list',
      睇: 'show',
      新增: 'post',
      沖銷: 'reverse',
    };
    out[0] = 'journal';
    if (tokens[1] && actions[tokens[1]]) out[1] = actions[tokens[1]];
    return out;
  }

  if (verb === '期初') {
    const actions = {
      睇: 'show',
      設定: 'set',
      確認: 'confirm',
      匯入: 'import',
      範本: 'template',
    };
    out[0] = 'opening';
    if (tokens[1] && actions[tokens[1]]) out[1] = actions[tokens[1]];
    return out;
  }

  if (verb === '退款單') {
    const actions = {
      清單: 'list',
      睇: 'show',
      開立: 'issue',
      作廢: 'void',
      核銷: 'apply',
      取消核銷: 'unapply',
      未用: 'unapplied',
    };
    out[0] = 'credit-note';
    for (let i = 1; i < tokens.length; i += 1) {
      if (actions[tokens[i]]) out[i] = actions[tokens[i]];
    }
    return out;
  }

  if (verb === '收支') {
    const actions = {
      清單: 'list',
      睇: 'show',
      新增: 'record',
      確認: 'confirm',
    };
    out[0] = 'payment';
    if (tokens[1] && actions[tokens[1]]) out[1] = actions[tokens[1]];
    return out;
  }

  if (verb === '供應商單') {
    const actions = {
      清單: 'list',
      睇: 'show',
      新增: 'create',
      作廢: 'void',
    };
    out[0] = 'bill';
    if (tokens[1] && actions[tokens[1]]) out[1] = actions[tokens[1]];
    return out;
  }

  if (verb === '客戶供應商') {
    const filters = {
      客戶: 'customer',
      供應商: 'supplier',
      全部: 'both',
    };
    out[0] = 'party';
    if (tokens[1] === '清單') out[1] = 'list';
    else if (tokens[1] === '新增') out[1] = 'create';
    for (let i = 2; i < tokens.length; i += 1) {
      if (filters[tokens[i]]) out[i] = filters[tokens[i]];
    }
    return out;
  }

  if (verb === '會計科目') {
    out[0] = 'accounts';
    if (tokens[1] === '清單') out[1] = 'list';
    return out;
  }

  if (verb === '紀錄') {
    out[0] = 'audit';
    if (tokens[1] === '清單') out[1] = 'list';
    else if (tokens[1] === '匯出') out[1] = 'export';
    for (let i = 1; i < tokens.length; i += 1) {
      if (AUDIT_FLAGS[tokens[i]]) out[i] = AUDIT_FLAGS[tokens[i]];
    }
    return out;
  }

  if (verb === '用戶') {
    const actions = {
      清單: 'list',
      設職級: 'set-role',
      停用: 'disable',
      啟用: 'enable',
      邀請: 'invites',
      邀請清單: 'invites',
      撤銷: 'revoke',
      接受: 'accept',
      建立負責人: 'bootstrap-owner',
      接受待處理: 'accept-pending',
      解析: 'resolve',
      檢查: 'check',
    };
    out[0] = 'user';
    if (tokens[1] && actions[tokens[1]]) out[1] = actions[tokens[1]];
    return out;
  }

  if (verb === '雲端') {
    const actions = {
      連接: 'connect',
      上載服務: 'upload-service',
      狀態: 'status',
      測試: 'test',
      目錄: 'tree',
      搵: 'find',
      下載: 'download',
      上載: 'upload',
      清單: 'list',
      移動: 'move',
      同步: 'sync',
      備份: 'backup',
      備份清單: 'backups',
      還原: 'restore',
      平台備份: 'backup-platform',
      平台備份清單: 'platform-backups',
      還原平台: 'restore-platform',
      中斷: 'disconnect',
    };
    out[0] = 'dropbox';
    if (tokens[1] && actions[tokens[1]]) out[1] = actions[tokens[1]];
    return out;
  }

  if (verb === '說明') {
    out[0] = 'help';
    if (tokens[1] === '全部' || tokens[1] === '所有') out[1] = 'detail';
    return out;
  }

  if (verb === '授權') {
    out[0] = 'allow';
    if (tokens[1] === '全部') out[1] = 'all';
    return out;
  }

  // Pack C — education / tuition commands (canonical verb: education)
  // NOTE: out[i] replaces tokens[i]; to insert an action before an existing
  // argument we merge it into the replacement for that same token.
  const educationVerbs = [
    '教育', '學費', '學費單', '收據核對', '催繳', '點名', '請假', '轉堂', '補堂',
    '家長對帳單', '時間表', '學生', '課程', '班別', '報讀', '導師', '家長通知',
  ];
  if (educationVerbs.includes(verb)) {
    out[0] = 'education';
    const sub = tokens[1] ?? '';
    const merge = (index, word) => {
      out[index] = tokens[index] !== undefined ? `${word} ${tokens[index]}` : word;
    };
    if (verb === '學費' || verb === '學費單' || verb === '教育') {
      const actions = {
        清單: 'list',
        出單: 'generate',
        產生: 'generate',
        睇: 'show',
        顯示: 'show',
        催繳: 'overdue',
        提醒: 'remind',
        排隊: 'remind',
        收據: 'receipt',
        掃描: 'receipt',
        確認: 'receipt-confirm',
        拒絕: 'receipt-reject',
        通知清單: 'notification-list',
        已發: 'sent',
        時間表: 'timetable',
        學生清單: 'student-list',
        課程清單: 'course-list',
        班別清單: 'class-list',
        報讀: 'enroll',
        點名: 'attendance',
        補堂: 'makeup-list',
        請假: 'leave',
        家長對帳單: 'statement',
        上堂提醒: 'class-remind',
        說明: 'help',
        幫助: 'help',
      };
      if (tokens[1] !== undefined && actions[sub]) out[1] = actions[sub];
      return out;
    }
    if (verb === '收據核對') {
      const actions = {
        掃描: 'receipt',
        接收: 'receipt',
        清單: 'receipt-list',
        確認: 'receipt-confirm',
        拒絕: 'receipt-reject',
        配單: 'receipt-attach',
        配對: 'receipt-attach',
      };
      if (tokens[1] === undefined) return out;
      if (actions[sub]) {
        out[1] = actions[sub];
        out[2] = null;
      } else {
        merge(1, 'receipt');
      }
      return out;
    }
    if (verb === '催繳') {
      if (tokens[1] === undefined) return out;
      if (sub === '排隊' || sub === '提醒') {
        out[1] = 'remind';
        out[2] = null;
      } else if (sub === '訊息' || sub === '清單') {
        out[1] = 'overdue';
        out[2] = null;
      } else {
        merge(1, 'overdue');
      }
      return out;
    }
    if (verb === '點名') {
      if (tokens[1] === undefined) return out;
      if (sub === '統計') {
        out[1] = tokens[2] !== undefined ? `attendance-summary ${tokens[2]}` : 'attendance-summary';
        out[2] = tokens[2] !== undefined ? '' : null;
      } else if (sub === '清單' || sub === '紀錄') {
        out[1] = 'attendance-list';
        out[2] = null;
      } else {
        merge(1, 'attendance');
      }
      return out;
    }
    if (verb === '請假') {
      if (tokens[1] !== undefined) merge(1, 'leave');
      return out;
    }
    if (verb === '轉堂') {
      if (tokens[1] !== undefined) merge(1, 'transfer');
      else out[1] = 'transfer';
      return out;
    }
    if (verb === '補堂') {
      if (tokens[1] === undefined) return out;
      const actions = {
        清單: 'makeup-list',
        安排: 'makeup-schedule',
        新增: 'makeup-schedule',
        完成: 'makeup-complete',
        取消: 'makeup-cancel',
      };
      if (actions[sub]) {
        out[1] = tokens[2] !== undefined ? `${actions[sub]} ${tokens[2]}` : actions[sub];
        out[2] = tokens[2] !== undefined ? '' : null;
      } else {
        merge(1, 'makeup-list');
      }
      return out;
    }
    if (verb === '家長對帳單') {
      if (tokens[1] !== undefined) merge(1, 'statement');
      return out;
    }
    if (verb === '時間表') {
      if (tokens[1] !== undefined) merge(1, 'timetable');
      return out;
    }
    if (verb === '學生') {
      if (tokens[1] === undefined) return out;
      const actions = {
        清單: 'student-list',
        新增: 'student-add',
        睇: 'student-show',
        顯示: 'student-show',
      };
      const action = actions[sub] ?? 'student-list';
      if (tokens[2] !== undefined && sub !== '清單') {
        out[1] = `${action} ${tokens[2]}`;
        out[2] = '';
      } else {
        out[1] = action;
        out[2] = null;
      }
      return out;
    }
    if (verb === '課程') {
      if (tokens[1] === undefined) return out;
      const action = sub === '新增' ? 'course-add' : 'course-list';
      if (tokens[2] !== undefined && sub === '新增') {
        out[1] = `course-add ${tokens[2]}`;
        out[2] = '';
      } else {
        out[1] = action;
        out[2] = null;
      }
      return out;
    }
    if (verb === '班別') {
      if (tokens[1] === undefined) return out;
      const action = sub === '新增' ? 'class-add' : 'class-list';
      if (tokens[2] !== undefined && sub === '新增') {
        out[1] = `class-add ${tokens[2]}`;
        out[2] = '';
      } else {
        out[1] = action;
        out[2] = null;
      }
      return out;
    }
    if (verb === '報讀') {
      if (tokens[1] !== undefined) merge(1, 'enroll');
      return out;
    }
    if (verb === '家長通知') {
      if (tokens[1] === undefined) return out;
      if (sub === '已發' && tokens[2] !== undefined) {
        out[1] = `sent ${tokens[2]}`;
        out[2] = '';
      } else {
        out[1] = sub === '已發' ? 'sent' : 'notification-list';
        out[2] = null;
      }
      return out;
    }
    if (verb === '導師') {
      if (tokens[1] === undefined) return out;
      const action = sub === '新增' ? 'tutor-add' : 'tutor-list';
      if (tokens[2] !== undefined && sub === '新增') {
        out[1] = `tutor-add ${tokens[2]}`;
        out[2] = '';
      } else {
        out[1] = action;
        out[2] = null;
      }
      return out;
    }
    return out;
  }

  const mapped = VERB_MAP[verb];
  if (!mapped) return null;
  out[0] = mapped;
  return out;
}

/**
 * Normalise a WhatsApp command body (slash optional) from the plain-Chinese
 * command vocabulary to the canonical internal English command vocabulary.
 * Non-command text is returned unchanged.
 */
export function normalizeCommandText(input) {
  const raw = String(input ?? '');
  if (!raw.trim()) return raw;
  const prefixMatch = raw.match(/^(\s*)(\/?)(\s*)/);
  const prefix = prefixMatch ? prefixMatch[0] : '';
  const body = raw.slice(prefix.length);
  if (!body) return raw;
  const tokens = scanTokens(body);
  if (!tokens.length) return raw;

  const words = tokens.map((token) => token.text);
  const translated = translateVerbTokens(words);
  if (!translated) return raw;

  const replacements = tokens.map((token, index) => {
    const replacement = translated[index];
    if (replacement === null || replacement === undefined) return null;
    // Keep quoted arguments exactly as typed.
    if (token.quoted && replacement !== '') return null;
    return replacement;
  });
  // Single-word education verbs get their default action appended.
  let suffix = '';
  if (tokens.length === 1) {
    const defaults = {
      催繳: ' overdue',
      學費: ' list',
      學費單: ' list',
      教育: ' help',
      收據核對: ' receipt',
      點名: ' attendance-list',
      請假: ' leave',
      補堂: ' makeup-list',
      家長對帳單: ' statement',
      時間表: ' timetable',
      學生: ' student-list',
      課程: ' course-list',
      班別: ' class-list',
      報讀: ' enroll',
      導師: ' tutor-list',
      家長通知: ' notification-list',
    };
    suffix = defaults[tokens[0].text] ?? '';
  }
  const rebuilt = prefix + rebuild(body, tokens, replacements) + suffix;
  return replacements.includes('') ? rebuilt.replace(/[ \t]+$/, '') : rebuilt;
}
