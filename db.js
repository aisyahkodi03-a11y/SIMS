// SIMS database layer (SQL, using the SQLite built into Node.js)
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'sims.db'));
db.exec('PRAGMA foreign_keys = ON;');
db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));

// Passwords are stored only as salted hashes (Security Aspects 7.2)
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return salt.toString('hex') + ':' + crypto.scryptSync(password, salt, 64).toString('hex');
}
function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  const test = crypto.scryptSync(password, Buffer.from(salt, 'hex'), 64);
  return crypto.timingSafeEqual(test, Buffer.from(hash, 'hex'));
}

function log(user, action, detail = '') {
  db.prepare('INSERT INTO activity_log (username, action, detail) VALUES (?,?,?)')
    .run(user, action, String(detail).slice(0, 200));
}

// Key used by IoT devices (ESP32) to send readings; not written in the source code
function deviceKey() {
  let row = db.prepare("SELECT value FROM settings WHERE key='device_key'").get();
  if (!row) {
    row = { value: crypto.randomBytes(16).toString('hex') };
    db.prepare("INSERT INTO settings (key, value) VALUES ('device_key', ?)").run(row.value);
  }
  return row.value;
}

function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

// Made-up sample data for development and testing (no real SME data)
function loadSampleData() {
  if (db.prepare('SELECT COUNT(*) n FROM products').get().n) return false;
  transaction(() => {
    const sup = db.prepare('INSERT INTO suppliers (name, contact_person, phone, email, address) VALUES (?,?,?,?,?)');
    sup.run('Sample Supplier A', 'Contact A', '000-0000001', 'a@example.com', 'Sample address A');
    sup.run('Sample Supplier B', 'Contact B', '000-0000002', 'b@example.com', 'Sample address B');
    const prod = db.prepare('INSERT INTO products (sku, name, category, supplier_id, cost, price, quantity, min_level, max_level) VALUES (?,?,?,?,?,?,0,?,?)');
    const move = db.prepare("INSERT INTO movements (product_id, type, quantity, unit_price, note, username, created_at) VALUES (?,?,?,?,'Sample data','sample',datetime('now', ?))");
    const items = [
      // sku, name, category, supplier, cost, price, min, max, stock in, sold
      ['SKU001', 'Rice 5kg', 'Grocery', 1, 18, 23, 20, 100, 80, 55],
      ['SKU002', 'Cooking Oil 1kg', 'Grocery', 1, 6, 8, 30, 120, 60, 42],
      ['SKU003', 'Sugar 1kg', 'Grocery', 1, 2.4, 3.2, 25, 100, 40, 22],
      ['SKU004', 'Mineral Water 1.5L', 'Beverage', 2, 1, 1.8, 24, 96, 130, 6],
      ['SKU005', 'Instant Coffee 200g', 'Beverage', 2, 11, 15, 10, 50, 18, 2],
      ['SKU006', 'Notebook A4', 'Stationery', 2, 2, 3.5, 15, 80, 30, 0],
    ];
    for (const [sku, name, cat, s, cost, price, min, max, inn, sold] of items) {
      const id = prod.run(sku, name, cat, s, cost, price, min, max).lastInsertRowid;
      move.run(id, 'IN', inn, cost, '-25 days');
      for (let done = 0, day = 20; done < sold; day -= 3) {
        const q = Math.min(sold - done, Math.ceil(sold / 6));
        move.run(id, 'SALE', q, price, `-${day} days`);
        done += q;
      }
      db.prepare('UPDATE products SET quantity=? WHERE id=?').run(inn - sold, id);
    }
  });
  return true;
}

module.exports = { db, DATA_DIR, hashPassword, verifyPassword, log, deviceKey, transaction, loadSampleData };
