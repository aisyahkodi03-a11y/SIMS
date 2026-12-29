// Automated system tests: node --test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sims-test-'));
process.env.DATA_DIR = dir;
const server = require('../server');
const { db } = require('../db');

let base, ownerCookie, staffCookie;
const pw = () => crypto.randomBytes(9).toString('base64'); // random test passwords
const staffPassword = pw();

async function call(url, { method = 'GET', body, cookie, headers = {} } = {}) {
  const res = await fetch(base + url, { method, headers: { cookie: cookie || '', ...headers }, body: body && JSON.stringify(body) });
  const raw = await res.text();
  let data; try { data = JSON.parse(raw); } catch { data = raw; }
  return { status: res.status, data, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}

test.before(async () => {
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
});
test.after(() => { server.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('TC01 data is protected before login', async () => {
  assert.strictEqual((await call('/api/products')).status, 401);
});
test('TC02 owner setup, password saved as salted hash', async () => {
  const password = pw();
  const r = await call('/api/setup', { method: 'POST', body: { username: 'owner1', password, sample: true } });
  assert.strictEqual(r.status, 200);
  ownerCookie = r.cookie;
  assert.ok(!db.prepare('SELECT password_hash h FROM users').get().h.includes(password));
});
test('TC03 wrong password is rejected', async () => {
  const r = await call('/api/login', { method: 'POST', body: { username: 'owner1', password: 'wrong' } });
  assert.strictEqual(r.status, 401);
});
test('TC04 staff account cannot manage products or users', async () => {
  await call('/api/users', { method: 'POST', cookie: ownerCookie, body: { username: 'staff1', password: staffPassword, role: 'staff' } });
  staffCookie = (await call('/api/login', { method: 'POST', body: { username: 'staff1', password: staffPassword } })).cookie;
  assert.strictEqual((await call('/api/products', { method: 'POST', cookie: staffCookie, body: {} })).status, 403);
  assert.strictEqual((await call('/api/users', { cookie: staffCookie })).status, 403);
});
test('TC05 add product and reject duplicate item code', async () => {
  const body = { sku: 'T1', name: 'Test item', cost: 2, price: 3, min_level: 5, max_level: 20 };
  assert.strictEqual((await call('/api/products', { method: 'POST', cookie: ownerCookie, body })).status, 200);
  assert.strictEqual((await call('/api/products', { method: 'POST', cookie: ownerCookie, body })).status, 400);
});
test('TC06 stock in and stock out update quantity', async () => {
  const move = (type, quantity) => call('/api/movements', { method: 'POST', cookie: staffCookie, body: { sku: 'T1', type, quantity } });
  assert.strictEqual((await move('IN', 10)).data.quantity, 10);
  assert.strictEqual((await move('SALE', 4)).data.quantity, 6);
});
test('TC07 stock cannot go below zero; bad quantity rejected', async () => {
  for (const quantity of [100, 0, -1, 1.5]) {
    const r = await call('/api/movements', { method: 'POST', cookie: staffCookie, body: { sku: 'T1', type: 'OUT', quantity } });
    assert.strictEqual(r.status, 400);
  }
});
test('TC08 reports: sales, fast/slow moving, stock value', async () => {
  for (const name of ['sales', 'velocity', 'value']) {
    const r = await call(`/api/reports/${name}`, { cookie: ownerCookie });
    assert.ok(r.data.length > 0, name);
  }
  const sales = (await call('/api/reports/sales', { cookie: ownerCookie })).data.find((x) => x.sku === 'T1');
  assert.strictEqual(sales.sales_rm, 12);
});
test('TC09 CSV export', async () => {
  const r = await call('/api/reports/value?format=csv', { cookie: ownerCookie });
  assert.match(r.data, /"sku","name"/);
});
test('TC10 IoT reading needs the device key', async () => {
  const body = { device: 'ESP32-1', kind: 'RFID', sku: 'T1' };
  assert.strictEqual((await call('/api/device/reading', { method: 'POST', body })).status, 401);
  const { key } = (await call('/api/device-key', { cookie: ownerCookie })).data;
  assert.strictEqual((await call('/api/device/reading', { method: 'POST', body, headers: { 'x-device-key': key } })).status, 200);
});
test('TC11 backup download and activity log', async () => {
  assert.strictEqual((await call('/api/backup', { cookie: ownerCookie })).status, 200);
  const log = (await call('/api/log', { cookie: ownerCookie })).data;
  assert.ok(log.some((x) => x.action === 'BACKUP'));
});
test('TC12 account is locked after 5 wrong attempts', async () => {
  let r;
  for (let i = 0; i < 6; i++) r = await call('/api/login', { method: 'POST', body: { username: 'staff1', password: 'wrong' } });
  assert.strictEqual(r.status, 429);
});
