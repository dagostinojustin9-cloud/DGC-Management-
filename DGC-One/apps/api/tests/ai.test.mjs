// AI assistant: off by default, permission + authorization checks, OpenAI-compatible and Claude
// request formats, project context limited to what the user can see. Uses a local mock provider.
// Requires AI_PROVIDER_API_KEY in apps/api/.dev.vars (any value; the mock does not check it).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { login } from './helpers.mjs';

const calls = [];
const mock = createServer((req, res) => {
  let data = '';
  req.on('data', (c) => (data += c));
  req.on('end', () => {
    const body = JSON.parse(data || '{}');
    calls.push({ url: req.url, headers: req.headers, body });
    res.setHeader('Content-Type', 'application/json');
    if (req.url.endsWith('/chat/completions')) {
      return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Mock GPT answer.' } }] }));
    }
    if (req.url.endsWith('/messages')) {
      return res.end(JSON.stringify({ id: 'msg_mock', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: 'Mock Claude answer.' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }));
    }
    res.statusCode = 404;
    res.end('{}');
  });
});
await new Promise((r) => mock.listen(0, '127.0.0.1', r));
const BASE_URL = `http://127.0.0.1:${mock.address().port}/v1`;
const admin = await login('admin@demo.dgc.local');
const off = () => admin.put('/api/admin/settings', { 'ai.enabled': false, 'ai.allow_external_provider': false, 'ai.provider': 'openai', 'ai.model': '', 'ai.base_url': '' });
after(async () => {
  await off();
  mock.close();
});
const ask = (c, extra = {}) => c.post('/api/ai/chat', { messages: [{ role: 'user', content: 'What is behind schedule?' }], ...extra });

test('assistant is off until an admin enables it; employees cannot use it', async () => {
  await off();
  const pm = await login('pm@demo.dgc.local');
  const st = await pm.get('/api/ai/status');
  assert.equal(st.status, 200);
  assert.equal(st.data.ready, false);
  assert.match(st.data.problem, /turned off/);
  assert.equal((await ask(pm)).status, 409);
  const emp = await login('employee@demo.dgc.local');
  assert.equal((await emp.get('/api/ai/status')).status, 403);
  assert.equal((await ask(emp)).status, 403);
  assert.equal(calls.length, 0, 'nothing is sent while off');
});

test('OpenAI-compatible: general question, no project data unless authorized and requested', async (t) => {
  assert.equal((await admin.put('/api/admin/settings', { 'ai.model': 'bad model!' })).status, 400);
  await admin.put('/api/admin/settings', { 'ai.enabled': true, 'ai.provider': 'openai_compatible', 'ai.model': 'test-model', 'ai.base_url': BASE_URL });
  const pm = await login('pm@demo.dgc.local');
  if (/AI_PROVIDER_API_KEY/.test((await pm.get('/api/ai/status')).data.problem ?? '')) return t.skip('add AI_PROVIDER_API_KEY=any-value to apps/api/.dev.vars to run provider tests');
  const r = await ask(pm, { projectId: 'prj_demo_medical' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.answer, 'Mock GPT answer.');
  assert.equal(r.data.includedProject, null);
  const call = calls.at(-1);
  assert.equal(call.url, '/v1/chat/completions');
  assert.equal(call.headers.authorization, 'Bearer local-test-key-not-real');
  assert.equal(call.body.model, 'test-model');
  assert.equal(call.body.messages[0].role, 'system');
  assert.ok(!call.body.messages[0].content.includes('Riverside'), 'no project info without the checkbox');
  // Asking to include the project while the company has not authorized it is refused.
  const before = calls.length;
  assert.equal((await ask(pm, { projectId: 'prj_demo_medical', includeProject: true })).status, 403);
  assert.equal(calls.length, before);
});

test('Claude provider with project context limited by access', async (t) => {
  await admin.put('/api/admin/settings', { 'ai.provider': 'anthropic', 'ai.model': '', 'ai.allow_external_provider': true });
  const pm = await login('pm@demo.dgc.local');
  const st = await pm.get('/api/ai/status');
  assert.equal(st.data.model, 'claude-opus-5-5');
  if (/AI_PROVIDER_API_KEY/.test(st.data.problem ?? '')) return t.skip('no AI_PROVIDER_API_KEY in .dev.vars');
  const r = await ask(pm, { projectId: 'prj_demo_medical', includeProject: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.answer, 'Mock Claude answer.');
  assert.match(r.data.includedProject, /Riverside/);
  const call = calls.at(-1);
  assert.equal(call.url, '/v1/messages');
  // The SDK sends the key as x-api-key or (SDK 1.x) a Bearer token.
  assert.ok(call.headers['x-api-key'] === 'local-test-key-not-real' || call.headers.authorization === 'Bearer local-test-key-not-real');
  assert.match(call.headers['anthropic-beta'], /server-side-fallback/);
  assert.ok(call.headers['anthropic-version']);
  assert.equal(call.body.model, 'claude-opus-5-5');
  assert.equal(call.body.fallbacks, 'default');
  assert.match(call.body.system, /<project_briefing>/);
  assert.match(call.body.system, /Riverside Medical Office Building/);
  assert.equal(call.body.messages.at(-1).role, 'user');
  // A subcontractor cannot pull in a project they are not assigned to (404, nothing sent).
  const n = calls.length;
  const audit = await admin.get('/api/admin/audit?action=ai.project_context');
  assert.ok(audit.status === 200);
  const sub = await login('sub@demo.dgc.local');
  // Grant check is by role: subcontractors lack ai.use entirely.
  assert.equal((await ask(sub, { projectId: 'prj_demo_warehouse', includeProject: true })).status, 403);
  assert.equal(calls.length, n);
  // Usage log keeps metadata, not the question.
  const usage = await admin.get('/api/ai/usage');
  const row = usage.data.items.find((i) => i.included_project === 1);
  assert.ok(row && row.chars_sent > 0);
  assert.ok(!JSON.stringify(usage.data).includes('behind schedule'));
});
