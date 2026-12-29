// SIMS front end
const main = document.querySelector('main');
const header = document.querySelector('header');
const nav = document.querySelector('nav');
let user = null;

// All values from the database are escaped before they go into HTML
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const rm = (n) => 'RM ' + Number(n).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const owner = () => user.role === 'owner';

function toast(msg, bad) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.className = ''), 3000);
}

async function api(url, method = 'GET', body) {
  const res = await fetch('/api/' + url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) {
    if (res.status === 401 && user) { user = null; start(); }
    throw new Error(data.error);
  }
  return data;
}

function onSubmit(form, fn) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await fn(Object.fromEntries(new FormData(form))); } catch (err) { toast(err.message, true); }
  });
}

function table(cols, rows, actions) {
  if (!rows.length) return '<div class="card"><span>No records yet.</span></div>';
  return `<div class="table"><table><thead><tr>${cols.map((c) => `<th>${c[1]}</th>`).join('')}${actions ? '<th></th>' : ''}</tr></thead><tbody>${rows.map((r, i) =>
    `<tr>${cols.map(([k, , f]) => `<td class="${k === 'status' ? esc(r[k]) : ''}">${esc(f ? f(r[k]) : r[k])}</td>`).join('')}${actions ? `<td>${actions.map((a) => `<button type="button" class="ghost" data-i="${i}" data-a="${a}">${a}</button>`).join('')}</td>` : ''}</tr>`).join('')}</tbody></table></div>`;
}

