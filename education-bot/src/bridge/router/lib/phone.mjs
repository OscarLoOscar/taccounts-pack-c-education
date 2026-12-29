export function normalizeSenderPhone(value) {
  // WhatsApp LID mappings may include a device suffix, e.g.
  // "85266771933:0@s.whatsapp.net"; keep only the phone digits.
  const local = String(value ?? '').split('@')[0].split(':')[0];
  return local.replace(/\D/g, '');
}

export function formatLocalPhone(value) {
  const digits = normalizeSenderPhone(value);
  if (!digits) return '';
  // HK numbers are stored as 852 + 8 digits; /myid shows the local 8 digits.
  if (digits.length === 11 && digits.startsWith('852')) {
    return digits.slice(3);
  }
  return digits;
}
