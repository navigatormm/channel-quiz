import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { makeD1, fakeFetch, ANS } from './harness.mjs';

const ENV = () => ({ DB: makeD1(), POSTMARK_TOKEN: 'pm', NOTIFY_TO: 'jessey@navigator.ca', NOTIFY_FROM: 'quiz@navigator.ca', CTA_URL: 'https://book.test', PUBLIC_ORIGIN: 'https://channel.navigator.ca', META_PIXEL_ID: '123', ADMIN_TOKEN: 'secret' });
const form = obj => { const f = new FormData(); for (const [k, v] of Object.entries(obj)) f.append(k, v); return f; };
const answers = ANS('people', 'local', 'problem', 'google', 'anyone', 'few', '1k_5k', 'now', '2500_5k', 'many', 'rarely');

test('landing renders the quiz with questions but no weights', async () => {
  const res = await worker.fetch(new Request('https://channel.navigator.ca/'), ENV());
  const body = await res.text();
  assert.equal(res.status, 200);
  assert.match(body, /Need More Customers\? Find Out Where to Start\./);
  assert.match(body, /fbq\('track','PageView'\)/);
  assert.ok(body.includes('"id":"budget"'));
  assert.ok(!body.includes('"w":'), 'weights not shipped to the browser');
});

test('submit stores, emails both people, redirects, and the result page fires Lead once', async () => {
  const env = ENV(), sent = [];
  const res = await worker.fetch(new Request('https://channel.navigator.ca/api/submit', { method: 'POST', body: form({ name: 'Pat', email: 'pat@acme.ca', phone: '(250) 555-0142', website: 'https://www.acme.ca/about', consent: 'yes', answers: JSON.stringify(answers), utm: JSON.stringify({ utm_source: 'meta', evil: 'x' }), ref: '', sid: 'abc123' }) }), env, null, fakeFetch(sent));
  assert.equal(res.status, 303);
  const loc = res.headers.get('location');
  const id = loc.split('/r/')[1];
  const row = await env.DB.prepare('SELECT * FROM results WHERE id = ?').bind(id).first();
  assert.equal(row.website, 'acme.ca');
  assert.equal(row.phone, '(250) 555-0142');
  assert.equal(row.top, 'google');
  assert.equal(row.hot, 1);
  assert.equal(row.flags, 'foundation');
  assert.equal(row.utm, '{"utm_source":"meta"}');
  assert.equal(row.notify_error, null);
  assert.ok(row.consent_at && /I can unsubscribe at any time/.test(row.consent_text) && row.consent_version, 'consent proof stored');
  assert.ok(!JSON.parse(row.result_json).why, 'wording not stored');

  const pm = sent.filter(s => s.url.includes('postmarkapp'));
  assert.equal(pm.length, 3);
  const alert = pm.find(s => s.body.To === 'jessey@navigator.ca').body;
  const follow = pm.find(s => s.body.Tag === 'followup-quiz').body;
  assert.equal(follow.From, 'Jessey Raybould <jesseyr@navigator.ca>');
  assert.equal(follow.To, 'pat@acme.ca');
  assert.equal(follow.ReplyTo, 'jesseyr@navigator.ca');
  assert.equal(follow.Subject, '3 insights for acme.ca from your quiz answers');
  assert.match(follow.TextBody, /Thanks for taking our quiz for acme\.ca\. We went through your answers/);
  assert.match(follow.TextBody, /^Hi Pat,[\s\S]*Here's the biggest one:\n\nYou mentioned your website rarely brings in calls/);
  assert.ok(!/\u2014/.test(follow.TextBody + follow.HtmlBody));
  assert.match(alert.Subject, /^Hot lead: acme\.ca \(Google Ads\)$/);
  assert.equal(alert.ReplyTo, 'pat@acme.ca');
  assert.match(alert.TextBody, /Phone: \(250\) 555-0142/);
  assert.match(alert.TextBody, /Roughly how many Google reviews does your business have\? More than 50/);
  const mine = pm.find(s => s.body.To === 'pat@acme.ca' && s.body.Tag !== 'followup-quiz').body;
  assert.match(mine.Subject, /Google Ads/);
  assert.match(mine.TextBody, /Here's to your success!\nThe Team at Navigator/);
  assert.ok(!/[—–]/.test(mine.TextBody + mine.HtmlBody + alert.TextBody));

  const cookie = res.headers.get('set-cookie').split(';')[0];
  const first = await worker.fetch(new Request(loc, { headers: { cookie } }), env);
  const html = await first.text();
  assert.match(html, /Start With Google Ads/);
  assert.match(html, /fbq\('track','Lead'/);
  assert.match(html, /Fix the website before you pay to send people to it/);
  assert.match(first.headers.get('set-cookie'), /Max-Age=0/);
  const again = await (await worker.fetch(new Request(loc), env)).text();
  assert.ok(!again.includes("'Lead'"));
});

test('bad submissions go back to the form with the answers kept', async () => {
  const env = ENV();
  let res = await worker.fetch(new Request('https://x/api/submit', { method: 'POST', body: form({ name: 'Pat', email: 'nope', answers: JSON.stringify(answers) }) }), env, null, fakeFetch([]));
  assert.equal(res.status, 400);
  const body = await res.text();
  assert.match(body, /valid email/);
  assert.match(body, /"answers":\{"who":"people"/);
  res = await worker.fetch(new Request('https://x/api/submit', { method: 'POST', body: form({ name: 'Pat', email: 'p@a.ca', answers: '{"who":"biz"}' }) }), env, null, fakeFetch([]));
  assert.match(await res.text(), /Some answers were missing/);
  res = await worker.fetch(new Request('https://x/api/submit', { method: 'POST', body: form({ name: 'Pat', email: 'p@a.ca', consent: 'yes', phone: '555-0142', answers: JSON.stringify(answers) }) }), env, null, fakeFetch([]));
  assert.match(await res.text(), /phone number with area code/);
  res = await worker.fetch(new Request('https://x/api/submit', { method: 'POST', body: form({ name: 'Pat', email: 'p@a.ca', phone: '250 555 0142', answers: JSON.stringify(answers) }) }), env, null, fakeFetch([]));
  assert.equal(res.status, 400, 'no opt-in tick, no result');
  assert.match(await res.text(), /Please tick the box/);
  res = await worker.fetch(new Request('https://x/api/submit', { method: 'POST', body: form({ name: 'Bot', email: 'b@a.ca', company_url: 'spam', answers: JSON.stringify(answers) }) }), env, null, fakeFetch([]));
  assert.equal(res.status, 400);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM results').first()).n, 0);
});

test('funnel events and admin report', async () => {
  const env = ENV();
  for (const [s, e] of [['a1', 'start'], ['a1', 'q1'], ['a1', 'q1'], ['b2', 'start'], ['b2', 'bogus']]) {
    const r = await worker.fetch(new Request('https://x/api/e', { method: 'POST', body: JSON.stringify({ s, e }), headers: { 'content-type': 'application/json' } }), env);
    assert.equal(r.status, 204);
  }
  assert.equal((await worker.fetch(new Request('https://x/api/admin/funnel'), env)).status, 401);
  const rep = await (await worker.fetch(new Request('https://x/api/admin/funnel', { headers: { authorization: 'Bearer secret' } }), env)).json();
  assert.equal(rep.funnel[0].sessions, 2);
  assert.equal(rep.funnel[1].sessions, 1);
});

test('health and robots', async () => {
  const h = await (await worker.fetch(new Request('https://x/health'), ENV())).json();
  assert.equal(h.db, true);
  assert.equal(h.postmark, true);
  assert.match(await (await worker.fetch(new Request('https://x/robots.txt'), ENV())).text(), /Disallow: \/r\//);
});

test('call version: scores without storing, emailing or tracking', async () => {
  const env = ENV(), sent = [];
  const page = await (await worker.fetch(new Request('https://x/call'), env, null, fakeFetch(sent))).text();
  assert.match(page, /Call Quiz/);
  assert.ok(!page.includes('fbq(') && !page.includes('172577.js') && !page.includes('"w":'), 'no tracking, no weights');
  const res = await worker.fetch(new Request('https://x/api/score', { method: 'POST', body: JSON.stringify({ answers }), headers: { 'content-type': 'application/json' } }), env, null, fakeFetch(sent));
  const j = await res.json();
  assert.match(j.html, /Start With Google Ads/);
  assert.match(j.html, /hot lead/);
  assert.equal((await worker.fetch(new Request('https://x/api/score', { method: 'POST', body: '{"answers":{"who":"biz"}}' }), env)).status, 400);
  assert.equal(sent.length, 0);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM results').first()).n, 0);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM events').first()).n, 0);
});

test('webhook carries a record of the emails the lead was sent', async () => {
  const sent = [];
  const env = { ...ENV(), NOTIFY_WEBHOOK: 'https://hooks.example/ghl' };
  await worker.fetch(new Request('https://channel.navigator.ca/api/submit', { method: 'POST', body: form({ name: 'Pat', email: 'pat@acme.ca', phone: '(250) 555-0142', website: 'acme.ca', consent: 'yes', answers: JSON.stringify(answers), utm: '{}', ref: '', sid: 'x1' }) }), env, null, fakeFetch(sent));
  const hook = sent.find(s => s.url === 'https://hooks.example/ghl');
  assert.ok(hook, 'webhook posted');
  assert.match(hook.body.funnelEmail, /Follow-up from Jessey, sent .* UTC\nFrom: Jessey Raybould <jesseyr@navigator.ca>\nSubject: 3 insights for acme\.ca from your quiz answers\n\nHi Pat,/);
  assert.match(hook.body.funnelEmail, /Result email, sent/);
});

test('GHL: quiz-taker emails go to the GHL conversation from jesseyr@, team alert stays on Postmark', async () => {
  const sent = [];
  const ff = async (url, opts = {}) => {
    const u = String(url);
    sent.push({ url: u, body: opts.body ? JSON.parse(opts.body) : null });
    const body = u.includes('/contacts/upsert') ? '{"contact":{"id":"c7"}}' : u.includes('/conversations/messages') ? '{"messageId":"m"}' : '{}';
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const env = { ...ENV(), GHL_TOKEN: 'g', NOTIFY_WEBHOOK: 'https://hooks.example/ghl' };
  await worker.fetch(new Request('https://channel.navigator.ca/api/submit', { method: 'POST', body: form({ name: 'Pat Lee', email: 'pat@acme.ca', phone: '(250) 555-0142', website: 'acme.ca', consent: 'yes', answers: JSON.stringify(answers), utm: '{}', ref: '', sid: 'g1' }) }), env, null, ff);
  const pm = sent.filter(s => s.url.includes('postmarkapp'));
  assert.equal(pm.length, 1, 'only the team alert goes through Postmark');
  assert.equal(pm[0].body.To, 'jessey@navigator.ca');
  const up = sent.find(s => s.url.includes('/contacts/upsert')).body;
  assert.deepEqual([up.email, up.firstName, up.lastName], ['pat@acme.ca', 'Pat', 'Lee']);
  const msgs = sent.filter(s => s.url.includes('/conversations/messages')).map(s => s.body);
  assert.equal(msgs.length, 2, 'result + follow-up');
  assert.ok(msgs.every(m => m.type === 'Email' && m.contactId === 'c7' && m.emailFrom === 'jesseyr@navigator.ca'));
  const hook = sent.find(s => s.url === 'https://hooks.example/ghl');
  assert.match(hook.body.funnelEmail, /From: jesseyr@navigator\.ca/);
});

test('webhook carries plain-text alert fields and the contact is assigned to Jessey', async () => {
  const sent = [];
  const ff = async (url, opts = {}) => {
    const u = String(url);
    sent.push({ url: u, body: opts.body ? JSON.parse(opts.body) : null });
    const body = u.includes('/contacts/upsert') ? '{"contact":{"id":"c8"}}' : '{}';
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const env = { ...ENV(), GHL_TOKEN: 'g', GHL_ASSIGN_TO: 'jessey-id', NOTIFY_WEBHOOK: 'https://hooks.example/ghl' };
  await worker.fetch(new Request('https://channel.navigator.ca/api/submit', { method: 'POST', body: form({ name: 'Pat', email: 'pat@acme.ca', phone: '(250) 555-0142', website: 'acme.ca', consent: 'yes', answers: JSON.stringify(answers), utm: JSON.stringify({ utm_source: 'meta' }), ref: '', sid: 'a1' }) }), env, null, ff);
  assert.equal(sent.find(s => s.url.includes('/contacts/upsert')).body.assignedTo, 'jessey-id');
  const h = sent.find(s => s.url === 'https://hooks.example/ghl').body;
  for (const k of ['alertSubject', 'alertText', 'resultName', 'fitText', 'flagsText', 'answersText', 'utmText']) assert.equal(typeof h[k], 'string', k);
  assert.match(h.alertText, /^Pat <pat@acme\.ca>/);
  assert.match(h.fitText, /Google Ads: \d+%/);
  assert.equal(h.utmText, 'utm_source: meta');
  assert.ok(h.alertHtml.startsWith('Pat &lt;pat@acme.ca&gt;') && h.alertHtml.includes('<br>') && !h.alertHtml.includes('\n'));
  assert.ok(!JSON.stringify(h).includes('[object Object]'));
});
