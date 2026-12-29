const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

const pad = (value) => String(value).padStart(2, '0');

export function hkNowParts(now = Date.now()) {
  const date = new Date(now + 8 * 60 * 60 * 1000);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    weekday: date.getUTCDay(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
    hm: `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`,
    date: `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`,
  };
}

export function isoWeekKey(parts) {
  const date = new Date(
    Date.UTC(parts.year, parts.month - 1, parts.day),
  );
  const weekday = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - weekday);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const week = Math.ceil(
    ((date.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7,
  );
  return `${date.getUTCFullYear()}-W${pad(week)}`;
}

export function recurringPeriodKey(frequency, parts) {
  if (frequency === 'daily') return parts.date;
  if (frequency === 'weekly') return isoWeekKey(parts);
  if (frequency === 'monthly') {
    return `${parts.year}-${pad(parts.month)}`;
  }
  if (frequency === 'yearly') return String(parts.year);
  return parts.date;
}

export function isScheduleDue(record, parts = hkNowParts()) {
  if (record.status !== 'active') return false;
  if (record.retryAfter && record.retryAfter > Date.now()) {
    return false;
  }
  if (parts.hm < record.time) return false;
  if (record.frequency === 'daily') return true;
  if (record.frequency === 'weekly') {
    return parts.weekday === record.weekday;
  }
  if (record.frequency === 'monthly') {
    return parts.day === record.day;
  }
  if (record.frequency === 'yearly') {
    return (
      parts.month === record.month && parts.day === record.day
    );
  }
  return false;
}

export function scheduleLabel(record) {
  if (record.frequency === 'daily') {
    return `每日 ${record.time} HKT`;
  }
  if (record.frequency === 'weekly') {
    return `每週${WEEKDAYS[record.weekday]} ${record.time} HKT`;
  }
  if (record.frequency === 'monthly') {
    return `每月 ${record.day} 號 ${record.time} HKT`;
  }
  if (record.frequency === 'yearly') {
    return `每年 ${record.month} 月 ${record.day} 日 ${record.time} HKT`;
  }
  return `${record.frequency} ${record.time}`;
}

/**
 * List upcoming run dates (HKT) for a recurring schedule. The window is
 * approximate months (30 days each) and each schedule is capped so a daily
 * schedule cannot flood the list.
 */
export function upcomingRecurringDates(record, options = {}) {
  if (record.status !== 'active') return [];
  const months = options.months ?? 3;
  const max = options.max ?? 12;
  const nowMs = options.now ?? Date.now();
  const now = hkNowParts(nowMs);
  const todayMs =
    Date.UTC(now.year, now.month - 1, now.day) -
    8 * 60 * 60 * 1000;
  const endMs = todayMs + months * 30 * 24 * 60 * 60 * 1000;
  const dates = [];
  for (
    let dayMs = todayMs;
    dayMs <= endMs && dates.length < max;
    dayMs += 24 * 60 * 60 * 1000
  ) {
    const parts = hkNowParts(dayMs);
    if (dayMs === todayMs && now.hm > record.time) continue;
    let match = false;
    if (record.frequency === 'daily') {
      match = true;
    } else if (record.frequency === 'weekly') {
      match = parts.weekday === Number(record.weekday);
    } else if (record.frequency === 'monthly') {
      match = parts.day === Number(record.day);
    } else if (record.frequency === 'yearly') {
      match =
        parts.month === Number(record.month) &&
        parts.day === Number(record.day);
    }
    if (!match) continue;
    dates.push(`${parts.date} ${record.time}`);
  }
  return dates;
}

function normalizeTime(value) {
  const match = String(value ?? '').match(
    /^(\d{1,2})[:：](\d{1,2})$/,
  );
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return `${pad(hour)}:${pad(minute)}`;
}

function parseWeekday(value) {
  const text = String(value ?? '').trim();
  const map = {
    日: 0,
    天: 0,
    星期日: 0,
    星期天: 0,
    週日: 0,
    周日: 0,
    一: 1,
    星期一: 1,
    週一: 1,
    周一: 1,
    二: 2,
    星期二: 2,
    週二: 2,
    周二: 2,
    三: 3,
    星期三: 3,
    週三: 3,
    周三: 3,
    四: 4,
    星期四: 4,
    週四: 4,
    周四: 4,
    五: 5,
    星期五: 5,
    週五: 5,
    周五: 5,
    六: 6,
    星期六: 6,
    週六: 6,
    周六: 6,
  };
  if (text in map) return map[text];
  if (/^[0-6]$/.test(text)) return Number(text);
  return null;
}

export function parseScheduleCreate(input) {
  const tokens = String(input ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const frequency = (tokens.shift() ?? '').toLowerCase();
  if (!['daily', 'weekly', 'monthly', 'yearly'].includes(frequency)) {
    return {
      error:
        '用法：/自動出單 新增 每日 09:00 | 每週 週一 09:00 | 每月 1號 09:00 | 每年 3月1日 09:00',
    };
  }

  let timeIndex = tokens.findIndex((token) =>
    /^\d{1,2}[:：]\d{1,2}$/.test(token),
  );
  const time = timeIndex >= 0 ? normalizeTime(tokens[timeIndex]) : '09:00';
  if (!time) {
    return { error: '時間格式唔啱，例：09:00' };
  }
  if (timeIndex < 0) timeIndex = tokens.length;

  const before = tokens.slice(0, timeIndex);
  const after =
    timeIndex < tokens.length ? tokens.slice(timeIndex + 1) : [];
  let dueDays = 30;
  if (after[0] && /^\d{1,3}$/.test(after[0])) {
    dueDays = Number(after[0]);
  }

  const base = { frequency, time, dueDays };
  if (frequency === 'daily') {
    if (before.length) {
      return { error: '每日只需要時間，例：/自動出單 新增 每日 09:00' };
    }
    return base;
  }
  if (frequency === 'weekly') {
    const weekday = parseWeekday(before[0]);
    if (weekday === null) {
      return {
        error:
          '每週要星期，例：/自動出單 新增 每週 週一 09:00',
      };
    }
    return { ...base, weekday };
  }
  if (frequency === 'monthly') {
    const day = Number(
      String(before[0] ?? '').replace(/[號日]/g, ''),
    );
    if (!Number.isInteger(day) || day < 1 || day > 31) {
      return {
        error:
          '每月要日子，例：/自動出單 新增 每月 1號 09:00',
      };
    }
    return { ...base, day };
  }

  let month;
  let day;
  const joined = before.join(' ');
  const monthDay = joined.match(
    /^(\d{1,2})\s*月\s*(\d{1,2})\s*[日號]?$/,
  );
  if (monthDay) {
    month = Number(monthDay[1]);
    day = Number(monthDay[2]);
  } else {
    month = Number(before[0]);
    day = Number(String(before[1] ?? '').replace(/[日號]/g, ''));
  }
  if (
    !Number.isInteger(month) ||
    month < 1 ||
    month > 12 ||
    !Number.isInteger(day) ||
    day < 1 ||
    day > 31
  ) {
    return {
      error:
        '每年要月同日，例：/自動出單 新增 每年 3 1 09:00',
    };
  }
  return { ...base, month, day };
}

export function recurringTargets(record) {
  const targets = [];
  const add = (value) => {
    const target = String(value ?? '').trim();
    if (target && !targets.includes(target)) targets.push(target);
  };

  const groupId = String(record?.groupId ?? '').trim();
  const legacyTarget = String(record?.target ?? '').trim();
  if (groupId) {
    add(groupId);
  } else if (legacyTarget) {
    add(legacyTarget);
  }

  for (const phone of record?.dmSubscribers ?? []) {
    const digits = String(phone ?? '').replace(/\D/g, '');
    if (digits) add(`+${digits}`);
  }
  return targets;
}

export function selectLatestInvoicePerTarget(deliveries) {
  const latest = new Map();
  for (const delivery of deliveries ?? []) {
    if (!delivery?.target || !delivery?.invoice) continue;
    const key = `${delivery.accountId ?? 'test01'}:${delivery.target}:${delivery.period ?? ''}`;
    const current = latest.get(key);
    if (!current || String(delivery.invoice) > String(current.invoice)) {
      latest.set(key, delivery);
    }
  }
  return [...latest.values()];
}
