// Customers see and control only their own servers; everything else is 404.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStack, waitFor } from '../support/stack.mjs';

let stack;
let lena;
let tom;
before(async () => {
  stack = await startStack();
  lena = await stack.customerWith('lena@example.com');
  tom = await stack.customerWith('tom@example.com');
  const a = await stack.adminSession();
  assert.equal((await a.put('/api/admin/vms/101', { userId: lena.userId, label: 'Lena web' })).status, 200);
});
after(async () => { await stack?.stop(); });

test('a customer sees only servers assigned to them', async () => {
  assert.deepEqual((await lena.get('/api/vms')).json.map((v) => v.vmid), [101]);
  assert.deepEqual((await tom.get('/api/vms')).json, []);
});

test("another customer's server answers 404 everywhere, like a server that doesn't exist", async () => {
  const probes = [
    ['get', '/api/vms/101'],
    ['get', '/api/vms/101/ips'],
    ['get', '/api/vms/101/status'],
    ['put', '/api/vms/101/name', { name: 'stolen' }],
    ['post', '/api/vms/101/power/start'],
    ['get', '/api/vms/101/snapshots'],
    ['post', '/api/vms/101/snapshots', { name: 'x' }],
    ['post', '/api/vms/101/console'],
    ['get', '/api/vms/101/tailscale'],
    ['post', '/api/vms/101/resize', { cores: 4 }],
    ['post', '/api/vms/101/reinstall', { templateId: 9000 }],
  ];
  for (const [m, p, b] of probes) {
    const r = await tom[m](p, b);
    assert.equal(r.status, 404, `${m.toUpperCase()} ${p}`);
  }
  assert.equal((await lena.get('/api/vms/99999')).status, 404);
  assert.equal((await lena.get('/api/vms/102')).status, 404, 'unassigned server');
});

test('the owner can control the server and take snapshots', async () => {
  assert.equal((await lena.post('/api/vms/101/power/start')).status, 200);
  await waitFor(async () => (await lena.get('/api/vms/101')).json?.status === 'running', { what: 'server running' });
  assert.equal((await lena.post('/api/vms/101/snapshots', { name: 'before_update' })).status, 200);
  await waitFor(async () => (await lena.get('/api/vms/101/snapshots')).json?.some((s) => s.name === 'before_update'), { what: 'snapshot' });
});

test("the server page doesn't wait for the guest agent; addresses come separately", async () => {
  await stack.mock.control('/__slowagent/101/1500');
  let started = Date.now();
  assert.equal((await lena.get('/api/vms/101')).status, 200);
  assert.ok(Date.now() - started < 1000, 'the detail view must not ask the agent');
  started = Date.now();
  assert.deepEqual((await lena.get('/api/vms/101/ips')).json, { ips: ['10.0.0.101'] });
  assert.ok(Date.now() - started >= 1400, 'this request is the one that waits');
  await stack.mock.control('/__slowagent/101/0');
});

test('servers assigned by the admin cannot be deleted, reinstalled or resized by the customer', async () => {
  assert.equal((await lena.del('/api/vms/101')).status, 403);
  assert.equal((await lena.post('/api/vms/101/reinstall', { templateId: 9000, username: 'ops', password: 'a-long-password-1' })).status, 403);
  assert.equal((await lena.post('/api/vms/101/resize', { cores: 4 })).status, 403);
});

test('a customer renames their own server in the panel only', async () => {
  const r = await lena.put('/api/vms/101/name', { name: '  Web\u202e prod  ' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { name: 'Web prod', custom: true });
  assert.equal((await lena.get('/api/vms/101')).json.name, 'Web prod');
  assert.equal((await lena.put('/api/vms/101/name', { name: 'x'.repeat(81) })).status, 400);
  const reset = await lena.put('/api/vms/101/name', { name: '' });
  assert.equal(reset.json.custom, false);
  assert.notEqual(reset.json.name, 'Web prod');
});

test('a server note is written by the admin, read by its owner, and removed with the owner', async () => {
  const admin = await stack.adminSession();
  const note = '# Access\n\nUse **SSH**, not the console.';
  const saved = await admin.put('/api/admin/vms/101/note', { note: `\n${note}\n\n` });
  assert.deepEqual(saved.json, { vmid: 101, note });
  assert.equal((await lena.get('/api/vms/101')).json.note, note);

  // The customer has no way to write it
  assert.equal((await lena.put('/api/admin/vms/101/note', { note: 'mine' })).status, 404);
  await lena.put('/api/vms/101/name', { name: 'Renamed', note: 'mine' });
  await lena.put('/api/vms/101/name', { name: '' });
  assert.equal((await lena.get('/api/vms/101')).json.note, note);
  assert.equal((await tom.get('/api/vms/101')).status, 404);

  assert.equal((await admin.put('/api/admin/vms/101/note', { note: 'x'.repeat(5001) })).status, 400);
  assert.equal((await admin.put('/api/admin/vms/102/note', { note: 'x' })).status, 404); // not assigned

  // A new name keeps it, a new owner never sees it
  await admin.put('/api/admin/vms/101', { userId: lena.userId, label: 'Lena web' });
  assert.equal((await lena.get('/api/vms/101')).json.note, note);
  await admin.put('/api/admin/vms/101', { userId: tom.userId });
  assert.equal((await tom.get('/api/vms/101')).json.note, null);
  await admin.put('/api/admin/vms/101', { userId: lena.userId, label: 'Lena web' });
  assert.equal((await lena.get('/api/vms/101')).json.note, null);
});
