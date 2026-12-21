const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeGuestEmail(value: unknown): string {
  return String(value || "").trim().toLowerCase().slice(0, 120);
}

export function isGuestEmail(value: unknown): boolean {
  return EMAIL_RE.test(normalizeGuestEmail(value));
}
