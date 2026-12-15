import { CHANNELS, QUESTIONS, fitLabel } from './quiz.js';
import { RESULT, FLAGS } from './content.js';
import { esc } from './lib/util.js';
import { ghlEnabled, upsertContact, sendEmail as ghlSendEmail, bareEmail } from './lib/ghl.js';

// Postmark (navigator.ca is a verified sender domain on Navigator's Postmark account, same as redesign.navigator.ca).
// Two messages per submission: the result to the person who took the quiz, and a lead alert to NOTIFY_TO with
// Reply-To set to the lead. Optional NOTIFY_WEBHOOK gets the same data as JSON (Zapier, HighLevel, etc.).

async function postmark(env, fetchImpl, msg) {
  const res = await fetchImpl('https://api.postmarkapp.com/email', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', 'X-Postmark-Server-Token': env.POSTMARK_TOKEN },
    body: JSON.stringify({ MessageStream: env.POSTMARK_STREAM || 'outbound', ...msg }),
  });
  if (!res.ok) {
    let detail = '';
    try { const j = await res.json(); detail = `${j.ErrorCode ?? ''} ${j.Message ?? ''}`.trim(); } catch { /* blank */ }
    throw new Error(`Postmark ${res.status} ${detail}`.trim());
  }
}

const team = env => String(env.NOTIFY_TO || '').split(',').map(x => x.trim()).filter(Boolean);
const urlFor = (env, id) => `${env.PUBLIC_ORIGIN || 'https://channel.navigator.ca'}/r/${id}`;

// Plain text to HTML that keeps line breaks, for GHL email bodies (which are always HTML).
export const toHtml = t => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');

// Text-only fields for the GHL webhook. alertText is the whole team alert, ready to drop into a workflow email
// as {{inboundWebhookRequest.alertText}}; the others are the same pieces one by one.
export function alertFields(env, row, r, answers) {
  const { subject, text } = leadAlert(env, row, r, answers);
  const utm = JSON.parse(row.utm || '{}');
  return {
    alertSubject: subject,
    alertText: text,
    alertHtml: toHtml(text),
    resultName: CHANNELS[r.top].name,
    fitText: r.ranked.map(k => `${CHANNELS[k].name}: ${r.fit[k]}%`).join('\n'),
    flagsText: r.flags.map(f => FLAGS[f][0]).join('; '),
    answersText: QUESTIONS.filter(q => answers[q.id]).map(q => `${q.q} ${q.options.find(o => o.id === answers[q.id])?.label || ''}`).join('\n'),
    utmText: Object.entries(utm).map(([k, v]) => `${k}: ${v}`).join(', '),
  };
}

export function leadAlert(env, row, r, answers) {
  const top3 = r.ranked.slice(0, 3).map(k => `${CHANNELS[k].name} ${r.fit[k]}%`).join(', ');
  const lines = [
    `${row.name} <${row.email}>${row.website ? ` (${row.website})` : ''}${row.personal ? ' [personal email]' : ''}`,
    row.phone ? `Phone: ${row.phone}` : '',
    `Result: ${CHANNELS[r.top].name}. Top three: ${top3}.`,
    r.hot ? 'Hot: $2,500+ a month all in, and wants results within three months.' : '',
    r.flags.length ? `Flags: ${r.flags.map(f => FLAGS[f][0]).join('; ')}.` : '',
    '',
    'Answers:',
    ...QUESTIONS.filter(q => answers[q.id]).map(q => `- ${q.q} ${q.options.find(o => o.id === answers[q.id])?.label || ''}`),
    '',
    `Result page: ${urlFor(env, row.id)}`,
    row.utm && row.utm !== '{}' ? `Source: ${row.utm}` : '',
    row.ref ? `Referrer: ${row.ref}` : '',
    '',
    'Marketing consent: yes (ticked the opt-in box on the form).',
    'Reply to this email to reach them directly.',
  ].filter((l, i, a) => l !== '' || a[i - 1] !== '');
  const subject = `${r.hot ? 'Hot lead: ' : 'New quiz lead: '}${row.website || row.email} (${CHANNELS[r.top].name})`;
  return { subject, text: lines.join('\n') };
}

