/** An email address, a phone-length run of digits or a UK postcode. Such a value is never printed, whichever evidence key holds it. */
export const CONTACT_DETAIL = /[^\s@]+@[^\s@]+\.[a-z]{2,}|(?:\+?\d[\s().-]*){9,}|\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i;

/** Keep only the public path. Omit contact details, credentials, query and fragment. */
export function evidencePath(value: unknown): string | null {
  if (typeof value !== "string" || !/^(?:https?:\/\/|\/(?!\/))/i.test(value)) return null;
  try {
    const url = new URL(value, "https://example.invalid");
    const path = decodeURIComponent(url.pathname);
    if (url.username || url.password || path.length > 180 || CONTACT_DETAIL.test(path) || /[<>{}@?#%]/.test(path)) return null;
    return url.pathname;
  } catch {
    return null;
  }
}

export function evidenceUrl(value: string): string {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || CONTACT_DETAIL.test(url.hostname)) return "URL withheld";
    return url.origin + (evidencePath(value) ?? "/");
  } catch {
    return "URL withheld";
  }
}

export function evidenceTitle(value?: string | null): string | null {
  return value && value.length <= 200 && !CONTACT_DETAIL.test(value) && !/[<>{}@?]/.test(value) ? value : null;
}
