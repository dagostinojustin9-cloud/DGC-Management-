// Phone / email: project contacts, alert preferences, email/text delivery through a mock relay.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { login } from './helpers.mjs';

const received = [];
const relay = createServer((req, res) => {
  let data = '';
  req.on('data', (c) => (data += c));
  req.on('end', () => {
    received.push({ headers: req.headers, body: JSON.parse(data || '{}') });
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
  });
});
await new Promise((r) => relay.listen(0, '127.0.0.1', r));
const RELAY = `http://127.0.0.1:${relay.address().port}/hook`;
const admin = await login('admin@demo.dgc.local');
const resetDelivery = () => admin.put('/api/admin/settings', { 'notify.email_provider': 'none', 'notify.sms_provider': 'none', 'notify.webhook_url': '', 'notify.include_details': false });
after(async () => {
  await resetDelivery();
  relay.close();
});
const waitFor = async (pred, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const hit = received.find(pred);
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
};

test('project contacts: managers add, field staff read, subcontractors blocked', async () => {
  const pm = await login('pm@demo.dgc.local');
  const emp = await login('employee@demo.dgc.local');
  const sub = await login('sub@demo.dgc.local');
  assert.equal((await pm.post('/api/projects/prj_demo_medical/contacts', { name: 'X', email: 'not-an-email' })).status, 400);
  const made = await pm.post('/api/projects/prj_demo_medical/contacts', { name: 'Casey Field (Test)', company: 'Test Engineering', role: 'engineer', email: 'casey@example.com', phone: '(413) 555-0101 ext 4', mobile: '' });
  assert.equal(made.status, 201);
  const detail = await emp.get('/api/projects/prj_demo_medical');
  assert.ok(detail.data.contacts.some((c) => c.id === made.data.id && c.email === 'casey@example.com'));
  assert.ok(detail.data.members.every((m) => 'mobile' in m), 'members carry mobile numbers');
  assert.equal((await emp.post('/api/projects/prj_demo_medical/contacts', { name: 'Nope' })).status, 403, 'employees cannot add contacts');
  assert.equal((await sub.get('/api/projects/prj_demo_medical/contacts')).status, 403);
  assert.deepEqual((await sub.get('/api/projects/prj_demo_medical')).data.contacts, [], 'subcontractors do not see outside contacts');
  assert.equal((await pm.patch(`/api/projects/prj_demo_medical/contacts/${made.data.id}`, { name: 'Casey Field (Test)', role: 'engineer', phone: '413-555-0102' })).status, 200);
  assert.equal((await pm.del(`/api/projects/prj_demo_medical/contacts/${made.data.id}`)).status, 200);
  assert.equal((await pm.del(`/api/projects/prj_demo_medical/contacts/${made.data.id}`)).status, 404);
});

test('alert preferences validate phone numbers', async () => {
  const emp = await login('employee2@demo.dgc.local');
  const p = await emp.get('/api/notifications/prefs');
  assert.equal(p.status, 200);
  assert.ok(['off', 'important', 'all'].includes(p.data.emailMode));
  assert.equal(p.data.available.email, false, 'nothing can be sent until an admin configures a provider');
  assert.equal((await emp.put('/api/notifications/prefs', { emailMode: 'all', smsMode: 'all', smsNumber: '12' })).status, 400);
  const ok = await emp.put('/api/notifications/prefs', { emailMode: 'important', smsMode: 'all', smsNumber: '(413) 555-0166' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.textTo, '+14135550166');
});

test('admin-only delivery settings; no provider means nothing is sent', async () => {
  const emp = await login('employee@demo.dgc.local');
  assert.equal((await emp.get('/api/admin/outbox')).status, 403);
  assert.equal((await emp.post('/api/admin/delivery/test', { channel: 'email' })).status, 403);
  await resetDelivery();
  const t = await admin.post('/api/admin/delivery/test', { channel: 'email' });
  assert.equal(t.status, 200);
  assert.equal(t.data.status, 'not_configured');
  const d = await admin.get('/api/admin/delivery');
  assert.equal(d.data.email.problem, 'No provider configured');
  assert.equal(d.data.secrets.RESEND_API_KEY, false);
  assert.equal(received.length, 0);
});

test('relay delivers test messages and notification texts without message text', async () => {
  assert.equal((await admin.put('/api/admin/settings', { 'notify.webhook_url': 'ftp://x' })).status, 400);
  assert.equal((await admin.put('/api/admin/settings', { 'notify.email_provider': 'webhook', 'notify.sms_provider': 'webhook', 'notify.webhook_url': RELAY, 'app.public_url': 'https://one.example.com' })).status, 200);
  const t = await admin.post('/api/admin/delivery/test', { channel: 'sms', to: '413.555.0100' });
  assert.equal(t.data.status, 'sent', JSON.stringify(t.data));
  const hit = await waitFor((r) => r.body.to === '+14135550100');
  assert.ok(hit);
  assert.equal(hit.body.channel, 'sms');
  assert.match(hit.body.body, /Test message from DGC One/);

  // A direct message to employee2 (who chose texts for everything) goes out as a text.
  const emp2 = await login('employee2@demo.dgc.local');
  await emp2.put('/api/notifications/prefs', { emailMode: 'off', smsMode: 'all', smsNumber: '(413) 555-0166' });
  await emp2.post('/api/notifications/read', {});
  const fore = await login('foreman@demo.dgc.local');
  const conv = await fore.post('/api/messages/conversations', { kind: 'direct', userId: 'usr_demo_emp2' });
  const secret = `Gate code is 4471 ${Date.now()}`;
  assert.equal((await fore.post(`/api/messages/conversations/${conv.data.id}/messages`, { body: secret })).status, 201);
  const text = await waitFor((r) => r.body.to === '+14135550166' && r.body.channel === 'sms');
  assert.ok(text, 'text message delivered to the relay');
  assert.match(text.body.body, /^DGC One: /);
  assert.ok(!text.body.body.includes('4471'), 'message text is not sent outside unless the company allows it');
  assert.match(text.body.body, /https:\/\/one\.example\.com\/messages\//);
  assert.equal(received.filter((r) => r.body.to === 'employee2@demo.dgc.local').length, 0, 'email was turned off');

  const ob = await admin.get('/api/admin/outbox?status=sent');
  assert.ok(ob.data.items.some((o) => o.to_address === '+14135550166'));
  await emp2.put('/api/notifications/prefs', { emailMode: 'important', smsMode: 'off', smsNumber: null });
  await admin.put('/api/admin/settings', { 'app.public_url': '' });
});
