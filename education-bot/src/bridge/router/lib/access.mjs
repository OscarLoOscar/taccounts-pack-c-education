import fs from 'node:fs';
import path from 'node:path';

export function normalizePhone(value) {
  return String(value ?? '').replace(/\D/g, '');
}

function normalizeList(values) {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.map(normalizePhone).filter(Boolean))];
}

function normalizeGroups(values) {
  if (!Array.isArray(values)) return [];
  return [
    ...new Set(
      values
        .map((value) => String(value ?? '').trim())
        .filter(Boolean),
    ),
  ];
}

export function defaultAccess(ownerPhone) {
  const owner = normalizePhone(ownerPhone);
  return {
    owner,
    admins: owner ? [owner] : [],
    allowlist: [],
    blocklist: [],
    groups: [],
    groupOpen: [],
  };
}

export function loadAccess(file, ownerPhone) {
  const fallback = defaultAccess(ownerPhone);
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const owner = normalizePhone(raw?.owner) || fallback.owner;
    return {
      owner,
      admins: normalizeList(raw?.admins).length
        ? normalizeList(raw?.admins)
        : owner
          ? [owner]
          : [],
      allowlist: normalizeList(raw?.allowlist),
      blocklist: normalizeList(raw?.blocklist),
      groups: normalizeGroups(raw?.groups),
      groupOpen: normalizeGroups(raw?.groupOpen),
    };
  } catch {
    return fallback;
  }
}

export function saveAccess(file, access) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(access, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Best-effort permissions.
  }
}

export function ensureAccessFile(file, ownerPhone) {
  if (!fs.existsSync(file)) {
    saveAccess(file, defaultAccess(ownerPhone));
    return;
  }
  const access = loadAccess(file, ownerPhone);
  saveAccess(file, access);
}

export function isAdmin(access, sender) {
  const normalized = normalizePhone(sender);
  if (!normalized) return false;
  if (normalized === access.owner) return true;
  if (access.admins.includes(normalized)) return true;
  // HK numbers may be stored with or without the 852 country code.
  if (
    normalized.startsWith('852') &&
    access.admins.includes(normalized.slice(3))
  ) {
    return true;
  }
  if (
    normalized.length === 8 &&
    access.admins.includes(`852${normalized}`)
  ) {
    return true;
  }
  return false;
}

export function isBlocked(access, sender) {
  const normalized = normalizePhone(sender);
  if (!normalized) return false;
  if (normalized === access.owner) return false;
  return access.blocklist.includes(normalized);
}

export function canUseBot(
  access,
  sender,
  { isGroup = false, groupId = '' } = {},
) {
  const normalized = normalizePhone(sender);
  if (!normalized) return false;
  if (isBlocked(access, sender)) return false;
  if (isAdmin(access, sender)) return true;
  if (!isGroup) return access.allowlist.includes(normalized);

  const group = String(groupId ?? '').trim();
  if (!group || !access.groups.includes(group)) return false;
  if (access.groupOpen.includes(group)) return true;
  return access.allowlist.includes(normalized);
}

export function addUnique(list, value) {
  const normalized = normalizePhone(value);
  if (normalized && !list.includes(normalized)) list.push(normalized);
  return list;
}

export function removeValue(list, value) {
  const normalized = normalizePhone(value);
  return list.filter((item) => item !== normalized);
}
