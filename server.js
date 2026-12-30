// Smart Inventory Management System (SIMS) - web server and API
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, DATA_DIR, hashPassword, verifyPassword, log, deviceKey, transaction, loadSampleData } = require('./db');

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const SECURE = process.env.HTTPS === '1'; // set when served over HTTPS
const TZ = '+8 hours'; // dates are stored in UTC and shown in Malaysia time
const sessions = new Map(); // token -> {userId, expires}
const failures = new Map(); // username -> {count, until}
const SESSION_MS = 8 * 60 * 60 * 1000;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (message, status = 400) => { throw new HttpError(status, message); };

// ---------- input validation ----------
function text(v, label, { required = false, max = 100 } = {}) {
  const s = String(v ?? '').trim();
  if (required && !s) fail(`${label} is required`);
  if (s.length > max) fail(`${label} is too long`);
  return s;
}
function number(v, label, { int = false, min = 0 } = {}) {
  const n = Number(v);
  if (v === '' || v == null || !Number.isFinite(n) || n < min || n > 1e9 || (int && !Number.isInteger(n)))
    fail(`${label} must be a ${int ? 'whole ' : ''}number, at least ${min}`);
  return n;
}
function password(v) {
  const s = String(v ?? '');
  if (s.length < 8 || s.length > 100) fail('Password must be at least 8 characters');
  return s;
}

// ---------- queries ----------
const products = () => db.prepare(`
  SELECT p.*, s.name AS supplier,
    CASE WHEN p.quantity <= p.min_level THEN 'Low'
         WHEN p.max_level > 0 AND p.quantity > p.max_level THEN 'Over'
         ELSE 'OK' END AS status
  FROM products p LEFT JOIN suppliers s ON s.id = p.supplier_id
  WHERE p.active = 1 ORDER BY p.name`).all();

const movements = (limit) => db.prepare(`
  SELECT datetime(m.created_at, '${TZ}') AS date, p.sku, p.name, m.type, m.quantity, m.unit_price, m.username, m.note
  FROM movements m JOIN products p ON p.id = m.product_id
  ORDER BY m.created_at DESC, m.id DESC LIMIT ?`).all(limit);

function report(name, q) {
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  const from = q.get('from') || new Date(Date.now() - 29 * 86400e3 + 8 * 3600e3).toISOString().slice(0, 10);
  const to = q.get('to') || today;
  if (![from, to].every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)) || from > to) fail('Invalid date range');
  const inRange = `date(m.created_at, '${TZ}') BETWEEN ? AND ?`;
  if (name === 'sales') {
    return db.prepare(`
      SELECT date(m.created_at,'${TZ}') AS date, p.sku, p.name, SUM(m.quantity) AS units,
        ROUND(SUM(m.quantity*m.unit_price),2) AS sales_rm
      FROM movements m JOIN products p ON p.id=m.product_id
      WHERE m.type='SALE' AND ${inRange}
      GROUP BY 1, p.id ORDER BY 1 DESC, p.name`).all(from, to);
  }
  if (name === 'velocity') { // fast and slow-moving items
    const days = (Date.parse(to) - Date.parse(from)) / 86400e3 + 1;
    const rows = db.prepare(`
      SELECT p.sku, p.name, p.quantity AS in_stock, COALESCE(SUM(m.quantity),0) AS units_sold
      FROM products p LEFT JOIN movements m
        ON m.product_id=p.id AND m.type='SALE' AND ${inRange}
      WHERE p.active=1 GROUP BY p.id ORDER BY units_sold DESC, p.name`).all(from, to);
    // Fast = sells 1 unit a day or more on average
    return rows.map((r) => ({ ...r, per_day: +(r.units_sold / days).toFixed(2),
      movement: r.units_sold / days >= 1 ? 'Fast' : r.units_sold ? 'Slow' : 'No sales' }));
  }
  if (name === 'value') {
    return db.prepare(`
      SELECT sku, name, quantity, cost, ROUND(quantity*cost,2) AS value_at_cost,
        ROUND(quantity*price,2) AS value_at_price
      FROM products WHERE active=1 ORDER BY value_at_cost DESC`).all();
  }
  if (name === 'movements') return movements(100000);
  fail('Unknown report', 404);
}

