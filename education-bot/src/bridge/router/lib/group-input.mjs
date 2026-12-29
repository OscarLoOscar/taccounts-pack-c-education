export function parseGroupBindInput(body) {
  // WhatsApp/iOS/macOS may turn straight quotes into “smart” quotes.
  // Normalise them before parsing so /group bind "AA Co." still works.
  const rest = String(body ?? '')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/^\s*\/?group\s+(?:bind|build)\b/i, '')
    .trim();
  if (!rest) return { target: '', label: '' };
  const quoted = rest.match(/^["']([^"']+)["'](?:\s+(.*))?$/s);
  if (quoted) {
    const rawLabel = (quoted[2] ?? '').trim();
    const quotedLabel = rawLabel.match(/^["']([^"']+)["']$/s);
    return {
      target: quoted[1].trim(),
      label: quotedLabel ? quotedLabel[1].trim() : rawLabel,
    };
  }
  const tokens = rest.split(/\s+/).filter(Boolean);
  const target = tokens.shift() ?? '';
  return { target: target.trim(), label: tokens.join(' ').trim() };
}
