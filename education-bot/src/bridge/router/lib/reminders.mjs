import fs from 'node:fs';
import path from 'node:path';

const MONTHS = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
const HK_MS = 8 * 3600000;
const pad = (value) => String(value).padStart(2, '0');

const USAGE = `用法：
・/提醒 日期 時間 事項（例：/提醒 9-Mar-2027 10:00 開會）
・/提醒 每日 時間 事項（例：/提醒 每日 09:00 飲水）
・/提醒 每週 星期 時間 事項（例：/提醒 每週 週一 09:00 開會）
・/提醒 每月 幾號 時間 事項（例：/提醒 每月 1號 09:00 交租）
・/提醒 新聞 時間 主題（例：/提醒 新聞 08:00 新聞）
・/remind list
・/提醒 刪除 <編號>（例：/提醒 刪除 1）
・/remind 事項 改為 日期 時間`;

function uid() {
  return `rem_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function normYear(value) {
  const year = Number(value);
  return year < 100 ? 2000 + year : year;
}

export function normalizeTime(value) {
  const match = String(value ?? '').match(/(\d{1,2})[:：](\d{1,2})/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return `${pad(hour)}:${pad(minute)}`;
}

export function whenToMs(when) {
  const match = String(when ?? '').match(
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/,
  );
  if (!match) return NaN;
  return (
    Date.UTC(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
    ) - HK_MS
  );
}

export function msToWhen(ms) {
  const hk = new Date(ms + HK_MS);
  return `${hk.getUTCFullYear()}-${pad(hk.getUTCMonth() + 1)}-${pad(hk.getUTCDate())}T${pad(hk.getUTCHours())}:${pad(hk.getUTCMinutes())}`;
}

export function whenLabel(when) {
  const ms = whenToMs(when);
  if (!Number.isFinite(ms)) return String(when);
  const hk = new Date(ms + HK_MS);
  return `${hk.getUTCFullYear()}年${hk.getUTCMonth() + 1}月${hk.getUTCDate()}日（周${WEEKDAYS[hk.getUTCDay()]}）${pad(hk.getUTCHours())}:${pad(hk.getUTCMinutes())}`;
}

function makeWhen(year, month, day, hour, minute) {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return null;
  }
  const ms = Date.UTC(year, month - 1, day, hour, minute) - HK_MS;
  const check = new Date(ms + HK_MS);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute
  ) {
    return null;
  }
  return {
    when: `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}`,
    ms,
  };
}

function nowParts(ms = Date.now()) {
  const hk = new Date(ms + HK_MS);
  return {
    year: hk.getUTCFullYear(),
    month: hk.getUTCMonth() + 1,
    day: hk.getUTCDate(),
    weekday: hk.getUTCDay(),
    hour: hk.getUTCHours(),
    minute: hk.getUTCMinutes(),
    hm: `${pad(hk.getUTCHours())}:${pad(hk.getUTCMinutes())}`,
    date: `${hk.getUTCFullYear()}-${pad(hk.getUTCMonth() + 1)}-${pad(hk.getUTCDate())}`,
  };
}

function cleanText(value) {
  return String(value ?? '')
    .replace(/^[\s,，。：:、-]+/, '')
    .trim();
}

/**
 * Parse a one-off date/time. Supports:
 * 2027-03-09 10:00, 9-Mar-2027 10:00, 27年3月9日 10:00,
 * 3月9日 10:00, 9/3/2027 10:00.
 */
export function parseOnce(input) {
  const text = String(input ?? '').trim();
  let match = text.match(
    /^(\d{4})-(\d{1,2})-(\d{1,2})\s+(\d{1,2})[:：](\d{1,2})\s*(.*)$/,
  );
  if (match) {
    return buildOnce(
      Number(match[1]),
      Number(match[2]),
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      match[6],
    );
  }

  match = text.match(
    /^(\d{1,2})-([A-Za-z]{3})[a-z]*[- ](\d{2,4})\s+(\d{1,2})[:：](\d{1,2})\s*(.*)$/i,
  );
  if (match) {
    const month = MONTHS[match[2].toLowerCase().slice(0, 3)];
    if (!month) return null;
    return buildOnce(
      normYear(match[3]),
      month,
      Number(match[1]),
      Number(match[4]),
      Number(match[5]),
      match[6],
    );
  }

  match = text.match(
    /^(\d{2,4})年(\d{1,2})月(\d{1,2})日\s*(\d{1,2})[:：](\d{1,2})\s*(.*)$/,
  );
  if (match) {
    return buildOnce(
      normYear(match[1]),
      Number(match[2]),
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      match[6],
    );
  }

  match = text.match(
    /^(\d{1,2})月(\d{1,2})日\s*(\d{1,2})[:：](\d{1,2})\s*(.*)$/,
  );
  if (match) {
    const now = nowParts();
    let built = buildOnce(
      now.year,
      Number(match[1]),
      Number(match[2]),
      Number(match[3]),
      Number(match[4]),
      match[5],
    );
    if (built && built.ms < Date.now() - 60_000) {
      built = buildOnce(
        now.year + 1,
        Number(match[1]),
        Number(match[2]),
        Number(match[3]),
        Number(match[4]),
        match[5],
      );
    }
    return built;
  }

  match = text.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})\s+(\d{1,2})[:：](\d{1,2})\s*(.*)$/,
  );
  if (match) {
    return buildOnce(
      normYear(match[3]),
      Number(match[2]),
      Number(match[1]),
      Number(match[4]),
      Number(match[5]),
      match[6],
    );
  }

  match = text.match(
    /^(\d{1,2})日\s*(\d{1,2})[:：](\d{1,2})\s*(.*)$/,
  );
  if (match) {
    const now = nowParts();
    let built = buildOnce(
      now.year,
      now.month,
      Number(match[1]),
      Number(match[2]),
      Number(match[3]),
      match[4],
    );
    if (built && built.ms < Date.now() - 60_000) {
      const nextMonth = now.month === 12 ? 1 : now.month + 1;
      const nextYear = now.month === 12 ? now.year + 1 : now.year;
      built = buildOnce(
        nextYear,
        nextMonth,
        Number(match[1]),
        Number(match[2]),
        Number(match[3]),
        match[4],
      );
    }
    return built;
  }

  return null;
}

function buildOnce(year, month, day, hour, minute, label) {
  const built = makeWhen(year, month, day, hour, minute);
  if (!built) return null;
  return { ...built, text: cleanText(label) || '提醒' };
}

export function loadReminders(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(parsed?.reminders)
      ? parsed.reminders
      : Array.isArray(parsed)
        ? parsed
        : [];
  } catch {
    return [];
  }
}

export function saveReminders(file, reminders) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(
    tmp,
    JSON.stringify({ reminders }, null, 2),
    { mode: 0o600 },
  );
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Best-effort permissions.
  }
}

function addReminder(file, list, reminder) {
  list.push({
    id: uid(),
    createdAt: new Date().toISOString(),
    lastFired: null,
    retryAfter: 0,
    ...reminder,
  });
  saveReminders(file, list);
}

function describe(reminder) {
  if (reminder.type === 'once') return whenLabel(reminder.when);
  if (reminder.type === 'everyday') return `每日 ${reminder.time}`;
  if (reminder.type === 'weekly') {
    return `每週${WEEKDAYS[reminder.weekday]} ${reminder.time}`;
  }
  if (reminder.type === 'monthly') {
    return `每月${reminder.day}號 ${reminder.time}`;
  }
  if (reminder.type === 'news') return `每日 ${reminder.time}（搵料推送）`;
  return reminder.time ?? '';
}

function sortReminders(reminders) {
  return [...reminders].sort((a, b) => {
    const aKey = a.type === 'once' ? a.when : '9999';
    const bKey = b.type === 'once' ? b.when : '9999';
    return aKey.localeCompare(bKey);
  });
}

function formatList(reminders) {
  if (!reminders.length) {
    return '你未有設定任何提醒。\n\n用法：/提醒 日期 時間 事項';
  }
  const sorted = sortReminders(reminders);
  const lines = sorted.map((reminder, index) => {
    const label =
      reminder.type === 'news' ? reminder.topic : reminder.text;
    const tag = reminder.type === 'once' ? '' : '（重覆）';
    return `${index + 1}. ${describe(reminder)}\n   ${label}${tag}`;
  });
  return `📅 你嘅提醒（共 ${sorted.length} 項，全部為香港時間 HKT）：\n\n${lines.join(
    '\n\n',
  )}\n\n刪除：/提醒 刪除 <編號>（例：/提醒 刪除 1）\n修改：/提醒 事項 改為 日期 時間`;
}

function removeById(file, list, id) {
  const index = list.findIndex((reminder) => reminder.id === id);
  if (index !== -1) {
    list.splice(index, 1);
    saveReminders(file, list);
  }
}

function deleteReminder(file, list, mine, arg) {
  if (/^\d+$/.test(arg)) {
    const sorted = sortReminders(mine);
    const index = Number(arg) - 1;
    if (index >= 0 && index < sorted.length) {
      const target = sorted[index];
      removeById(file, list, target.id);
      return `🗑️ 已刪除 ${
        target.type === 'once' ? whenLabel(target.when) : describe(target)
      } 嘅提醒。`;
    }
    return `⚠️ 冇編號 ${arg}（你只有 ${sorted.length} 項提醒）。用 /提醒 清單 睇返。`;
  }

  const byText = mine.find(
    (reminder) =>
      (reminder.type === 'news' ? reminder.topic : reminder.text) === arg,
  );
  if (byText) {
    removeById(file, list, byText.id);
    return `🗑️ 已刪除「${
      byText.type === 'news' ? byText.topic : byText.text
    }」。`;
  }

  const time = normalizeTime(arg);
  if (time) {
    const byTime = mine.find(
      (reminder) =>
        ['everyday', 'news', 'weekly', 'monthly'].includes(reminder.type) &&
        reminder.time === time,
    );
    if (byTime) {
      removeById(file, list, byTime.id);
      return `🗑️ 已刪除 ${time} 嘅「${
        byTime.type === 'news' ? byTime.topic : byTime.text
      }」。`;
    }
  }

  return `⚠️ 搵唔到「${arg}」嘅提醒。用 /提醒 清單 睇返編號，再 /提醒 刪除 <編號>。`;
}

function editReminder(file, list, mine, name, rest) {
  const parsed = parseOnce(rest);
  if (!parsed) {
    return `⚠️ 睇唔明個新日期「${rest}」。格式例如：/提醒 開會 改為 10-Mar-2027 11:00`;
  }
  const target = mine.find(
    (reminder) =>
      (reminder.type === 'news' ? reminder.topic : reminder.text) === name,
  );
  if (!target) {
    return `⚠️ 搵唔到「${name}」呢個提醒。`;
  }
  target.type = 'once';
  target.when = parsed.when;
  target.time = null;
  target.weekday = null;
  target.day = null;
  target.text = name;
  target.lastFired = null;
  target.retryAfter = 0;
  saveReminders(file, list);
  return `✅ 已將「${name}」改為 ${whenLabel(parsed.when)}。`;
}

export function handleRemind(input, context) {
  const text = String(input ?? '').trim();
  if (!text) return USAGE;

  const file = context.file;
  const list = loadReminders(file);
  const mine = list.filter(
    (reminder) => reminder.chatKey === context.chatKey,
  );

  if (/^(list|列表)$/i.test(text)) return formatList(mine);

  let match = text.match(/^del(?:ete)?\s+(.+)$/i);
  if (match) return deleteReminder(file, list, mine, match[1].trim());

  match = text.match(/^(.+?)\s+改為\s+(.+)$/i);
  if (match) {
    return editReminder(file, list, mine, match[1].trim(), match[2].trim());
  }

  match = text.match(/^news\s+(\d{1,2}[:：]\d{1,2})\s*(.+)$/i);
  if (match) {
    const time = normalizeTime(match[1]);
    if (!time) return '⚠️ 時間格式唔啱，例：/提醒 新聞 08:00 新聞';
    const topic = cleanText(match[2]) || '最新新聞';
    addReminder(file, list, {
      chatKey: context.chatKey,
      target: context.target,
      channel: context.channel ?? 'whatsapp',
      accountId: context.accountId ?? 'test01',
      owner: context.sender ?? null,
      type: 'news',
      time,
      topic,
    });
    return `✅ 已加入每日推送：每日 ${time} 搵「${topic}」Send 嚟`;
  }

  match = text.match(/^everyday\s+(.+)$/i);
  if (match) {
    const rest = match[1].trim();
    const timeMatch = rest.match(/(\d{1,2}[:：]\d{1,2})/);
    const time = timeMatch ? normalizeTime(timeMatch[0]) : null;
    if (!time) return '⚠️ 睇唔明每日提醒。格式：/提醒 每日 09:00 事項';
    const label = cleanText(rest.replace(timeMatch[0], '')) || '提醒';
    addReminder(file, list, {
      chatKey: context.chatKey,
      target: context.target,
      channel: context.channel ?? 'whatsapp',
      accountId: context.accountId ?? 'test01',
      owner: context.sender ?? null,
      type: 'everyday',
      time,
      text: label,
    });
    return `✅ 已加入每日提醒：每日 ${time}「${label}」`;
  }

  match = text.match(/^weekly\s+(.+)$/i);
  if (match) {
    const rest = match[1].trim();
    const weekdayMatch = rest.match(/(?:週|周|星期)?([日天一二三四五六])/);
    const timeMatch = rest.match(/(\d{1,2}[:：]\d{1,2})/);
    const weekday = weekdayMatch
      ? ['日', '一', '二', '三', '四', '五', '六'].indexOf(
          weekdayMatch[1] === '天' ? '日' : weekdayMatch[1],
        )
      : -1;
    const time = timeMatch ? normalizeTime(timeMatch[0]) : null;
    if (weekday < 0 || !time) {
      return '⚠️ 睇唔明每週提醒。格式：/提醒 每週 週一 09:00 事項';
    }
    let label = rest;
    if (weekdayMatch) label = label.replace(weekdayMatch[0], '');
    if (timeMatch) label = label.replace(timeMatch[0], '');
    label = cleanText(label) || '提醒';
    addReminder(file, list, {
      chatKey: context.chatKey,
      target: context.target,
      channel: context.channel ?? 'whatsapp',
      accountId: context.accountId ?? 'test01',
      owner: context.sender ?? null,
      type: 'weekly',
      weekday,
      time,
      text: label,
    });
    return `✅ 已加入每週提醒：每週${WEEKDAYS[weekday]} ${time}「${label}」`;
  }

  match = text.match(/^monthly\s+(.+)$/i);
  if (match) {
    const rest = match[1].trim();
    const dayMatch = rest.match(/(\d{1,2})\s*[號日]/);
    const timeMatch = rest.match(/(\d{1,2}[:：]\d{1,2})/);
    const day = dayMatch ? Number(dayMatch[1]) : 0;
    const time = timeMatch ? normalizeTime(timeMatch[0]) : null;
    if (day < 1 || day > 31 || !time) {
      return '⚠️ 睇唔明每月提醒。格式：/提醒 每月 1號 09:00 事項';
    }
    let label = rest;
    if (dayMatch) label = label.replace(dayMatch[0], '');
    if (timeMatch) label = label.replace(timeMatch[0], '');
    label = cleanText(label) || '提醒';
    addReminder(file, list, {
      chatKey: context.chatKey,
      target: context.target,
      channel: context.channel ?? 'whatsapp',
      accountId: context.accountId ?? 'test01',
      owner: context.sender ?? null,
      type: 'monthly',
      day,
      time,
      text: label,
    });
    return `✅ 已加入每月提醒：每月${day}號 ${time}「${label}」`;
  }

  const once = parseOnce(text);
  if (once) {
    if (once.ms <= Date.now() - 60_000) {
      return `⚠️ 呢個時間已經過咗：${whenLabel(once.when)}。請揀未來時間。`;
    }
    addReminder(file, list, {
      chatKey: context.chatKey,
      target: context.target,
      channel: context.channel ?? 'whatsapp',
      accountId: context.accountId ?? 'test01',
      owner: context.sender ?? null,
      type: 'once',
      when: once.when,
      text: once.text,
    });
    return `✅ 已加入提醒：${whenLabel(once.when)}「${once.text}」`;
  }

  return `⚠️ 睇唔明呢句「${text}」。\n\n${USAGE}`;
}

function stripXml(value) {
  return String(value ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function readRss(xml, limit) {
  const items = [...String(xml ?? '').matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)];
  return items.slice(0, limit).map((match) => {
    const title = stripXml(match[1].match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]);
    const link = stripXml(match[1].match(/<link[^>]*>([\s\S]*?)<\/link>/i)?.[1]);
    return { title, link };
  }).filter((item) => item.title);
}

export async function fetchNewsHeadlines(topic, limit = 3) {
  const encoded = encodeURIComponent(topic);
  const urls = [
    `https://news.google.com/rss/search?q=${encoded}&hl=zh-TW&gl=HK&ceid=HK:zh-Hant`,
    `https://www.bing.com/news/search?q=${encoded}&format=RSS&setlang=zh-hant`,
  ];
  for (const url of urls) {
    try {
      const response = await fetch(url, {
        headers: {
          'user-agent': 'Mozilla/5.0 (compatible; LobsterAccounting/1.0)',
          accept: 'application/rss+xml, application/xml, text/xml',
        },
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) continue;
      const items = readRss(await response.text(), limit);
      if (items.length) return items;
    } catch {
      // Try the next feed.
    }
  }
  return [];
}

