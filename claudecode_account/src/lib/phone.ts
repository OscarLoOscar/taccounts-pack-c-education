export function normalizePhoneE164(input: string): string {
  const value = input.replace(/[\s()-]/g, '');
  if (!/^\+\d{8,15}$/.test(value)) {
    throw new Error(
      `Invalid E.164 phone number: ${input} (expected +852XXXXXXXX).`,
    );
  }
  return value;
}
