import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { Client, login } from './helpers.mjs';

function b32decode(s) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, val = 0; const out = [];
  for (const ch of s) { val = (val << 5) | A.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
function totp(secret, t = Date.now()) {
  const ctr = Math.floor(t / 30000);
  const buf = Buffer.alloc(8); buf.writeUInt32BE(Math.floor(ctr / 2 ** 32), 0); buf.writeUInt32BE(ctr >>> 0, 4);
  const mac = createHmac('sha1', b32decode(secret)).update(buf).digest();
  const o = mac[mac.length - 1] & 15;
  return (((mac[o] & 127) << 24 | mac[o + 1] << 16 | mac[o + 2] << 8 | mac[o + 3]) % 1e6).toString().padStart(6, '0');
}

test('TOTP MFA: setup, enable, sign-in requires code, wrong code rejected', async () => {
  const admin = await login('admin@demo.dgc.local');
  const email = `mfa.${Date.now()}@demo.dgc.local`;
  const created = await admin.post('/api/admin/users', { email, name: 'MFA Test', roleId: 'role_employee' });
  const pw = created.data.temporaryPassword;
  const u = await login(email, pw);
  const setup = await u.post('/api/auth/mfa/setup');
  assert.equal(setup.status, 200);
  assert.match(setup.data.uri, /^otpauth:\/\/totp\//);
  assert.equal((await u.post('/api/auth/mfa/enable', { code: '000000' === totp(setup.data.secret) ? '111111' : '000000' })).status, 401);
  assert.equal((await u.post('/api/auth/mfa/enable', { code: totp(setup.data.secret) })).status, 200);

  const c = new Client();
  const r = await c.post('/api/auth/login', { email, password: pw });
  assert.equal(r.data.mfaRequired, true);
  assert.equal((await c.get('/api/dashboard')).status, 401);
  const me = await c.get('/api/auth/me');
  assert.equal(me.data.mfaPending, true);
  assert.equal((await c.post('/api/auth/mfa/verify', { code: totp(setup.data.secret) })).status, 200);
  assert.equal((await c.get('/api/dashboard')).status, 200);

  // Admin reset clears MFA and signs the user out
  assert.equal((await admin.post(`/api/admin/users/${created.data.id}/reset-mfa`)).status, 200);
  assert.equal((await c.get('/api/dashboard')).status, 401);
});

test('MFA required by role blocks access until enrolled', async () => {
  const admin = await login('admin@demo.dgc.local');
  await admin.put('/api/admin/settings', { 'security.mfa_required_roles': ['estimator'] });
  try {
    const est = await login('estimator@demo.dgc.local');
    const d = await est.get('/api/dashboard');
    assert.equal(d.status, 403);
    assert.equal(d.data.code, 'mfa_enrollment_required');
    assert.equal((await est.get('/api/auth/me')).data.mfaEnrollmentRequired, true);
  } finally {
    await admin.put('/api/admin/settings', { 'security.mfa_required_roles': [] });
  }
});

test('account locks after repeated failures', async () => {
  const admin = await login('admin@demo.dgc.local');
  const email = `lock.${Date.now()}@demo.dgc.local`;
  const created = await admin.post('/api/admin/users', { email, name: 'Lock Test', roleId: 'role_employee' });
  const c = new Client();
  for (let i = 0; i < 8; i++) await c.post('/api/auth/login', { email, password: 'wrong-password-x' });
  const r = await c.post('/api/auth/login', { email, password: created.data.temporaryPassword });
  assert.equal(r.status, 423);
});