function formatNews(topic, items) {
  if (!items.length) return `📰 今日「${topic}」：暫時搵唔到新聞。`;
  const lines = items.map((item, index) => {
    const link = item.link ? `\n   ${item.link}` : '';
    return `${index + 1}. ${item.title}${link}`;
  });
  return `📰 今日「${topic}」：\n\n${lines.join('\n\n')}`;
}

export async function checkDueReminders({ file, sendMessage, log }) {
  const list = loadReminders(file);
  if (!list.length) return;
  const nowMs = Date.now();
  const now = nowParts(nowMs);
  const nowWhen = msToWhen(nowMs);
  const fireKey = `${now.date}T${now.hm}`;
  let changed = false;

  for (let index = list.length - 1; index >= 0; index -= 1) {
    const reminder = list[index];
    if (reminder.retryAfter && reminder.retryAfter > nowMs) continue;

    if (reminder.type === 'once') {
      if (reminder.when > nowWhen) continue;
      if (nowMs - whenToMs(reminder.when) > 24 * 3600000) {
        list.splice(index, 1);
        changed = true;
        log?.(`reminder missed: ${reminder.id} ${reminder.when}`);
        continue;
      }
      const text = `⏰ 提醒：${reminder.text}\n（時間到：${whenLabel(reminder.when)}）`;
      const ok = await sendMessage({ ...reminder, text });
      if (ok) {
        list.splice(index, 1);
      } else {
        reminder.retryAfter = nowMs + 5 * 60 * 1000;
      }
      changed = true;
      continue;
    }

    if (reminder.type === 'everyday') {
      if (reminder.time !== now.hm || reminder.lastFired === fireKey) continue;
      const ok = await sendMessage({
        ...reminder,
        text: `🔔 每日提醒：${reminder.text}（${reminder.time}）`,
      });
      if (ok) reminder.lastFired = fireKey;
      else reminder.retryAfter = nowMs + 5 * 60 * 1000;
      changed = true;
      continue;
    }

    if (reminder.type === 'weekly') {
      if (
        reminder.weekday !== now.weekday ||
        reminder.time !== now.hm ||
        reminder.lastFired === fireKey
      ) {
        continue;
      }
      const ok = await sendMessage({
        ...reminder,
        text: `🔔 每週提醒：${reminder.text}（每週${WEEKDAYS[reminder.weekday]} ${reminder.time}）`,
      });
      if (ok) reminder.lastFired = fireKey;
      else reminder.retryAfter = nowMs + 5 * 60 * 1000;
      changed = true;
      continue;
    }

    if (reminder.type === 'monthly') {
      if (
        reminder.day !== now.day ||
        reminder.time !== now.hm ||
        reminder.lastFired === fireKey
      ) {
        continue;
      }
      const ok = await sendMessage({
        ...reminder,
        text: `🔔 每月提醒：${reminder.text}（每月${reminder.day}號 ${reminder.time}）`,
      });
      if (ok) reminder.lastFired = fireKey;
      else reminder.retryAfter = nowMs + 5 * 60 * 1000;
      changed = true;
      continue;
    }

    if (reminder.type === 'news') {
      if (reminder.time !== now.hm || reminder.lastFired === fireKey) continue;
      reminder.lastFired = fireKey;
      changed = true;
      saveReminders(file, list);
      let text;
      try {
        const items = await fetchNewsHeadlines(reminder.topic);
        text = formatNews(reminder.topic, items);
      } catch {
        text = `📰 今日「${reminder.topic}」：新聞暫時攞唔到。`;
      }
      const ok = await sendMessage({ ...reminder, text });
      if (!ok) {
        reminder.lastFired = null;
        reminder.retryAfter = nowMs + 5 * 60 * 1000;
      }
      changed = true;
    }
  }

  if (changed) saveReminders(file, list);
}

export function startReminderScheduler({
  file,
  sendMessage,
  log,
  intervalMs = 30_000,
}) {
  let running = false;
  let timer = null;
  let warmup = null;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await checkDueReminders({ file, sendMessage, log });
    } catch (error) {
      log?.(
        `reminder scheduler error: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    } finally {
      running = false;
    }
  };

  timer = setInterval(() => {
    void tick();
  }, intervalMs);
  timer.unref?.();
  warmup = setTimeout(() => {
    void tick();
  }, 3_000);
  warmup.unref?.();

  return () => {
    if (timer) clearInterval(timer);
    if (warmup) clearTimeout(warmup);
  };
}