function toCsv(rows) {
  if (!rows.length) return 'No data\r\n';
  const cell = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheet formula injection
    return `"${s.replace(/"/g, '""')}"`;
  };
  const keys = Object.keys(rows[0]);
  return [keys, ...rows.map((r) => keys.map((k) => r[k]))].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

// ---------- routes: [method, path, access, handler] ; access: public | user | owner ----------
const routes = [
  ['GET', /^\/api\/session$/, 'public', ({ user }) => ({
    user: user && { username: user.username, role: user.role },
    needsSetup: !db.prepare('SELECT COUNT(*) n FROM users').get().n,
  })],
  ['POST', /^\/api\/setup$/, 'public', ({ body, res }) => {
    if (db.prepare('SELECT COUNT(*) n FROM users').get().n) fail('Setup already done', 403);
    const username = text(body.username, 'Username', { required: true, max: 30 });
    const hash = hashPassword(password(body.password));
    const id = db.prepare("INSERT INTO users (username,password_hash,role) VALUES (?,?,'owner')").run(username, hash).lastInsertRowid;
    if (body.sample) loadSampleData();
    log(username, 'SETUP', 'Owner account created');
    startSession(res, id);
    return { ok: true };
  }],
  ['POST', /^\/api\/login$/, 'public', ({ body, res }) => {
    const username = text(body.username, 'Username', { required: true, max: 30 });
    const key = username.toLowerCase();
    const f = failures.get(key);
    if (f && f.count >= 5 && f.until > Date.now()) fail('Too many attempts. Try again in 5 minutes.', 429);
    const user = db.prepare('SELECT * FROM users WHERE username=? AND active=1').get(username);
    if (!user || !verifyPassword(String(body.password ?? '').slice(0, 100), user.password_hash)) {
      failures.set(key, { count: (f && f.until > Date.now() ? f.count : 0) + 1, until: Date.now() + 5 * 60e3 });
      log(username, 'LOGIN_FAILED');
      fail('Wrong username or password', 401);
    }
    failures.delete(key);
    log(user.username, 'LOGIN');
    startSession(res, user.id);
    return { ok: true };
  }],
  ['POST', /^\/api\/logout$/, 'user', ({ token, user, res }) => {
    sessions.delete(token);
    res.setHeader('Set-Cookie', 'sid=; Path=/; Max-Age=0');
    log(user.username, 'LOGOUT');
    return { ok: true };
  }],

  ['GET', /^\/api\/dashboard$/, 'user', () => {
    const list = products();
    const today = db.prepare(`SELECT
        COALESCE(SUM(CASE WHEN type='IN' THEN quantity END),0) AS stock_in,
        COALESCE(SUM(CASE WHEN type<>'IN' THEN quantity END),0) AS stock_out,
        ROUND(COALESCE(SUM(CASE WHEN type='SALE' THEN quantity*unit_price END),0),2) AS sales
      FROM movements WHERE date(created_at,'${TZ}') = date('now','${TZ}')`).get();
    return {
      totalProducts: list.length,
      stockValue: list.reduce((t, p) => t + p.quantity * p.cost, 0),
      alerts: list.filter((p) => p.status !== 'OK'),
      today,
      sales14: db.prepare(`
        WITH RECURSIVE d(n) AS (SELECT 13 UNION ALL SELECT n-1 FROM d WHERE n>0)
        SELECT date('now','${TZ}','-'||d.n||' days') AS day,
          ROUND(COALESCE((SELECT SUM(quantity*unit_price) FROM movements
            WHERE type='SALE' AND date(created_at,'${TZ}') = date('now','${TZ}','-'||d.n||' days')),0),2) AS sales
        FROM d`).all(),
      top: db.prepare(`
        SELECT p.name, SUM(m.quantity) AS units FROM movements m JOIN products p ON p.id=m.product_id
        WHERE m.type='SALE' AND p.active=1 AND date(m.created_at,'${TZ}') >= date('now','${TZ}','-29 days')
        GROUP BY p.id ORDER BY units DESC, p.name LIMIT 5`).all(),
      statusCount: ['OK', 'Low', 'Over'].map((s) => ({ status: s, count: list.filter((p) => p.status === s).length })),
      recent: movements(8),
    };
  }],

  ['GET', /^\/api\/products$/, 'user', () => products()],
  ['POST', /^\/api\/products$/, 'owner', (ctx) => saveProduct(ctx)],
  ['PUT', /^\/api\/products\/(\d+)$/, 'owner', (ctx) => saveProduct(ctx)],
  ['DELETE', /^\/api\/products\/(\d+)$/, 'owner', ({ params, user }) => {
    // Archive instead of delete, so stock history is kept
    db.prepare('UPDATE products SET active=0 WHERE id=?').run(params[0]);
    log(user.username, 'PRODUCT_ARCHIVE', params[0]);
    return { ok: true };
  }],

  ['GET', /^\/api\/suppliers$/, 'user', () => db.prepare('SELECT * FROM suppliers WHERE active=1 ORDER BY name').all()],
  ['POST', /^\/api\/suppliers$/, 'owner', (ctx) => saveSupplier(ctx)],
  ['PUT', /^\/api\/suppliers\/(\d+)$/, 'owner', (ctx) => saveSupplier(ctx)],
  ['DELETE', /^\/api\/suppliers\/(\d+)$/, 'owner', ({ params, user }) => {
    db.prepare('UPDATE suppliers SET active=0 WHERE id=?').run(params[0]);
    log(user.username, 'SUPPLIER_ARCHIVE', params[0]);
    return { ok: true };
  }],

  ['GET', /^\/api\/movements$/, 'user', () => movements(50)],
  ['POST', /^\/api\/movements$/, 'user', ({ body, user }) => {
    const sku = text(body.sku, 'Item code', { required: true, max: 40 });
    const type = body.type;
    if (!['IN', 'SALE', 'OUT'].includes(type)) fail('Invalid movement type');
    const qty = number(body.quantity, 'Quantity', { int: true, min: 1 });
    const note = text(body.note, 'Note', { max: 200 });
    return transaction(() => {
      const p = db.prepare('SELECT * FROM products WHERE sku=? AND active=1').get(sku);
      if (!p) fail(`No product with item code "${sku}"`, 404);
      const newQty = p.quantity + (type === 'IN' ? qty : -qty);
      if (newQty < 0) fail(`Not enough stock. Only ${p.quantity} left.`);
      db.prepare('INSERT INTO movements (product_id,type,quantity,unit_price,note,username) VALUES (?,?,?,?,?,?)')
        .run(p.id, type, qty, type === 'SALE' ? p.price : p.cost, note, user.username);
      db.prepare('UPDATE products SET quantity=? WHERE id=?').run(newQty, p.id);
      log(user.username, `STOCK_${type}`, `${p.sku} x${qty}`);
      return { name: p.name, quantity: newQty };
    });
  }],

  ['GET', /^\/api\/reports\/(\w+)$/, 'user', ({ params, query, res, user }) => {
    const rows = report(params[0], query);
    if (query.get('format') !== 'csv') return rows;
    log(user.username, 'EXPORT_CSV', params[0]);
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="sims-${params[0]}.csv"`,
    });
    res.end('\ufeff' + toCsv(rows));
  }],

  // IoT: ESP32 (RFID / RTLS / WSN) sends readings with the device key
  ['POST', /^\/api\/device\/reading$/, 'public', ({ body, req }) => {
    const sent = Buffer.from(String(req.headers['x-device-key'] ?? ''));
    const real = Buffer.from(deviceKey());
    if (sent.length !== real.length || !crypto.timingSafeEqual(sent, real)) fail('Invalid device key', 401);
    if (!['RFID', 'RTLS', 'WSN'].includes(body.kind)) fail('Invalid reading type');
    const optional = (v, label) => (v == null ? null : number(v, label, { min: -100 }));
    db.prepare('INSERT INTO readings (device,kind,sku,location,temperature,humidity) VALUES (?,?,?,?,?,?)').run(
      text(body.device, 'Device', { required: true, max: 40 }), body.kind,
      text(body.sku, 'Item code', { max: 40 }), text(body.location, 'Location', { max: 60 }),
      optional(body.temperature, 'Temperature'), optional(body.humidity, 'Humidity'));
    return { ok: true };
  }],
  ['GET', /^\/api\/readings$/, 'user', () => db.prepare(`
    SELECT datetime(r.created_at,'${TZ}') AS date, r.device, r.kind, r.sku, p.name, r.location, r.temperature, r.humidity
    FROM readings r LEFT JOIN products p ON p.sku=r.sku ORDER BY r.id DESC LIMIT 50`).all()],

  ['GET', /^\/api\/users$/, 'owner', () => db.prepare('SELECT id,username,role,active FROM users ORDER BY username').all()],
  ['POST', /^\/api\/users$/, 'owner', ({ body, user }) => {
    const username = text(body.username, 'Username', { required: true, max: 30 });
    if (!['owner', 'staff'].includes(body.role)) fail('Invalid role');
    db.prepare('INSERT INTO users (username,password_hash,role) VALUES (?,?,?)').run(username, hashPassword(password(body.password)), body.role);
    log(user.username, 'USER_ADD', `${username} (${body.role})`);
    return { ok: true };
  }],
  ['PUT', /^\/api\/users\/(\d+)$/, 'owner', ({ params, body, user }) => {
    const id = Number(params[0]);
    if (id === user.id) fail('You cannot disable your own account');
    db.prepare('UPDATE users SET active=? WHERE id=?').run(body.active ? 1 : 0, id);
    log(user.username, body.active ? 'USER_ENABLE' : 'USER_DISABLE', id);
    return { ok: true };
  }],
  ['GET', /^\/api\/log$/, 'owner', () => db.prepare(
    `SELECT datetime(created_at,'${TZ}') AS date, username, action, detail FROM activity_log ORDER BY id DESC LIMIT 100`).all()],
  ['GET', /^\/api\/device-key$/, 'owner', () => ({ key: deviceKey() })],
  ['GET', /^\/api\/backup$/, 'owner', ({ res, user }) => {
    const file = path.join(DATA_DIR, `backup-${Date.now()}.db`);
    db.prepare('VACUUM INTO ?').run(file);
    log(user.username, 'BACKUP');
    const data = fs.readFileSync(file);
    fs.unlinkSync(file);
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="sims-backup.db"' });
    res.end(data);
  }],
];

function saveProduct({ body, params, user }) {
  const values = [
    text(body.sku, 'Item code', { required: true, max: 40 }),
    text(body.name, 'Name', { required: true }),
    text(body.category, 'Category', { max: 50 }),
    body.supplier_id ? number(body.supplier_id, 'Supplier', { int: true, min: 1 }) : null,
    number(body.cost, 'Cost'), number(body.price, 'Price'),
    number(body.min_level, 'Minimum level', { int: true }),
    number(body.max_level, 'Maximum level', { int: true }),
  ];
  // Quantity changes only through stock in / stock out, so there is always a record
  if (params[0]) {
    db.prepare('UPDATE products SET sku=?,name=?,category=?,supplier_id=?,cost=?,price=?,min_level=?,max_level=? WHERE id=?').run(...values, params[0]);
  } else {
    db.prepare('INSERT INTO products (sku,name,category,supplier_id,cost,price,min_level,max_level) VALUES (?,?,?,?,?,?,?,?)').run(...values);
  }
  log(user.username, 'PRODUCT_SAVE', values[0]);
  return { ok: true };
}

function saveSupplier({ body, params, user }) {
  const values = [
    text(body.name, 'Name', { required: true }), text(body.contact_person, 'Contact person'),
    text(body.phone, 'Phone', { max: 30 }), text(body.email, 'Email'), text(body.address, 'Address', { max: 200 }),
  ];
  if (params[0]) db.prepare('UPDATE suppliers SET name=?,contact_person=?,phone=?,email=?,address=? WHERE id=?').run(...values, params[0]);
  else db.prepare('INSERT INTO suppliers (name,contact_person,phone,email,address) VALUES (?,?,?,?,?)').run(...values);
  log(user.username, 'SUPPLIER_SAVE', values[0]);
  return { ok: true };
}

// ---------- server ----------
function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { userId, expires: Date.now() + SESSION_MS });
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}${SECURE ? '; Secure' : ''}`);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 10000) { reject(new HttpError(413, 'Request too large')); req.destroy(); }
    });
    req.on('end', () => {
      try { const o = JSON.parse(data || '{}'); resolve(o && typeof o === 'object' ? o : {}); }
      catch { reject(new HttpError(400, 'Invalid JSON')); }
    });
  });
}