export function resultEmail(env, row, r) {
  const c = RESULT[r.top];
  const url = urlFor(env, row.id);
  const first = String(row.name || '').trim().split(/\s+/)[0] || 'there';
  const fits = r.ranked.map(k => `${CHANNELS[k].name}: ${r.fit[k]}% (${fitLabel(r.fit[k])})`);
  const text = [
    `Hi ${first},`,
    '',
    `Thanks for taking the quiz. Your answers point to: ${CHANNELS[r.top].name}.`,
    '',
    c.summary,
    '',
    'How each option fits:',
    ...fits.map(f => '- ' + f),
    '',
    `Your full result, with a 90-day plan and what to watch out for: ${url}`,
    '',
    'The quiz works from your answers alone. If you want a second opinion that looks at your website, your market and your numbers, book a free 30-minute strategy call on Zoom:',
    env.CTA_URL,
    '',
    'Here\'s to your success!',
    'The Team at Navigator',
    'Navigator Multimedia, 460 Doyle Ave #201, Kelowna, BC V1Y 0C2, 250-862-9868',
  ].join('\n');
  const html = `<div style="font:15px/1.6 Arial,Helvetica,sans-serif;color:#0A0A0A;max-width:560px">
<p>Hi ${esc(first)},</p>
<p>Thanks for taking the quiz. Your answers point to:</p>
<p style="font-size:22px;font-weight:800;margin:8px 0 4px">${esc(c.headline)}</p>
<p>${esc(c.summary)}</p>
<table role="presentation" style="border-collapse:collapse;margin:12px 0 16px">${r.ranked.map(k => `<tr><td style="padding:4px 14px 4px 0">${esc(CHANNELS[k].name)}</td><td style="padding:4px 0;font-weight:700">${r.fit[k]}%</td><td style="padding:4px 0 4px 10px;color:#5f5e5b">${fitLabel(r.fit[k])}</td></tr>`).join('')}</table>
<p><a href="${esc(url)}" style="display:inline-block;background:#0A0A0A;color:#EFEEE8;font-weight:700;text-decoration:none;padding:12px 22px;border-radius:999px">See your full result</a></p>
<p>Your result page has a 90-day plan for ${esc(CHANNELS[r.top].name.toLowerCase())} and the trade-offs to watch for.</p>
<p>The quiz works from your answers alone. If you'd like a second opinion that looks at your website, your market and your numbers, <a href="${esc(env.CTA_URL)}" style="color:#0A0A0A">book a free 30-minute strategy call on Zoom</a>.</p>
<p>Here's to your success!<br>The Team at Navigator</p>
<p style="font-size:12px;color:#5f5e5b">Navigator Multimedia, 460 Doyle Ave #201, Kelowna, BC V1Y 0C2, 250-862-9868. You're getting this because you asked for your quiz result at channel.navigator.ca and agreed to hear from us by email. Reply "unsubscribe" and we won't email you again.</p>
</div>`;
  return { subject: `Your quiz result: start with ${CHANNELS[r.top].name}`, text, html };
}

// One insight for the GHL follow-up email ("we found 3 actionable insights, here's the biggest one").
// Built only from the person's own answers. A website that doesn't bring in enquiries outranks everything,
// because every option sends people to that website. Otherwise: the winning option and its strongest reason.
const MID = { google: 'Google Ads', meta: 'Facebook and Instagram ads', seo: 'SEO and AI search', local: 'local search (Google Maps and reviews)', outreach: 'direct outreach' };
export function quizInsight(r) {
  if (r.flags.includes('nosite')) return `You mentioned you don't have a website yet. Almost every way of getting customers sends people to one, so a simple site that makes it easy to call or enquire is the first thing to put in place, even before ${MID[r.top]}.`;
  if (r.flags.includes('foundation')) return `You mentioned your website rarely brings in calls or enquiries. Your answers point to ${MID[r.top]} as your strongest fit, but that sends people to your website, so fixing the site first will make every dollar you spend there work harder.`;
  const reason = (r.why?.[r.top] || [])[0];
  return `Based on your answers, ${MID[r.top]} is your strongest fit. ${reason || 'Your answers about who you sell to, what you sell and how soon you need customers all point there.'}`;
}

