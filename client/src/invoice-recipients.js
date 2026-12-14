// Email lists typed for invoice recipients: "a@x.com, b@y.com" (semicolons work too)

const EMAIL_PATTERN = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const MAX_ADDRESSES = 10;

export function parseEmailList(value) {
  return String(value || '').split(/[,;]/).map(email => email.trim()).filter(Boolean);
}

export function getEmailListError(value) {
  const emails = parseEmailList(value);
  const invalid = emails.filter(email => !EMAIL_PATTERN.test(email));
  if (invalid.length > 0) return `Not a valid email address: ${invalid.join(', ')}`;
  if (emails.length > MAX_ADDRESSES) return `At most ${MAX_ADDRESSES} addresses.`;
  return '';
}

// The CC line as it will go out once the one-time extras are added (no repeats, never the To address)
export function previewCcList(recipients, extraCc) {
  const all = [...recipients.cc, ...parseEmailList(extraCc)];
  return all.filter((email, index) => {
    const lower = email.toLowerCase();
    return lower !== recipients.to.toLowerCase() && all.findIndex(e => e.toLowerCase() === lower) === index;
  });
}