const field = (name, label, attrs = '', value = '') => `<label>${label}<input name="${name}" value="${esc(value)}" ${attrs}></label>`;
const options = (list, selected) => list.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(selected) ? 'selected' : ''}>${esc(l)}</option>`).join('');

const MOVE_COLS = [['date', 'Date'], ['sku', 'Code'], ['name', 'Product'], ['type', 'Type'], ['quantity', 'Qty'], ['username', 'By'], ['note', 'Note']];

const pages = {
  async dashboard() {
    const d = await api('dashboard');
    main.innerHTML = `<h1>Dashboard</h1>
      <div class="cards">
        ${[['Products', d.totalProducts], ['Stock value (cost)', rm(d.stockValue)], ['Stock alerts', d.alerts.length],
           ['Stock in today', d.today.stock_in], ['Stock out today', d.today.stock_out], ['Sales today', rm(d.today.sales)]]
          .map(([l, v]) => `<div class="card"><span>${l}</span><b>${esc(v)}</b></div>`).join('')}
      </div>
      <h2>Understock and overstock alerts</h2>
      ${table([['sku', 'Code'], ['name', 'Product'], ['quantity', 'Qty'], ['min_level', 'Min'], ['max_level', 'Max'], ['status', 'Status']], d.alerts)}
      <h2>Recent stock movements</h2>${table(MOVE_COLS, d.recent)}`;
  },

  async products(edit) {
    const [list, suppliers] = await Promise.all([api('products'), api('suppliers')]);
    const p = edit || {};
    main.innerHTML = `<h1>Products</h1>
      ${owner() ? `<form>
        ${field('sku', 'Item code (barcode/RFID)', 'required maxlength="40"', p.sku)}
        ${field('name', 'Name', 'required maxlength="100"', p.name)}
        ${field('category', 'Category', 'maxlength="50"', p.category)}
        <label>Supplier<select name="supplier_id">${options([['', 'None'], ...suppliers.map((s) => [s.id, s.name])], p.supplier_id)}</select></label>
        ${field('cost', 'Cost (RM)', 'type="number" step="0.01" min="0" required', p.cost)}
        ${field('price', 'Selling price (RM)', 'type="number" step="0.01" min="0" required', p.price)}
        ${field('min_level', 'Minimum level', 'type="number" min="0" required', p.min_level)}
        ${field('max_level', 'Maximum level', 'type="number" min="0" required', p.max_level)}
        <button>${edit ? 'Save changes' : 'Add product'}</button>
      </form>` : ''}
      <div class="row"><input id="search" placeholder="Search code, name or category"></div>
      <div id="list"></div>`;
    const draw = (q = '') => {
      const rows = list.filter((x) => `${x.sku} ${x.name} ${x.category}`.toLowerCase().includes(q.toLowerCase()));
      const box = document.getElementById('list');
      box.innerHTML = table([['sku', 'Code'], ['name', 'Name'], ['category', 'Category'], ['supplier', 'Supplier'], ['quantity', 'Qty'], ['cost', 'Cost', rm], ['price', 'Price', rm], ['status', 'Status']], rows, owner() && ['Edit', 'Archive']);
      box.onclick = (e) => act(e, rows, 'products', (row) => pages.products(row));
    };
    draw();
    document.getElementById('search').oninput = (e) => draw(e.target.value);
    if (owner()) onSubmit(main.querySelector('form'), async (data) => {
      await api(edit ? `products/${edit.id}` : 'products', edit ? 'PUT' : 'POST', data);
      toast('Product saved');
      await pages.products();
    });
  },

  async suppliers(edit) {
    const list = await api('suppliers');
    const s = edit || {};
    main.innerHTML = `<h1>Suppliers</h1>
      ${owner() ? `<form>
        ${field('name', 'Supplier name', 'required', s.name)}${field('contact_person', 'Contact person', '', s.contact_person)}
        ${field('phone', 'Phone', '', s.phone)}${field('email', 'Email', 'type="email"', s.email)}${field('address', 'Address', '', s.address)}
        <button>${edit ? 'Save changes' : 'Add supplier'}</button>
      </form>` : ''}
      <div id="list">${table([['name', 'Name'], ['contact_person', 'Contact'], ['phone', 'Phone'], ['email', 'Email'], ['address', 'Address']], list, owner() && ['Edit', 'Archive'])}</div>`;
    document.getElementById('list').onclick = (e) => act(e, list, 'suppliers', (row) => pages.suppliers(row));
    if (owner()) onSubmit(main.querySelector('form'), async (data) => {
      await api(edit ? `suppliers/${edit.id}` : 'suppliers', edit ? 'PUT' : 'POST', data);
      toast('Supplier saved');
      await pages.suppliers();
    });
  },

  async stock() {
    const [list, recent] = await Promise.all([api('products'), api('movements')]);
    main.innerHTML = `<h1>Stock in / Stock out</h1>
      <form>
        <label>Item code (scan barcode or type)<input name="sku" list="codes" required autocomplete="off" autofocus></label>
        <datalist id="codes">${list.map((p) => `<option value="${esc(p.sku)}">${esc(p.name)} (${p.quantity})</option>`).join('')}</datalist>
        <label>Movement<select name="type">${options([['IN', 'Stock in'], ['SALE', 'Stock out - sale'], ['OUT', 'Stock out - damaged / other']])}</select></label>
        ${field('quantity', 'Quantity', 'type="number" min="1" required', 1)}
        ${field('note', 'Note', 'maxlength="200"')}
        <button>Record</button>
      </form>
      <h2>History (latest 50)</h2>${table(MOVE_COLS, recent)}`;
    onSubmit(main.querySelector('form'), async (data) => {
      const r = await api('movements', 'POST', data);
      toast(`Recorded. ${r.name}: ${r.quantity} in stock`);
      await pages.stock();
    });
  },

  async reports() {
    const kinds = {
      sales: ['Sales', [['date', 'Date'], ['sku', 'Code'], ['name', 'Product'], ['units', 'Units'], ['sales_rm', 'Sales', rm]]],
      velocity: ['Fast and slow-moving items', [['sku', 'Code'], ['name', 'Product'], ['units_sold', 'Sold'], ['per_day', 'Per day'], ['movement', 'Movement'], ['in_stock', 'In stock']]],
      value: ['Stock value (current)', [['sku', 'Code'], ['name', 'Product'], ['quantity', 'Qty'], ['cost', 'Cost', rm], ['value_at_cost', 'Value at cost', rm], ['value_at_price', 'Value at price', rm]]],
    };
    const day = (ago) => new Date(Date.now() + 8 * 3600e3 - ago * 86400e3).toISOString().slice(0, 10);
    main.innerHTML = `<h1>Reports</h1>
      <form>
        <label>Report<select name="kind">${options(Object.entries(kinds).map(([k, v]) => [k, v[0]]))}</select></label>
        ${field('from', 'From', 'type="date"', day(29))}${field('to', 'To', 'type="date"', day(0))}
        <button>Show</button>
      </form>
      <div class="row"><a class="btn ghost" id="csv">Export CSV</a></div><div id="out"></div>`;
    const form = main.querySelector('form');
    const show = async ({ kind, from, to }) => {
      const q = `from=${from}&to=${to}`;
      const rows = await api(`reports/${kind}?${q}`);
      const total = kind === 'sales' ? ['Total sales', rows.reduce((t, r) => t + r.sales_rm, 0)]
        : kind === 'value' ? ['Total value at cost', rows.reduce((t, r) => t + r.value_at_cost, 0)] : null;
      document.getElementById('out').innerHTML = (total ? `<div class="card"><span>${total[0]}</span><b>${rm(total[1])}</b></div><br>` : '') + table(kinds[kind][1], rows);
      document.getElementById('csv').href = `/api/reports/${kind}?${q}&format=csv`;
    };
    onSubmit(form, show);
    await show(Object.fromEntries(new FormData(form)));
  },

  async devices() {
    const [rows, key] = await Promise.all([api('readings'), owner() ? api('device-key') : null]);
    main.innerHTML = `<h1>Tracking devices (RFID / RTLS / WSN)</h1>
      <p><small>Latest readings sent by ESP32 devices or by the simulator.</small></p>
      ${key ? `<div class="card"><span>Device key (keep private)</span><br><code>${esc(key.key)}</code></div><br>` : ''}
      <div class="row"><button id="refresh">Refresh</button></div>
      ${table([['date', 'Date'], ['device', 'Device'], ['kind', 'Type'], ['sku', 'Code'], ['name', 'Product'], ['location', 'Location'], ['temperature', 'Temp °C'], ['humidity', 'Humidity %']], rows)}`;
    document.getElementById('refresh').onclick = () => pages.devices();
  },

  async admin() {
    const [users, logs] = await Promise.all([api('users'), api('log')]);
    main.innerHTML = `<h1>Users and security</h1>
      <form>
        ${field('username', 'Username', 'required maxlength="30" autocomplete="off"')}
        ${field('password', 'Temporary password (8+)', 'type="password" minlength="8" required autocomplete="new-password"')}
        <label>Role<select name="role">${options([['staff', 'Staff'], ['owner', 'Owner']])}</select></label>
        <button>Add user</button>
      </form>
      <div id="list">${table([['username', 'Username'], ['role', 'Role'], ['active', 'Active', (v) => (v ? 'Yes' : 'No')]], users, ['Enable / disable'])}</div>
      <h2>Backup</h2><a class="btn" href="/api/backup">Download database backup</a>
      <h2>Activity log (latest 100)</h2>${table([['date', 'Date'], ['username', 'User'], ['action', 'Action'], ['detail', 'Detail']], logs)}`;
    onSubmit(main.querySelector('form'), async (data) => {
      await api('users', 'POST', data);
      toast('User added');
      await pages.admin();
    });
    document.getElementById('list').onclick = async (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const u = users[b.dataset.i];
      try { await api(`users/${u.id}`, 'PUT', { active: !u.active }); await pages.admin(); } catch (err) { toast(err.message, true); }
    };
  },
};

async function act(e, rows, resource, edit) {
  const b = e.target.closest('button');
  if (!b) return;
  const row = rows[b.dataset.i];
  if (b.dataset.a === 'Edit') { await edit(row); return window.scrollTo(0, 0); }
  if (!confirm(`Archive "${row.name}"?`)) return;
  try { await api(`${resource}/${row.id}`, 'DELETE'); toast('Archived'); await pages[resource](); }
  catch (err) { toast(err.message, true); }
}

async function route() {
  if (!user) return;
  let page = location.hash.slice(1) || 'dashboard';
  if (!pages[page] || (page === 'admin' && !owner())) page = 'dashboard';
  nav.querySelectorAll('a').forEach((a) => a.classList.toggle('on', a.hash === '#' + page));
  try { await pages[page](); } catch (err) { toast(err.message, true); }
}

async function start() {
  const s = await api('session');
  user = s.user;
  header.hidden = !user;
  if (user) {
    const links = [['dashboard', 'Dashboard'], ['products', 'Products'], ['suppliers', 'Suppliers'], ['stock', 'Stock'], ['reports', 'Reports'], ['devices', 'Devices']];
    if (owner()) links.push(['admin', 'Users']);
    nav.innerHTML = links.map(([h, l]) => `<a href="#${h}">${l}</a>`).join('');
    return route();
  }
  main.innerHTML = `<div class="auth"><h1>Smart Inventory Management System</h1>
    <p><small>${s.needsSetup ? 'First time setup: create the owner account.' : 'Log in to continue.'}</small></p>
    <form>
      ${field('username', 'Username', 'required maxlength="30" autocomplete="username"')}
      ${field('password', 'Password', 'type="password" required autocomplete="current-password"' + (s.needsSetup ? ' minlength="8"' : ''))}
      ${s.needsSetup ? '<label><span><input type="checkbox" name="sample" checked> Load sample data</span></label>' : ''}
      <button>${s.needsSetup ? 'Create account' : 'Log in'}</button>
    </form></div>`;
  onSubmit(main.querySelector('form'), async (data) => {
    await api(s.needsSetup ? 'setup' : 'login', 'POST', data);
    location.hash = 'dashboard';
    await start();
  });
}

document.getElementById('logout').onclick = async () => { await api('logout', 'POST'); user = null; location.hash = ''; start(); };
window.addEventListener('hashchange', route);
start();