const FILES = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] };

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'self'");
  res.setHeader('Cache-Control', 'no-store');
  const send = (status, obj) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(obj));
  };
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && FILES[url.pathname]) {
      const [file, type] = FILES[url.pathname];
      res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` });
      return res.end(fs.readFileSync(path.join(__dirname, 'public', file)));
    }
    for (const [method, pattern, access, handler] of routes) {
      const match = url.pathname.match(pattern);
      if (!match || method !== req.method) continue;
      const token = /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.cookie || '')?.[1];
      const s = sessions.get(token);
      const user = s && s.expires > Date.now()
        ? db.prepare('SELECT id,username,role FROM users WHERE id=? AND active=1').get(s.userId) : null;
      if (access !== 'public' && !user) fail('Please log in', 401);
      if (access === 'owner' && user.role !== 'owner') fail('Owner access only', 403);
      const body = ['POST', 'PUT'].includes(method) ? await readBody(req) : {};
      const result = handler({ req, res, body, user, token, params: match.slice(1), query: url.searchParams });
      if (!res.writableEnded) send(200, result);
      return;
    }
    send(404, { error: 'Not found' });
  } catch (e) {
    if (e instanceof HttpError) return send(e.status, { error: e.message });
    if (/UNIQUE constraint/.test(e.message)) return send(400, { error: 'That item code or username already exists' });
    if (/FOREIGN KEY/.test(e.message)) return send(400, { error: 'Supplier not found' });
    console.error(e);
    send(500, { error: 'Server error' });
  }
});

// For hosting without a persistent disk: recreate the owner account on start-up
// from environment variables, so no password is written in the source code
function createOwnerFromEnv() {
  const { OWNER_USERNAME, OWNER_PASSWORD, SAMPLE_DATA } = process.env;
  if (!OWNER_USERNAME && !OWNER_PASSWORD) return;
  if (!db.prepare('SELECT COUNT(*) n FROM users').get().n) {
    const username = text(OWNER_USERNAME, 'OWNER_USERNAME', { required: true, max: 30 });
    db.prepare("INSERT INTO users (username,password_hash,role) VALUES (?,?,'owner')")
      .run(username, hashPassword(password(OWNER_PASSWORD)));
    log(username, 'SETUP', 'Owner created from environment variables');
  }
  if (SAMPLE_DATA === '1') loadSampleData();
}
createOwnerFromEnv();

if (require.main === module) {
  server.listen(PORT, HOST, () => console.log(`SIMS running at http://localhost:${PORT}`));
}
module.exports = server;
