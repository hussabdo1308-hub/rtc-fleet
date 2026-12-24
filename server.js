import http from 'node:http';
import { createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scrypt = promisify(scryptCb);
const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const SB_URL = process.env.SUPABASE_URL || '';
const SB_KEY = process.env.SUPABASE_SERVICE_KEY || '';
const SECRET = process.env.SESSION_SECRET || '';
const SESSION_MS = 1000 * 60 * 60 * 12;

const ROLES = ['admin', 'manager', 'accountant', 'staff'];
const WRITE_BOOKINGS = ['admin', 'manager', 'staff'];

const CAR_TABLES = {
  car_runs: { cols: ['run_date','run_time','source','rkind','company','customer','from_place','to_place','price','km'], order: 'run_date.desc' },
  car_costs: { cols: ['cost_date','category','amount','note'], order: 'cost_date.desc' },
  car_debts: { cols: ['name','kind','monthly','count','total','due_day','note'], order: 'created_at.asc' },
  car_payments: { cols: ['debt_id','pay_date','amount','note'], order: 'pay_date.desc' },
};
const REC_COLS = ['trips', 'vehicles', 'drivers', 'invoices', 'ledger', 'costs', 'carruns', 'carcosts', 'cardebts', 'carpays', 'carcfg'];
const REC_ADMIN = ['ledger', 'costs', 'carruns', 'carcosts', 'cardebts', 'carpays', 'carcfg'];
const REC_WRITE_ROLES = ['admin', 'manager', 'staff'];
const NUMERIC = new Set(['price','km','amount','monthly','count','total','due_day']);

async function getConfig() {
  const rows = await sb('GET', 'car_config', { query: '?id=eq.main&select=*' });
  return rows[0] || { id: 'main', expense: 0, target: 60000, base_date: '2026-11-30' };
}

async function insertChunks(table, rows) {
  for (let i = 0; i < rows.length; i += 200) {
    await sb('POST', table, { body: rows.slice(i, i + 200), prefer: 'return=minimal' });
  }
  return rows.length;
}

async function importCar(d) {
  const runs = (d.runs || []).map((r) => ({ ...r }));
  const costs = (d.costs || []).map((c) => ({ ...c }));
  const runCount = await insertChunks('car_runs', runs);
  const costCount = await insertChunks('car_costs', costs);
  const idMap = {};
  for (const debt of d.debts || []) {
    const row = {
      name: debt.name, kind: debt.kind || 'installment', monthly: debt.monthly || 0,
      count: debt.count || 0, total: debt.total || 0, due_day: debt.due_day || null, note: debt.note || null,
    };
    const rows = await sb('POST', 'car_debts', { body: row, prefer: 'return=representation' });
    idMap[debt.old_id] = rows[0].id;
  }
  const pays = (d.payments || []).map((p) => ({
    debt_id: idMap[p.debt_old_id], pay_date: p.pay_date, amount: p.amount || 0, note: p.note || null,
  })).filter((p) => p.debt_id);
  const payCount = await insertChunks('car_payments', pays);
  return { runs: runCount, costs: costCount, debts: Object.keys(idMap).length, payments: payCount };
}

async function carSummary(year) {
  const y = String(year);
  const [runs, costs, pays, cfg] = await Promise.all([
    sb('GET', 'car_runs', { query: '?select=run_date,price' }),
    sb('GET', 'car_costs', { query: '?select=cost_date,category,amount' }),
    sb('GET', 'car_payments', { query: '?select=pay_date,amount' }),
    getConfig(),
  ]);
  const sum = (arr, f) => arr.reduce((s, x) => s + Number(f(x) || 0), 0);
  const months = [];
  for (let i = 1; i <= 12; i++) {
    const m = `${y}-${String(i).padStart(2, '0')}`;
    const rs = runs.filter((r) => String(r.run_date).startsWith(m));
    const cs = costs.filter((c) => String(c.cost_date).startsWith(m));
    const rev = sum(rs, (r) => r.price);
    const fuel = sum(cs.filter((c) => c.category === 'بنزين'), (c) => c.amount);
    const other = sum(cs.filter((c) => c.category !== 'بنزين' && c.category !== 'صيانة'), (c) => c.amount);
    const maint = sum(cs.filter((c) => c.category === 'صيانة'), (c) => c.amount);
    months.push({ month: m, runs: rs.length, rev, fuel, other, net: rev - fuel - other, maint });
  }
  const totals = {
    rev: sum(months, (x) => x.rev), fuel: sum(months, (x) => x.fuel),
    other: sum(months, (x) => x.other), net: sum(months, (x) => x.net),
  };
  const base = String(cfg.base_date || '2026-11-30');
  const maintNew = sum(costs.filter((c) => c.category === 'صيانة' && String(c.cost_date) > base), (c) => c.amount);
  const paidNew = sum(pays.filter((p) => String(p.pay_date) > base), (p) => p.amount);
  const expense = Number(cfg.expense || 0);
  const red = expense + maintNew + paidNew;
  return { year: y, months, totals, expense, maintNew, paidNew, red, green: totals.net - red, config: cfg };
}

if (!SB_URL || !SB_KEY || !SECRET) {
  console.warn('تنبيه: لازم تضبط SUPABASE_URL و SUPABASE_SERVICE_KEY و SESSION_SECRET في إعدادات Render');
}

// ---------- Supabase ----------
async function sb(method, table, { query = '', body, prefer } = {}) {
  const headers = { apikey: SB_KEY, 'Content-Type': 'application/json' };
  if (SB_KEY.startsWith('eyJ')) headers.Authorization = `Bearer ${SB_KEY}`;
  if (prefer) headers.Prefer = prefer;
  const res = await fetch(`${SB_URL}/rest/v1/${table}${query}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Supabase ${res.status}: ${text}`);
  return text ? JSON.parse(text) : null;
}

// ---------- Passwords ----------
async function hashPassword(pw) {
  const salt = randomBytes(16).toString('hex');
  const key = await scrypt(pw, salt, 64);
  return `scrypt$${salt}$${key.toString('hex')}`;
}

async function verifyPassword(pw, stored) {
  const [, salt, hex] = stored.split('$');
  const key = await scrypt(pw, salt, 64);
  const ref = Buffer.from(hex, 'hex');
  return ref.length === key.length && timingSafeEqual(ref, key);
}

function newPassword() {
  return randomBytes(9).toString('base64url');
}

// ---------- Sessions (signed cookie) ----------
function sign(obj) {
  const p = Buffer.from(JSON.stringify(obj)).toString('base64url');
  const s = createHmac('sha256', SECRET).update(p).digest('base64url');
  return `${p}.${s}`;
}

function unsign(tok) {
  if (!tok || !SECRET) return null;
  const [p, s] = tok.split('.');
  if (!p || !s) return null;
  const expected = createHmac('sha256', SECRET).update(p).digest('base64url');
  if (expected.length !== s.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(s))) return null;
  const obj = JSON.parse(Buffer.from(p, 'base64url').toString());
  return obj.exp > Date.now() ? obj : null;
}

