// Send lead-facing email through HighLevel (LeadConnector API) instead of Postmark, so every email a lead
// gets is a real message in the contact's GHL conversation, and replies to jesseyr@ sync back into it.
//
// Turned on by the secret GHL_TOKEN (a Private Integration token for the Navigator Multimedia sub-account,
// scopes: contacts.write, conversations/message.write). Without it, callers fall back to Postmark as before.
// GHL_LOCATION_ID defaults to the Navigator Multimedia sub-account. GHL_ASSIGN_TO (a GHL user id) owns new funnel contacts.

const API = 'https://services.leadconnectorhq.com';
const DEFAULT_LOCATION = 'H25qam59Zz6P2dX7hkrs';

export const ghlEnabled = env => !!env.GHL_TOKEN && env.LEAD_EMAIL_VIA !== 'postmark';

// "Jessey Raybould <jesseyr@navigator.ca>" -> "jesseyr@navigator.ca"
export const bareEmail = s => {
  const v = String(s || ''), a = v.lastIndexOf('<'), b = v.indexOf('>', a);
  return (a >= 0 && b > a ? v.slice(a + 1, b) : v).trim();
};

async function call(env, fetchImpl, path, version, body) {
  const res = await fetchImpl(`${API}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.GHL_TOKEN}`, version, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch { /* blank */ }
  if (!res.ok) throw new Error(`GHL ${path} ${res.status} ${json?.message || ''}`.trim());
  return json || {};
}

// Create or update the contact by email and return its id. Matches the sub-account's no-duplicates setting,
// so the inbound webhook that follows updates this same contact.
export async function upsertContact(env, fetchImpl, { email, name, firstName, phone, website, companyName, tags }) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  const body = {
    locationId: env.GHL_LOCATION_ID || DEFAULT_LOCATION,
    email,
    ...(firstName || parts[0] ? { firstName: firstName || parts[0] } : {}),
    ...(!firstName && parts.length > 1 ? { lastName: parts.slice(1).join(' ') } : {}),
    ...(phone ? { phone } : {}),
    ...(website ? { website } : {}),
    ...(companyName ? { companyName } : {}),
    ...(tags?.length ? { tags } : {}),
    ...(env.GHL_ASSIGN_TO ? { assignedTo: env.GHL_ASSIGN_TO } : {}),
    source: 'funnel worker',
  };
  const j = await call(env, fetchImpl, '/contacts/upsert', '2021-07-28', body);
  const id = j.contact?.id || j.id;
  if (!id) throw new Error('GHL upsert returned no contact id');
  return id;
}

// Send one email as a conversation message. from may be "Name <addr>"; GHL takes the address.
export async function sendEmail(env, fetchImpl, { contactId, from, subject, html, text }) {
  const j = await call(env, fetchImpl, '/conversations/messages', '2021-04-15', {
    type: 'Email', contactId, emailFrom: bareEmail(from), subject, html, message: text,
  });
  return j.messageId || j.emailMessageId || null;
}