// Jessey's personal follow-up: "we found 3 actionable insights, here's the biggest one, let's book a 30-minute Zoom call".
// Insight #1 is quizInsight(); #2 and #3 are found by hand before the call. Sent from jessey@navigator.ca,
// Reply-To and Bcc Jessey. FOLLOWUP_EMAIL = "off" stops it.
export function followupEmail(env, row, r) {
  const first = String(row.name || '').trim().split(/\s+/)[0];
  const hi = first ? `Hi ${first},` : 'Hi there,';
  const booking = env.BOOKING_URL || 'https://calendar.app.google/LTHnFQcPh6maLBR8A';
  const insight = quizInsight(r);
  const site = String(row.website || '').trim();
  const paras = [
    site
      ? `Thanks for taking our quiz for ${site}. We went through your answers and found 3 actionable insights.`
      : 'Thanks for taking our quiz. We went through your answers and found 3 actionable insights.',
    'Here\'s the biggest one:',
    { strong: insight },
    'I have two more I\'d love to walk you through. Let\'s hop on a 30-minute Zoom video call and I\'ll show you both on screen, plus what I\'d tackle first.',
  ];
  const sig = ['Jessey Raybould, Digital Solutions Advisor', 'Navigator Multimedia · 250-862-9868 · navigator.ca', '#201 - 460 Doyle Ave, Kelowna, BC V1Y 0C2'];
  const why = 'You\'re receiving this because you took the quiz at channel.navigator.ca and agreed to hear from us by email. Not interested? Reply "unsubscribe" and we won\'t email you again.';
  const text = [hi, '', ...paras.flatMap(p => [typeof p === 'string' ? p : p.strong, '']), `Book a 30-minute Zoom call with me: ${booking}`, '', 'Jessey', '', ...sig, '', why].join('\n');
  const P = 'margin:0 0 16px 0;';
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#1C2E3A;max-width:560px">
<p style="${P}">${esc(hi)}</p>
${paras.map(p => typeof p === 'string' ? `<p style="${P}">${esc(p)}</p>` : `<p style="${P}"><strong>${esc(p.strong)}</strong></p>`).join('\n')}
<p style="${P}"><a href="${esc(booking)}" style="color:#4F90C6;font-weight:bold">Book a 30-minute Zoom call with me</a></p>
<p style="${P}">Jessey</p>
<p style="${P}font-size:13px;color:#55636E">${sig.map(esc).join('<br>')}</p>
<p style="margin:0;font-size:12px;color:#8A949B">${esc(why)}</p>
</div>`;
  return { subject: site ? `3 insights for ${site} from your quiz answers` : '3 insights from your quiz answers', text, html };
}

// Plain-text record of the emails a lead was sent, saved on the GHL contact ("Funnel Email Sent" field).
export function funnelEmailLog(entries, now = new Date()) {
  const when = now.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  const parts = entries.filter(Boolean).map(e => {
    if (e.error) return `${e.label}: NOT SENT (${e.error})`;
    const head = [`${e.label}, sent ${when}`, `From: ${e.from}`, `Subject: ${e.subject}`];
    return e.text ? [...head, '', e.text].join('\n') : head.join('\n');
  });
  return parts.length ? parts.join('\n\n----------\n\n') : 'No email was sent to this lead by the funnel.';
}

export async function notify(env, row, r, answers, fetchImpl = fetch) {
  const errors = [];
  const sentLog = []; // what the lead was emailed, for the GHL contact record
  const to = team(env);
  const from = env.NOTIFY_FROM || 'quiz@navigator.ca';
  const jFrom = env.FOLLOWUP_FROM || 'Jessey Raybould <jesseyr@navigator.ca>';
  // With GHL_TOKEN set, the quiz taker's emails go through HighLevel so they show in the contact's conversation.
  let contactId = null;
  if (ghlEnabled(env) && row.email) {
    try { contactId = await upsertContact(env, fetchImpl, { email: row.email, name: row.name, phone: row.phone, website: row.website }); }
    catch (e) { errors.push('ghl contact: ' + e.message); }
  }
  // One lead-facing send: GHL first, Postmark if GHL is off or refuses. Returns the sender used.
  const toLead = async ({ pmFrom, ghlFrom, replyTo, bcc, subject, text, html, tag }) => {
    if (contactId) {
      try { await ghlSendEmail(env, fetchImpl, { contactId, from: ghlFrom, subject, html, text }); return bareEmail(ghlFrom); }
      catch (e) { errors.push(`${tag} via GHL: ` + e.message); if (!env.POSTMARK_TOKEN) throw e; }
    }
    if (!env.POSTMARK_TOKEN) return null;
    await postmark(env, fetchImpl, { From: pmFrom, To: row.email, ReplyTo: replyTo, ...(bcc ? { Bcc: bcc } : {}), Subject: subject, TextBody: text, HtmlBody: html, Tag: tag });
    return pmFrom;
  };
  if (env.POSTMARK_TOKEN) {
    if (to.length) {
      const { subject, text } = leadAlert(env, row, r, answers);
      try { await postmark(env, fetchImpl, { From: `Channel Quiz <${from}>`, To: to.join(','), ReplyTo: row.email, Subject: subject, TextBody: text, Tag: 'quiz-lead-alert' }); }
      catch (e) { errors.push('lead alert: ' + e.message); }
    }
  }
  if (env.SEND_RESULT_EMAIL !== 'off') {
    const { subject, text, html } = resultEmail(env, row, r);
    try {
      const used = await toLead({ pmFrom: `Navigator Multimedia <${from}>`, ghlFrom: env.GHL_RESULT_FROM || jFrom, replyTo: bareEmail(jFrom), subject, text, html, tag: 'quiz-result' });
      if (used) sentLog.push({ label: 'Result email', from: used, subject });
    } catch (e) { errors.push('result email: ' + e.message); sentLog.push({ label: 'Result email', error: e.message }); }
  }
  // Jessey's follow-up goes before the webhook so GHL gets a record of it.
  if ((env.POSTMARK_TOKEN || contactId) && env.FOLLOWUP_EMAIL !== 'off') {
    const { subject, text, html } = followupEmail(env, row, r);
    const replyTo = env.FOLLOWUP_REPLY_TO || 'jesseyr@navigator.ca';
    try {
      const used = await toLead({ pmFrom: jFrom, ghlFrom: jFrom, replyTo, bcc: env.FOLLOWUP_BCC ?? replyTo, subject, text, html, tag: 'followup-quiz' });
      if (used) sentLog.push({ label: 'Follow-up from Jessey', from: used, subject, text });
    } catch (e) { errors.push('followup: ' + e.message); sentLog.push({ label: 'Follow-up from Jessey', error: e.message }); }
  }
  if (env.NOTIFY_WEBHOOK) {
    const payload = {
      source: 'channel-quiz', id: row.id, url: urlFor(env, row.id), name: row.name, email: row.email, phone: row.phone, website: row.website,
      personal: !!row.personal, marketing_consent: true, result: r.top, second: r.second, fit: r.fit, flags: r.flags, hot: r.hot, answers,
      utm: JSON.parse(row.utm || '{}'), insight: quizInsight(r), funnelEmail: funnelEmailLog(sentLog),
      // Plain-text versions for GHL email templates, which print lists and objects as "[object Object]".
      ...alertFields(env, row, r, answers),
    };
    try {
      const res = await fetchImpl(env.NOTIFY_WEBHOOK, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
      if (!res.ok) errors.push('webhook: HTTP ' + res.status);
    } catch (e) { errors.push('webhook: ' + e.message); }
  }
  return errors;
}
