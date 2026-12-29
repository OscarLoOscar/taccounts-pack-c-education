// Minimal host contract shared by the WhatsApp router and the bridge.
//
// The router is deliberately transport-agnostic: it registers handlers for
// inbound/outbound events and returns reply payloads. `definePluginEntry` is a
// no-op wrapper so the router module stays declarative and testable.

export function definePluginEntry(entry) {
  if (!entry || typeof entry.register !== 'function') {
    throw new Error('definePluginEntry() requires a register(api) function');
  }
  return entry;
}