function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

// ---------- HTTP helpers ----------
function send(res, status, data, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 1e6) throw new Error('الطلب كبير أوي');
  }
  return data ? JSON.parse(data) : {};
}

async function currentUser(req) {
  const sess = unsign(readCookie(req, 'rtc_session'));
  if (!sess) return null;
  const rows = await sb('GET', 'app_users', { query: `?id=eq.${sess.id}&select=id,username,full_name,role,active` });
  const u = rows[0];
  return u && u.active ? u : null;
}

// ---------- Bootstrap first admin ----------
async function bootstrap() {
  const count = await sb('GET', 'app_users', { query: '?select=id' });
  if (count.length) return;
  const u = process.env.BOOTSTRAP_ADMIN_USER;
  const p = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  if (!u || !p) {
    console.warn('مفيش مستخدمين. ضيف BOOTSTRAP_ADMIN_USER و BOOTSTRAP_ADMIN_PASSWORD عشان يتعمل الأدمن الأول');
    return;
  }
  await sb('POST', 'app_users', {
    body: { username: u, full_name: 'الأدمن', role: 'admin', password_hash: await hashPassword(p) },
    prefer: 'return=minimal',
  });
  console.log('اتعمل الأدمن الأول:', u);
}

// ---------- Routes ----------
async function handleApi(req, res, url) {
  const method = req.method;
  const p = url.pathname;

  if (method === 'POST' && p === '/api/login') {
    const { username, password } = await readBody(req);
    // Usernames match without regard to letter case or stray spaces (phones capitalise and autocomplete adds spaces).
    const want = String(username || '').trim().toLowerCase();
    const safe = /^[a-z0-9._@-]{1,60}$/.test(want) ? want : '';
    const rows = safe ? await sb('GET', 'app_users', { query: `?username=ilike.${encodeURIComponent(safe)}&select=*` }) : [];
    const u = rows.find((r) => String(r.username || '').trim().toLowerCase() === want);
    if (!u || !u.active || !(await verifyPassword(password || '', u.password_hash))) {
      return send(res, 401, { error: 'اليوزر أو الباسورد غلط' });
    }
    const tok = sign({ id: u.id, exp: Date.now() + SESSION_MS });
    return send(res, 200, { ok: true }, {
      'Set-Cookie': `rtc_session=${tok}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_MS / 1000}`,
    });
  }

  if (method === 'POST' && p === '/api/logout') {
    return send(res, 200, { ok: true }, { 'Set-Cookie': 'rtc_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0' });
  }

  const me = await currentUser(req);
  if (!me) return send(res, 401, { error: 'لازم تسجل دخول' });

  if (method === 'GET' && p === '/api/me') return send(res, 200, me);

  // Bookings
  if (p === '/api/bookings') {
    if (method === 'GET') {
      const rows = await sb('GET', 'bookings', { query: '?select=*&order=booking_date.desc.nullslast,created_at.desc&limit=300' });
      return send(res, 200, rows);
    }
    if (method === 'POST') {
      if (!WRITE_BOOKINGS.includes(me.role)) return send(res, 403, { error: 'مش مسموحلك تضيف حجوزات' });
      const b = await readBody(req);
      const row = {
        kind: b.kind || 'transfer',
        customer: b.customer || '',
        booking_date: b.booking_date || null,
        amount: Number(b.amount) || 0,
        notes: b.notes || '',
      };
      const rows = await sb('POST', 'bookings', { body: row, prefer: 'return=representation' });
      return send(res, 201, rows[0]);
    }
  }

  const bookingMatch = p.match(/^\/api\/bookings\/([0-9a-f-]{36})$/);
  if (bookingMatch && method === 'DELETE') {
    if (me.role !== 'admin') return send(res, 403, { error: 'الحذف للأدمن بس' });
    await sb('DELETE', 'bookings', { query: `?id=eq.${bookingMatch[1]}` });
    return send(res, 200, { ok: true });
  }

  // Users (admin only)
  if (p.startsWith('/api/users')) {
    if (me.role !== 'admin') return send(res, 403, { error: 'للأدمن بس' });

    if (p === '/api/users' && method === 'GET') {
      const rows = await sb('GET', 'app_users', { query: '?select=id,username,full_name,role,active,created_at&order=created_at.asc' });
      return send(res, 200, rows);
    }

    if (p === '/api/users' && method === 'POST') {
      const b = await readBody(req);
      const username = String(b.username || '').trim().toLowerCase();
      if (!/^[a-z0-9._-]{3,30}$/.test(username)) return send(res, 400, { error: 'اليوزر لازم يكون 3 لحد 30 حرف إنجليزي أو أرقام' });
      if (!ROLES.includes(b.role)) return send(res, 400, { error: 'الدور مش صح' });
      const pw = newPassword();
      await sb('POST', 'app_users', {
        body: { username, full_name: b.full_name || username, role: b.role, password_hash: await hashPassword(pw) },
        prefer: 'return=minimal',
      });
      return send(res, 201, { username, password: pw });
    }

    const m = p.match(/^\/api\/users\/([0-9a-f-]{36})\/(reset|active)$/);
    if (m && method === 'POST') {
      const [, id, action] = m;
      if (action === 'reset') {
        const pw = newPassword();
        await sb('PATCH', 'app_users', { query: `?id=eq.${id}`, body: { password_hash: await hashPassword(pw) }, prefer: 'return=minimal' });
        return send(res, 200, { password: pw });
      }
      const b = await readBody(req);
      if (id === me.id && b.active === false) return send(res, 400, { error: 'ما تقدرش توقف حسابك انت' });
      await sb('PATCH', 'app_users', { query: `?id=eq.${id}`, body: { active: !!b.active }, prefer: 'return=minimal' });
      return send(res, 200, { ok: true });
    }
  }

  // Generic records for the ops app (ops.html): trips, vehicles, drivers, invoices, ledger, costs
  if (p.startsWith('/api/rec/')) {
    const parts = p.split('/');
    const col = parts[3];
    const id = parts[4] ? decodeURIComponent(parts[4]) : null;
    if (!REC_COLS.includes(col)) return send(res, 404, { error: 'مش موجود' });
    if (REC_ADMIN.includes(col) && me.role !== 'admin') return send(res, 403, { error: 'للأدمن بس' });
    if (method === 'GET' && !id) {
      const rows = await sb('GET', 'app_records', { query: `?col=eq.${col}&select=id,data&limit=5000` });
      return send(res, 200, rows);
    }
    const canWrite = me.role === 'admin' || (REC_WRITE_ROLES.includes(me.role) && !REC_ADMIN.includes(col));
    if (!canWrite) return send(res, 403, { error: 'مش مسموحلك تعدّل هنا' });
    if (method === 'PUT' && id) {
      const b = await readBody(req);
      await sb('POST', 'app_records', {
        body: { col, id, data: b.data || {}, updated_at: new Date().toISOString() },
        prefer: 'resolution=merge-duplicates,return=minimal',
      });
      return send(res, 200, { ok: true });
    }
    if (method === 'DELETE' && id) {
      await sb('DELETE', 'app_records', { query: `?col=eq.${col}&id=eq.${encodeURIComponent(id)}` });
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: 'مش موجود' });
  }

  if (p.startsWith('/api/car/')) {
    if (me.role !== 'admin') return send(res, 403, { error: 'للأدمن بس' });
    const parts = p.split('/').filter(Boolean);
    const what = parts[2];
    const id = parts[3];
    if (what === 'import' && method === 'POST') {
      const b = await readBody(req);
      const out = {};
      if (b.runs || b.costs || b.debts || b.payments) {
        const [r1, r2] = await Promise.all([sb('GET', 'car_runs', { query: '?select=id&limit=1' }), sb('GET', 'car_costs', { query: '?select=id&limit=1' })]);
        if (r1.length || r2.length) return send(res, 409, { error: 'فيه بيانات موجودة بالفعل، الاستيراد اتعمل قبل كده' });
        Object.assign(out, await importCar(b));
      }
      if (Array.isArray(b.records)) {
        const rows = b.records
          .filter((r) => REC_COLS.includes(r.col) && r.id)
          .map((r) => ({ col: r.col, id: String(r.id), data: r.data || {}, updated_at: new Date().toISOString() }));
        for (let i = 0; i < rows.length; i += 200) {
          await sb('POST', 'app_records', { body: rows.slice(i, i + 200), prefer: 'resolution=merge-duplicates,return=minimal' });
        }
        out.records = rows.length;
      }
      return send(res, 200, out);
    }
    if (what === 'summary' && method === 'GET') {
      return send(res, 200, await carSummary(url.searchParams.get('year') || new Date().getFullYear()));
    }
    if (what === 'config') {
      if (method === 'GET') return send(res, 200, await getConfig());
      if (method === 'POST') {
        const b = await readBody(req);
        const row = { id: 'main', expense: Number(b.expense) || 0, target: Number(b.target) || 60000, base_date: b.base_date || '2026-11-30' };
        await sb('POST', 'car_config', { body: row, prefer: 'resolution=merge-duplicates,return=minimal' });
        return send(res, 200, { ok: true });
      }
    }
    const spec = CAR_TABLES[what];
    if (!spec) return send(res, 404, { error: 'مش موجود' });
    if (method === 'GET' && !id) {
      return send(res, 200, await sb('GET', what, { query: `?select=*&order=${spec.order}&limit=2000` }));
    }
    if (method === 'POST' && !id) {
      const b = await readBody(req);
      const row = {};
      for (const c of spec.cols) if (b[c] !== undefined && b[c] !== '') row[c] = NUMERIC.has(c) ? Number(b[c]) || 0 : b[c];
      const rows = await sb('POST', what, { body: row, prefer: 'return=representation' });
      return send(res, 201, rows[0]);
    }
    if (method === 'DELETE' && id && /^[0-9a-f-]{36}$/.test(id)) {
      await sb('DELETE', what, { query: `?id=eq.${id}` });
      return send(res, 200, { ok: true });
    }
  }
  return send(res, 404, { error: 'مش موجود' });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const html = await readFile(path.join(here, 'public', 'index.html'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }
    const STATIC = { '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
    const ext = path.extname(url.pathname);
    if (STATIC[ext] && !url.pathname.includes('..')) {
      try {
        const file = await readFile(path.join(here, 'public', url.pathname));
        res.writeHead(200, { 'Content-Type': STATIC[ext], 'Cache-Control': 'public, max-age=3600' });
        return res.end(file);
      } catch {
        res.writeHead(404);
        return res.end('Not found');
      }
    }
    if (url.pathname === '/ops.html') {
      const html = await readFile(path.join(here, 'public', 'ops.html'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }
    res.writeHead(404);
    res.end('Not found');
  } catch (err) {
    console.error(err);
    send(res, 500, { error: 'حصلت مشكلة في السيرفر' });
  }
});

bootstrap()
  .catch((e) => console.error('bootstrap failed', e))
  .finally(() => server.listen(PORT, () => console.log(`شغال على ${PORT}`)));
