import http from 'node:http';
import { createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scrypt = promisify(scryptCb);
const here = path.dirname(fileURLToPath(import.meta.url));
let webpush = null;
try { webpush = (await import('web-push')).default; } catch { console.warn('web-push مش متسطب: الإشعارات مقفولة'); }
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
const REC_COLS = ['trips', 'vehicles', 'drivers', 'invoices', 'ledger', 'costs', 'carruns', 'carcosts', 'cardebts', 'carpays', 'carcfg', 'orders', 'customers'];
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
  // A database that doesn't answer must not leave the app hanging forever.
  const res = await fetch(`${SB_URL}/rest/v1/${table}${query}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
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

// ---------- Driver trip page ----------
const cairoNow = () => new Date().toLocaleString('en-GB', { timeZone: 'Africa/Cairo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).replace(',', '');
const TRIP_STEPS = ['لسه مبدأتش', 'في الطريق للاستلام', 'وصلت مكان الاستلام', 'العميل معايا', 'وصّلت العميل'];

function tripView(id, d) {
  return {
    id, from: d.from, to: d.to, date: d.date, time: d.time, flight: d.flight || '', car: d.car, plate: d.plate || '',
    pax: d.pax, bags: d.bags, pay: d.pay, amt: d.amt || '', name: d.name, phone: d.phone, note: d.note || '',
    ds: Number(d.ds) || 0, photos: [0, 1, 2, 3].map((i) => !!(d.photoSides || [])[i]),
  };
}

// A finished operation on the GAC car counts as a GAC run by itself (fixed id, so it is never counted twice).
const GAC_GUESS = /gac|gs4|جي ?[اإ]ي ?سي/i;
async function gacVehicleId() {
  const cfg = await sb('GET', 'app_records', { query: '?col=eq.carcfg&id=eq.main&select=data' });
  const chosen = cfg[0] && cfg[0].data && cfg[0].data.gacVehicleId;
  if (chosen) return chosen;
  const vs = await sb('GET', 'app_records', { query: '?col=eq.vehicles&select=id,data' });
  const v = vs.find((x) => GAC_GUESS.test(`${x.data.name || ''} ${x.data.plate || ''}`));
  return v ? v.id : null;
}
// ---------- Push notifications (phone notifications for every movement) ----------
// The VAPID keys are made once on the server and kept in the database, never in the code.
let pushReady = null;
function pushSetup() {
  if (!webpush) return Promise.resolve(null);
  if (pushReady) return pushReady;
  pushReady = (async () => {
    const rows = await sb('GET', 'app_records', { query: '?col=eq.pushcfg&id=eq.vapid&select=data&limit=1' });
    let k = rows[0] && rows[0].data;
    if (!k || !k.publicKey || !k.privateKey) {
      k = webpush.generateVAPIDKeys();
      await sb('POST', 'app_records', { body: { col: 'pushcfg', id: 'vapid', data: k, updated_at: new Date().toISOString() }, prefer: 'resolution=merge-duplicates,return=minimal' });
    }
    webpush.setVapidDetails('https://rtc-fleet-proxy.vercel.app', k.publicKey, k.privateKey);
    return k.publicKey;
  })().catch((e) => { console.error('push setup failed', e); pushReady = null; return null; });
  return pushReady;
}
const pushLog = []; // last send results, to see why a phone got nothing
function logPush(x) { pushLog.unshift({ at: new Date().toISOString(), ...x }); pushLog.length = Math.min(pushLog.length, 20); }
async function sendOne(sub, payload) {
  try {
    const r = await webpush.sendNotification(sub, payload, { TTL: 86400, urgency: 'high' });
    const out = { ok: true, status: r && r.statusCode, host: new URL(sub.endpoint).host };
    logPush(out); return out;
  } catch (e) {
    const out = { ok: false, status: e && e.statusCode, error: String((e && (e.body || e.message)) || e).slice(0, 300), host: (() => { try { return new URL(sub.endpoint).host; } catch { return ''; } })() };
    logPush(out); return out;
  }
}
async function notify(title, body, url = '/', onlyId = null) {
  try {
    if (!(await pushSetup())) { logPush({ ok: false, error: 'push not set up (web-push missing or key failed)' }); return []; }
    const subs = await sb('GET', 'app_records', { query: '?col=eq.pushsubs&select=id,data&limit=500' });
    const payload = JSON.stringify({ title, body, url, tag: 'rtc-' + Date.now() });
    return await Promise.all(subs.filter((r) => r.data && r.data.sub && !r.data.dead && (!onlyId || r.id === onlyId)).map(async (r) => {
      const out = await sendOne(r.data.sub, payload);
      // remember what the push service last said for this phone (no keys, only the answer)
      await sb('POST', 'app_records', { body: { col: 'pushsubs', id: r.id, data: { ...r.data, last: { at: Date.now(), ok: out.ok, status: out.status || null, error: out.ok ? null : String(out.error || '').slice(0, 160) } }, updated_at: new Date().toISOString() }, prefer: 'resolution=merge-duplicates,return=minimal' }).catch(() => {});
      if (!out.ok) {
        const e = { statusCode: out.status };
        // the phone removed this subscription: stop sending to it (kept, only marked)
        if (e && (e.statusCode === 404 || e.statusCode === 410)) {
          await sb('POST', 'app_records', { body: { col: 'pushsubs', id: r.id, data: { ...r.data, dead: true, deadAt: Date.now() }, updated_at: new Date().toISOString() }, prefer: 'resolution=merge-duplicates,return=minimal' }).catch(() => {});
        } else console.error('push failed', out.status, out.error);
      }
      return out;
    }));
  } catch (e) { console.error('notify failed', e); logPush({ ok: false, error: String(e && e.message || e).slice(0, 200) }); return []; }
}
const money = (n) => (Number(n) || 0).toLocaleString('en-US');
const ST_AR = { new: 'جديد', confirmed: 'مؤكد', ongoing: 'في الطريق', done: 'تم', cancelled: 'اتلغى' };
// What changed in a saved record, said as one notification (or nothing).
function describeChange(col, id, before, after) {
  const a = after || {}, b = before || null;
  const route = [a.from, a.to].filter(Boolean).join(' ← ');
  if (col === 'trips') {
    if (!b) return ['حجز جديد', [a.customer, route, a.date, a.time].filter(Boolean).join(' · ') + (a.source ? ` · من ${a.source}` : '') + (a.via ? ` · تبع ${a.via}` : ''), '/ops.html'];
    if ((Number(a.paid) || 0) > (Number(b.paid) || 0)) return ['فلوس اتحصّلت', `${money(a.paid - (b.paid || 0))} جنيه من ${a.customer || ''}`, '/ops.html'];
    if (a.status !== b.status && ST_AR[a.status]) return [`حجز ${ST_AR[a.status]}`, [a.customer, route].filter(Boolean).join(' · '), '/ops.html'];
    if (a.driverId && a.driverId !== b.driverId) return ['حجز اتوزع على سواق', [a.customer, route].filter(Boolean).join(' · '), '/ops.html'];
    return null;
  }
  if (col === 'orders') {
    if (!b) return ['أمر تشغيل جديد', [a.name, route, a.date, a.time].filter(Boolean).join(' · '), `/orders.html?sel=${encodeURIComponent(id)}`];
    if (a.driverId && a.driverId !== b.driverId) return ['التشغيلة اتوزعت', `${a.drv || 'سواق'} · ${route}`, `/orders.html?sel=${encodeURIComponent(id)}`];
    return null;
  }
  if (b) return null;
  if (col === 'ledger') return [a.kind === 'in' ? 'إيراد جديد' : 'مصروف جديد', `${money(a.amount)} جنيه · ${a.category || ''}${a.note ? ' · ' + a.note : ''}`, '/ops.html'];
  if (col === 'invoices') return ['فاتورة جديدة', `${a.no || ''} · ${a.customer || ''} · ${money(a.total)} ${a.currency || 'EGP'}`, '/ops.html'];
  if (col === 'carpays') return ['قسط أو دفعة GAC اتدفعت', `${money(a.amount)} جنيه`, '/ops.html?only=car'];
  if (col === 'carruns') return ['تشغيلة GAC جديدة', `${money(a.price)} جنيه · ${a.customer || ''}`, '/ops.html?only=car'];
  if (col === 'carcosts') return ['مصروف GAC جديد', `${money(a.amount)} جنيه · ${a.category || ''}`, '/ops.html?only=car'];
  return null;
}
const NOTIFY_COLS = ['trips', 'orders', 'ledger', 'invoices', 'carpays', 'carruns', 'carcosts'];

async function recordGacRun(orderId, d) {
  const gac = await gacVehicleId();
  if (!gac || d.vehicleId !== gac) return false;
  const airport = (t) => /مطار|airport/i.test(String(t || ''));
  const run = {
    date: d.date, time: d.time || '', source: 'direct',
    rkind: airport(d.from) ? 'arrival' : airport(d.to) ? 'departure' : 'other',
    company: '', customer: `${d.name || ''} · ${orderId} (من التشغيلات)`, from: d.from || '', to: d.to || '',
    km: 0, price: Number(d.price) || 0, orderId, createdAt: Date.now(), updatedAt: Date.now(),
  };
  await sb('POST', 'app_records', { body: { col: 'carruns', id: `ord-${orderId}`, data: run, updated_at: new Date().toISOString() }, prefer: 'resolution=merge-duplicates,return=minimal' });
  return true;
}

// Split for a job on the GAC car: the car's share (أجر العربية in the booking's costs) goes to GS4 Max as a run,
// and the booking stays in the diary, where price minus that share is the commission. Only when a share is entered;
// old GAC bookings (no share, marked gacCounted) keep their old handling. Nothing is deleted: a cancelled job's run goes to 0.
async function syncGacFromTrip(tripId) {
  const gac = await gacVehicleId();
  if (!gac || !tripId) return false;
  const [tr, co] = await Promise.all([
    sb('GET', 'app_records', { query: `?col=eq.trips&id=eq.${encodeURIComponent(tripId)}&select=data&limit=1` }),
    sb('GET', 'app_records', { query: `?col=eq.costs&id=eq.${encodeURIComponent(tripId)}&select=data&limit=1` }),
  ]);
  const t = tr[0] && tr[0].data, share = Number(co[0] && co[0].data && co[0].data.vehicleCost) || 0;
  const runId = `trip-${tripId}`;
  const had = await sb('GET', 'app_records', { query: `?col=eq.carruns&id=eq.${encodeURIComponent(runId)}&select=data&limit=1` });
  const old = had[0] && had[0].data;
  const counts = t && t.vehicleId === gac && share > 0 && !t.gacCounted && t.status === 'done';
  if (!counts && !old) return false;
  const airport = (x) => /مطار|airport/i.test(String(x || ''));
  const run = counts ? {
    ...(old || {}), date: t.date, time: t.time || '', source: (old && old.source) || 'direct',
    rkind: airport(t.from) ? 'arrival' : airport(t.to) ? 'departure' : 'other', company: t.via || '',
    customer: `${t.customer || ''} (من الحجوزات · نصيب العربية من ${Number(t.price) || 0})`, from: t.from || '', to: t.to || '',
    km: (old && old.km) || 0, price: share, tripId, createdAt: (old && old.createdAt) || Date.now(), updatedAt: Date.now(),
  } : { ...old, price: 0, customer: `${String(old.customer || '').replace(/ \(اتلغت\)$/, '')} (اتلغت)`, updatedAt: Date.now() };
  await sb('POST', 'app_records', { body: { col: 'carruns', id: runId, data: run, updated_at: new Date().toISOString() }, prefer: 'resolution=merge-duplicates,return=minimal' });
  return counts ? share : 0;
}

// A finished operation on the GAC car with the car's share entered: the booking goes into the diary (marked done),
// its car cost is set to the share, and syncGacFromTrip puts the share in GS4 Max.
async function recordSplitTrip(orderId, d) {
  const share = Number(d.carShare) || 0;
  let tid = d.tripId;
  if (tid) {
    const rows = await sb('GET', 'app_records', { query: `?col=eq.trips&id=eq.${encodeURIComponent(tid)}&select=data&limit=1` });
    if (!rows.length) tid = null;
    else {
      const t = rows[0].data || {};
      const upd = { ...t, status: 'done', driverId: t.driverId || d.driverId || '', vehicleId: d.vehicleId, orderId, updatedAt: Date.now() };
      delete upd.gacCounted;
      await sb('POST', 'app_records', { body: { col: 'trips', id: tid, data: upd, updated_at: new Date().toISOString() }, prefer: 'resolution=merge-duplicates,return=minimal' });
    }
  }
  if (!tid) {
    tid = `ord-${orderId}`;
    const have = await sb('GET', 'app_records', { query: `?col=eq.trips&id=eq.${encodeURIComponent(tid)}&select=id&limit=1` });
    if (!have.length) {
      const airport = (t) => /مطار|airport/i.test(String(t || ''));
      const price = Number(d.price) || 0;
      await sb('POST', 'app_records', { body: { col: 'trips', id: tid, data: {
        date: d.date, time: d.time || '', customer: d.name || '', phone: d.phone || '', from: d.from || '', to: d.to || '',
        type: d.flight || airport(d.from) ? 'arrival' : airport(d.to) ? 'departure' : 'other',
        status: 'done', price, paid: price, pax: Number(d.pax) || 0, driverId: d.driverId || '', vehicleId: d.vehicleId || '',
        source: d.src || '', via: d.via || '',
        notes: `من لوحة التشغيلات · ${orderId}${d.flight ? ' · طيارة ' + d.flight : ''}${d.plate ? ' · ' + d.plate : ''}`,
        orderId, createdAt: Date.now(), updatedAt: Date.now() }, updated_at: new Date().toISOString() }, prefer: 'resolution=merge-duplicates,return=minimal' });
    }
  }
  const co = await sb('GET', 'app_records', { query: `?col=eq.costs&id=eq.${encodeURIComponent(tid)}&select=data&limit=1` });
  const c = (co[0] && co[0].data) || {};
  await sb('POST', 'app_records', { body: { col: 'costs', id: tid, data: { ...c, id: tid, vehicleCost: share }, updated_at: new Date().toISOString() }, prefer: 'resolution=merge-duplicates,return=minimal' });
  await syncGacFromTrip(tid);
  return tid;
}

// A finished operation that is NOT on the GAC car goes into the transport diary (يوميات النقل) as a done trip,
// so it is not typed in twice. GAC trips stay in GAC only, to keep the two totals apart. Never overwrites.
async function recordDiaryTrip(orderId, d) {
  // Booked from the diary and sent to the board: that diary booking already exists, so only mark it done.
  if (d.tripId) {
    const rows = await sb('GET', 'app_records', { query: `?col=eq.trips&id=eq.${encodeURIComponent(d.tripId)}&select=id,data&limit=1` });
    if (!rows.length) return false;
    const t = rows[0].data || {};
    const gacId = await gacVehicleId();
    const upd = { ...t, status: 'done', driverId: t.driverId || d.driverId || '', vehicleId: t.vehicleId || d.vehicleId || '', orderId, updatedAt: Date.now() };
    // On the GAC car the money is counted in GAC (as a GAC run), so the diary keeps the booking but leaves it out of its totals.
    if (gacId && d.vehicleId === gacId) upd.gacCounted = true;
    await sb('POST', 'app_records', { body: { col: 'trips', id: d.tripId, data: upd, updated_at: new Date().toISOString() }, prefer: 'resolution=merge-duplicates,return=minimal' });
    return true;
  }
  const gac = await gacVehicleId();
  if (gac && d.vehicleId === gac) return false;
  const id = `ord-${orderId}`;
  const have = await sb('GET', 'app_records', { query: `?col=eq.trips&id=eq.${encodeURIComponent(id)}&select=id&limit=1` });
  if (have.length) return false;
  const airport = (t) => /مطار|airport/i.test(String(t || ''));
  const price = Number(d.price) || 0;
  const trip = {
    date: d.date, time: d.time || '', customer: d.name || '', phone: d.phone || '',
    from: d.from || '', to: d.to || '',
    type: d.flight || airport(d.from) ? 'arrival' : airport(d.to) ? 'departure' : 'other',
    status: 'done', price, paid: price, pax: Number(d.pax) || 0,
    driverId: d.driverId || '', vehicleId: d.vehicleId || '',
    notes: `من لوحة التشغيلات · ${orderId}${d.flight ? ' · طيارة ' + d.flight : ''}${d.plate ? ' · ' + d.plate : ''}`,
    orderId, createdAt: Date.now(), updatedAt: Date.now(),
  };
  await sb('POST', 'app_records', { body: { col: 'trips', id, data: trip, updated_at: new Date().toISOString() }, prefer: 'resolution=merge-duplicates,return=minimal' });
  return true;
}

async function handleTrip(req, res, method, token, action) {
  const rows = await sb('GET', 'app_records', { query: `?col=eq.orders&data->>token=eq.${encodeURIComponent(token)}&select=id,data&limit=1` });
  const row = rows[0];
  if (!row || !row.data || row.data.token !== token) return send(res, 404, { error: 'اللينك ده مش شغال' });
  const d = row.data;
  const store = (data) => sb('POST', 'app_records', { body: { col: 'orders', id: row.id, data, updated_at: new Date().toISOString() }, prefer: 'resolution=merge-duplicates,return=minimal' });
  if (method === 'GET' && !action) return send(res, 200, tripView(row.id, d));
  if (method !== 'POST') return send(res, 404, { error: 'مش موجود' });
  if (!(Number(d.st) >= 1)) return send(res, 409, { error: 'الرحلة لسه ماتوزعتش عليك، كلّم المكتب' });
  const b = await readBody(req);
  // Driver location while the trip page is open: points and page/internet events, kept per run (col gps, id = run id).
  if (action === 'gps') {
    const ds = Number(d.ds) || 0;
    const late = d.doneAt && Date.now() - d.doneAt > 6 * 3600e3;
    if (ds < 1 || late) return send(res, 409, { error: 'التتبع بيشتغل وانت في الرحلة بس' });
    const num = (x, lo, hi) => { const n = Number(x); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
    const now = Date.now();
    const pts = (Array.isArray(b.pts) ? b.pts : []).slice(0, 600).map((q) => q && ({ t: num(q.t, now - 2 * 864e5, now + 6e4), la: num(q.la, -90, 90), lo: num(q.lo, -180, 180), a: num(q.a, 0, 1e5), s: num(q.s, 0, 100) }))
      .filter((q) => q && q.t && q.la !== null && q.lo !== null).map((q) => ({ t: Math.round(q.t), la: +q.la.toFixed(6), lo: +q.lo.toFixed(6), a: q.a === null ? null : Math.round(q.a), s: q.s === null ? null : +q.s.toFixed(1) }));
    const EVS = ['hidden', 'visible', 'offline', 'online', 'denied', 'gpserr', 'open'];
    const ev = (Array.isArray(b.ev) ? b.ev : []).slice(0, 200).map((e) => e && ({ t: num(e.t, now - 2 * 864e5, now + 6e4), k: EVS.includes(e.k) ? e.k : null })).filter((e) => e && e.t && e.k).map((e) => ({ t: Math.round(e.t), k: e.k }));
    const had = await sb('GET', 'app_records', { query: `?col=eq.gps&id=eq.${encodeURIComponent(row.id)}&select=data&limit=1` });
    const g = (had[0] && had[0].data) || { pts: [], ev: [] };
    const seenP = new Set(g.pts.map((q) => q.t)), seenE = new Set(g.ev.map((e) => e.t + e.k));
    g.pts = g.pts.concat(pts.filter((q) => !seenP.has(q.t))).sort((x, y) => x.t - y.t).slice(-20000);
    g.ev = g.ev.concat(ev.filter((e) => !seenE.has(e.t + e.k))).sort((x, y) => x.t - y.t).slice(-3000);
    g.updatedAt = now;
    await sb('POST', 'app_records', { body: { col: 'gps', id: row.id, data: g, updated_at: new Date().toISOString() }, prefer: 'resolution=merge-duplicates,return=minimal' });
    return send(res, 200, { ok: true, n: g.pts.length });
  }
  if (action === 'photo') {
    const i = Number(b.i);
    const img = String(b.img || '');
    if (![0, 1, 2, 3].includes(i) || !img.startsWith('data:image/jpeg;base64,') || img.length > 700000) return send(res, 400, { error: 'الصورة مش مظبوطة، جرّب تاني' });
    await sb('POST', 'app_records', { body: { col: 'orderphotos', id: `${row.id}~${i}`, data: { img, at: Date.now() }, updated_at: new Date().toISOString() }, prefer: 'resolution=merge-duplicates,return=minimal' });
    const sides = [0, 1, 2, 3].map((k) => !!(d.photoSides || [])[k] || k === i);
    const nd = { ...d, photoSides: sides, photos: sides.filter(Boolean).length, updatedAt: Date.now() };
    await store(nd);
    if (nd.photos === 4 && (d.photos || 0) < 4) notify('صور العربية جاهزة', `${d.drv || 'السواق'} صوّر العربية · ${d.from || ''} ← ${d.to || ''}`, `/orders.html?sel=${encodeURIComponent(row.id)}`);
    return send(res, 200, tripView(row.id, nd));
  }
  if (action === 'step') {
    const ds = Number(d.ds) || 0;
    const to = Number(b.to);
    if (to !== ds + 1 || to > 4) return send(res, 409, { error: 'الحالة اتغيرت، اعمل تحديث للصفحة' });
    const shots = (d.photoSides || []).filter(Boolean).length;
    // The driver may start without the 4 photos after seeing the reminder; the office sees it in the log and the notification.
    const noPhotos = ds === 0 && shots < 4;
    if (noPhotos && b.noPhotos !== true) return send(res, 409, { error: 'صوّر الـ 4 صور الأول عشان تبدأ الرحلة' });
    const nd = { ...d, ds: to, stepAt: { ...(d.stepAt || {}), [to]: Date.now() }, ...(to >= 4 ? { doneAt: Date.now() } : {}), st: to >= 4 ? 3 : 2, log: [...(d.log || []), `${cairoNow()} السواق: ${TRIP_STEPS[to]}${noPhotos ? ` (من غير صور العربية: ${shots}/4)` : ''}`], updatedAt: Date.now() };
    if (noPhotos) nd.startedWithoutPhotos = shots;
    if (to >= 4) {
      const gacId = await gacVehicleId().catch(() => null);
      if (gacId && nd.vehicleId === gacId && Number(nd.carShare) > 0) {
        try { await recordSplitTrip(row.id, nd); nd.gacRun = true; nd.diaryTrip = true; nd.log.push(`${cairoNow()} اتقسمت: ${money(nd.carShare)} جنيه لـ GAC، و${money((Number(nd.price) || 0) - Number(nd.carShare))} جنيه عمولة في الحجوزات والحسابات`); }
        catch (e) { console.error('split failed', e); }
      } else {
      try { if (await recordGacRun(row.id, nd)) { nd.gacRun = true; nd.log.push(`${cairoNow()} اتسجلت تشغيلة في GAC بـ ${Number(nd.price) || 0} جنيه`); } }
      catch (e) { console.error('gac run failed', e); }
      try { if (await recordDiaryTrip(row.id, nd)) { nd.diaryTrip = true; nd.log.push(`${cairoNow()} اتسجلت في يوميات النقل بـ ${Number(nd.price) || 0} جنيه`); } }
      catch (e) { console.error('diary trip failed', e); }
      }
    }
    await store(nd);
    notify(to >= 4 ? 'الرحلة خلصت' : `السواق: ${TRIP_STEPS[to]}${noPhotos ? ' من غير صور' : ''}`, `${d.drv || 'السواق'} · ${d.name || ''} · ${d.from || ''} ← ${d.to || ''}${to >= 4 && Number(d.price) ? ' · ' + money(d.price) + ' جنيه' : ''}`, `/orders.html?sel=${encodeURIComponent(row.id)}`);
    return send(res, 200, tripView(row.id, nd));
  }
  return send(res, 404, { error: 'مش موجود' });
}

// ---------- Protection: audit log, trash, login limits, backups, sheet mirror ----------
const rid = () => `${Date.now()}-${randomBytes(4).toString('hex')}`;
const who = (me) => (me && (me.full_name || me.username)) || '';
// Every add, edit and delete is written down with who did it and what the record looked like before.
async function audit(me, action, col, id, before) {
  try {
    await sb('POST', 'app_records', { body: { col: 'audit', id: rid(), data: { at: Date.now(), by: who(me), user: me && me.username, role: me && me.role, action, col, id, before: before || null }, updated_at: new Date().toISOString() }, prefer: 'return=minimal' });
  } catch (e) { console.error('audit failed', e); }
  scheduleSheetSync();
}
// Nothing is deleted for good: the record goes to the trash first, where an admin can bring it back.
async function toTrash(me, col, id) {
  const rows = await sb('GET', 'app_records', { query: `?col=eq.${col}&id=eq.${encodeURIComponent(id)}&select=data&limit=1` });
  if (!rows.length) return null;
  const data = rows[0].data;
  await sb('POST', 'app_records', { body: { col: 'trash', id: `${col}~${id}~${Date.now()}`, data: { col, id, data, by: who(me), at: Date.now() }, updated_at: new Date().toISOString() }, prefer: 'return=minimal' });
  await sb('DELETE', 'app_records', { query: `?col=eq.${col}&id=eq.${encodeURIComponent(id)}` });
  await audit(me, 'delete', col, id, data);
  return data;
}
// Wrong passwords: 5 tries per name and computer, 30 per computer, then a 15-minute wait.
const loginFails = new Map();
const LOCK_MS = 15 * 60 * 1000;
function clientIp(req) { return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim(); }
function loginBlocked(keys) {
  const now = Date.now();
  return keys.some(([k, max]) => { const f = loginFails.get(k); return f && now - f.first < LOCK_MS && f.n >= max; });
}
function loginFailed(keys) {
  const now = Date.now();
  for (const [k] of keys) { const f = loginFails.get(k); if (!f || now - f.first >= LOCK_MS) loginFails.set(k, { n: 1, first: now }); else f.n++; }
  if (loginFails.size > 5000) for (const [k, f] of loginFails) if (now - f.first >= LOCK_MS) loginFails.delete(k);
}
// What goes into a backup and into the Google Sheet: the business records, never passwords, photos or GPS points.
const BACKUP_COLS = REC_COLS;
async function snapshot() {
  const out = { at: new Date().toISOString(), records: {} };
  for (const col of BACKUP_COLS) out.records[col] = await sb('GET', 'app_records', { query: `?col=eq.${col}&select=id,data,updated_at&limit=20000` });
  out.users = await sb('GET', 'app_users', { query: '?select=username,full_name,role,active,created_at' });
  return out;
}
// One saved copy a day inside the database (last 30 kept), so a bad day can be undone.
async function dailyBackup() {
  try {
    const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
    const have = await sb('GET', 'app_records', { query: `?col=eq.backup&id=eq.${day}&select=id&limit=1` });
    if (have.length) return;
    const snap = await snapshot();
    await sb('POST', 'app_records', { body: { col: 'backup', id: day, data: snap, updated_at: new Date().toISOString() }, prefer: 'resolution=merge-duplicates,return=minimal' });
    const all = await sb('GET', 'app_records', { query: '?col=eq.backup&select=id&order=id.desc' });
    for (const r of all.slice(30)) await sb('DELETE', 'app_records', { query: `?col=eq.backup&id=eq.${encodeURIComponent(r.id)}` });
    console.log('backup saved', day);
  } catch (e) { console.error('daily backup failed', e); }
}
setInterval(dailyBackup, 60 * 60 * 1000);
setTimeout(dailyBackup, 30 * 1000);

// Google Sheet copy: the owner's own Apps Script web app receives every table (link and key kept in the database).
async function sheetCfg() {
  const r = await sb('GET', 'app_records', { query: '?col=eq.settings&id=eq.sheet&select=data&limit=1' });
  return (r[0] && r[0].data) || {};
}
let sheetTimer = null, sheetLast = null;
function scheduleSheetSync() { clearTimeout(sheetTimer); sheetTimer = setTimeout(() => syncSheet().catch(() => {}), 2 * 60 * 1000); }
async function syncSheet() {
  const cfg = await sheetCfg();
  if (!cfg.url || !cfg.key) return { ok: false, error: 'الشيت مش مربوط' };
  const snap = await snapshot();
  const tables = {};
  for (const [col, rows] of Object.entries(snap.records)) {
    const keys = [];
    for (const r of rows) for (const k of Object.keys(r.data || {})) if (!keys.includes(k) && k !== 'token' && k !== 'log') keys.push(k);
    tables[col] = [['id', 'updated_at', ...keys], ...rows.map((r) => [r.id, r.updated_at, ...keys.map((k) => { const v = (r.data || {})[k]; return v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : v; })])];
  }
  tables.users = [['username', 'full_name', 'role', 'active', 'created_at'], ...snap.users.map((u) => [u.username, u.full_name, u.role, u.active, u.created_at])];
  try {
    const res = await fetch(cfg.url, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ key: cfg.key, at: snap.at, tables }), redirect: 'follow', signal: AbortSignal.timeout(60000) });
    const text = await res.text();
    sheetLast = { at: Date.now(), ok: res.ok && /"ok":\s*true/.test(text), status: res.status, answer: text.slice(0, 200) };
  } catch (e) { sheetLast = { at: Date.now(), ok: false, answer: String(e.message || e).slice(0, 200) }; }
  return sheetLast;
}
setInterval(() => syncSheet().catch((e) => console.error('sheet sync failed', e)), 6 * 60 * 60 * 1000);

// ---------- Routes ----------
async function handleApi(req, res, url) {
  const method = req.method;
  const p = url.pathname;

  if (method === 'POST' && p === '/api/login') {
    const { username, password } = await readBody(req);
    const ip = clientIp(req);
    const lockKeys = [[`u:${String(username || '').trim().toLowerCase()}|${ip}`, 5], [`ip:${ip}`, 30]];
    if (loginBlocked(lockKeys)) return send(res, 429, { error: 'محاولات غلط كتير. استنى ربع ساعة وجرّب تاني' });
    // Usernames match without regard to letter case or stray spaces (phones capitalise and autocomplete adds spaces).
    const want = String(username || '').trim().toLowerCase();
    const safe = /^[a-z0-9._@-]{1,60}$/.test(want) ? want : '';
    const rows = safe ? await sb('GET', 'app_users', { query: `?username=ilike.${encodeURIComponent(safe)}&select=*` }) : [];
    const u = rows.find((r) => String(r.username || '').trim().toLowerCase() === want);
    if (!u || !u.active || !(await verifyPassword(password || '', u.password_hash))) {
      loginFailed(lockKeys);
      return send(res, 401, { error: 'اسم المستخدم أو الرقم السري غلط' });
    }
    const tok = sign({ id: u.id, exp: Date.now() + SESSION_MS });
    return send(res, 200, { ok: true }, {
      'Set-Cookie': `rtc_session=${tok}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_MS / 1000}`,
    });
  }

  // Health check for keep-alive pings: also touches the database so it never goes idle.
  // Public, no names or keys: is push set up, how many phones, and what the push service last answered.
  if (p === '/api/push/health' && method === 'GET') {
    const key = await pushSetup();
    let subs = [];
    try { subs = await sb('GET', 'app_records', { query: '?col=eq.pushsubs&select=data&limit=500' }); } catch {}
    return send(res, 200, { installed: !!webpush, key: !!key, phones: subs.filter((r) => r.data && !r.data.dead).length, stopped: subs.filter((r) => r.data && r.data.dead).length,
      phonesLast: subs.filter((r) => r.data).map((r) => ({ host: (() => { try { return new URL(r.data.sub.endpoint).host; } catch { return ''; } })(), dead: !!r.data.dead, since: r.data.at ? new Date(r.data.at).toISOString() : null, last: r.data.last ? { ...r.data.last, at: new Date(r.data.last.at).toISOString() } : null })) });
  }
  if (p === '/api/health') {
    let db = true;
    try { await sb('GET', 'app_users', { query: '?select=id&limit=1' }); } catch { db = false; }
    return send(res, db ? 200 : 503, { ok: db, db });
  }

  // Driver trip page (no login, the secret token in the link is the key)
  const tripMatch = p.match(/^\/api\/trip\/([A-Za-z0-9_-]{12,40})(?:\/(step|photo|gps))?$/);
  if (tripMatch) return await handleTrip(req, res, method, tripMatch[1], tripMatch[2]);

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
      if (!/^[a-z0-9._-]{3,30}$/.test(username)) return send(res, 400, { error: 'اسم المستخدم لازم يكون 3 لحد 30 حرف إنجليزي أو أرقام' });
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

  if (method === 'GET' && p === '/api/orders/gac') return send(res, 200, { vehicleId: await gacVehicleId() });
  if (method === 'POST' && p === '/api/orders/gac') {
    if (me.role !== 'admin') return send(res, 403, { error: 'للأدمن بس' });
    const b = await readBody(req);
    const cfg = await sb('GET', 'app_records', { query: '?col=eq.carcfg&id=eq.main&select=data' });
    const data = { ...((cfg[0] && cfg[0].data) || {}), gacVehicleId: String(b.vehicleId || '') };
    await sb('POST', 'app_records', { body: { col: 'carcfg', id: 'main', data, updated_at: new Date().toISOString() }, prefer: 'resolution=merge-duplicates,return=minimal' });
    return send(res, 200, { ok: true });
  }
  // Car photos a driver took before a trip (admin, manager and staff can look)
  const gpsMatch = p.match(/^\/api\/orders\/([A-Za-z0-9_-]{1,40})\/gps$/);
  if (gpsMatch && method === 'GET') {
    const [g, o] = await Promise.all([
      sb('GET', 'app_records', { query: `?col=eq.gps&id=eq.${encodeURIComponent(gpsMatch[1])}&select=data&limit=1` }),
      sb('GET', 'app_records', { query: `?col=eq.orders&id=eq.${encodeURIComponent(gpsMatch[1])}&select=data&limit=1` }),
    ]);
    const od = (o[0] && o[0].data) || {};
    return send(res, 200, { pts: (g[0] && g[0].data.pts) || [], ev: (g[0] && g[0].data.ev) || [], stepAt: od.stepAt || {}, ds: od.ds || 0 });
  }
  const photoMatch = p.match(/^\/api\/orders\/([A-Za-z0-9_-]{1,40})\/photos$/);
  if (photoMatch && method === 'GET') {
    const rows = await sb('GET', 'app_records', { query: `?col=eq.orderphotos&id=like.${encodeURIComponent(photoMatch[1] + '~')}*&select=id,data` });
    return send(res, 200, rows.map((r) => ({ side: Number(String(r.id).split('~').pop()), img: r.data.img })));
  }

  // Generic records for the ops app (ops.html): trips, vehicles, drivers, invoices, ledger, costs
  if (p === '/api/push/key' && method === 'GET') {
    const key = await pushSetup();
    return send(res, 200, { enabled: !!key, key: key || '' });
  }
  if (p === '/api/push/status' && method === 'GET') {
    const key = await pushSetup();
    let subs = [];
    try { subs = await sb('GET', 'app_records', { query: '?col=eq.pushsubs&select=id,data&limit=500' }); } catch {}
    return send(res, 200, { installed: !!webpush, key: !!key, phones: subs.filter((r) => r.data && !r.data.dead).length, stopped: subs.filter((r) => r.data && r.data.dead).length, last: pushLog.slice(0, 10) });
  }
  if (p === '/api/push/subscribe' && method === 'POST') {
    const b = await readBody(req);
    const sub = b && b.sub;
    if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return send(res, 400, { error: 'الاشتراك مش مظبوط' });
    const sid = createHmac('sha256', 'pushsub').update(sub.endpoint).digest('hex').slice(0, 32);
    await sb('POST', 'app_records', { body: { col: 'pushsubs', id: sid, data: { sub: { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } }, userId: me.id, who: me.full_name || me.username, at: Date.now() }, updated_at: new Date().toISOString() }, prefer: 'resolution=merge-duplicates,return=minimal' });
    // send the test to this phone now and tell the page what the push service answered
    const res2 = await notify('الإشعارات اشتغلت', 'هيوصلك تنبيه مع كل حركة: حجز، تشغيلة، سواق، أو فلوس.', '/', sid);
    const r0 = res2[0] || { ok: false, error: 'not sent' };
    return send(res, 200, { ok: true, sent: !!r0.ok, status: r0.status || null, error: r0.ok ? null : (r0.error || null) });
  }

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
      let before = null;
      if (NOTIFY_COLS.includes(col)) {
        try { const r = await sb('GET', 'app_records', { query: `?col=eq.${col}&id=eq.${encodeURIComponent(id)}&select=data&limit=1` }); before = r[0] ? r[0].data : null; } catch {}
      }
      const after = b.data || {};
      if (NOTIFY_COLS.includes(col)) { const n = describeChange(col, id, before, after); if (n) setTimeout(() => notify(n[0], n[1], n[2]), 0); }
      if (!NOTIFY_COLS.includes(col)) {
        try { const r = await sb('GET', 'app_records', { query: `?col=eq.${col}&id=eq.${encodeURIComponent(id)}&select=data&limit=1` }); before = r[0] ? r[0].data : null; } catch {}
      }
      await sb('POST', 'app_records', {
        body: { col, id, data: b.data || {}, updated_at: new Date().toISOString() },
        prefer: 'resolution=merge-duplicates,return=minimal',
      });
      audit(me, before ? 'edit' : 'add', col, id, before);
      if (col === 'trips' || col === 'costs') { try { await syncGacFromTrip(id); } catch (e) { console.error('gac split sync failed', e); } }
      return send(res, 200, { ok: true });
    }
    if (method === 'DELETE' && id) {
      if (me.role !== 'admin') return send(res, 403, { error: 'المسح للأدمن بس' });
      if (col === 'orders' || col === 'trips') setTimeout(() => notify(col === 'orders' ? 'تشغيلة اتلغت' : 'حجز اتمسح', `${id} · ${me.full_name || me.username}`, '/ops.html'), 0);
      await toTrash(me, col, id);
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: 'مش موجود' });
  }

  // ---------- Admin: trash, activity log, backups, Google Sheet ----------
  if (p.startsWith('/api/admin/')) {
    if (me.role !== 'admin') return send(res, 403, { error: 'للأدمن بس' });
    if (method === 'GET' && p === '/api/admin/trash') {
      const rows = await sb('GET', 'app_records', { query: '?col=eq.trash&select=id,data&order=updated_at.desc&limit=300' });
      return send(res, 200, rows);
    }
    const rm = p.match(/^\/api\/admin\/trash\/(.+)\/restore$/);
    if (method === 'POST' && rm) {
      const tid = decodeURIComponent(rm[1]);
      const rows = await sb('GET', 'app_records', { query: `?col=eq.trash&id=eq.${encodeURIComponent(tid)}&select=data&limit=1` });
      const t = rows[0] && rows[0].data;
      if (!t || !REC_COLS.includes(t.col)) return send(res, 404, { error: 'مش موجود في السلة' });
      const now = await sb('GET', 'app_records', { query: `?col=eq.${t.col}&id=eq.${encodeURIComponent(t.id)}&select=id&limit=1` });
      if (now.length) return send(res, 409, { error: 'فيه سجل بنفس الرقم موجود دلوقتي، مش هينفع يرجع فوقه' });
      await sb('POST', 'app_records', { body: { col: t.col, id: t.id, data: t.data, updated_at: new Date().toISOString() }, prefer: 'return=minimal' });
      await sb('DELETE', 'app_records', { query: `?col=eq.trash&id=eq.${encodeURIComponent(tid)}` });
      await audit(me, 'restore', t.col, t.id, null);
      return send(res, 200, { ok: true });
    }
    if (method === 'GET' && p === '/api/admin/audit') {
      const rows = await sb('GET', 'app_records', { query: '?col=eq.audit&select=id,data&order=updated_at.desc&limit=300' });
      return send(res, 200, rows.map((r) => ({ id: r.id, at: r.data.at, by: r.data.by, action: r.data.action, col: r.data.col, rid: r.data.id })));
    }
    if (method === 'GET' && p === '/api/admin/backup') {
      const snap = await snapshot();
      await audit(me, 'backup', '', '', null);
      return send(res, 200, snap, { 'Content-Disposition': `attachment; filename="rtc-backup-${snap.at.slice(0, 10)}.json"` });
    }
    if (p === '/api/admin/sheet') {
      if (method === 'GET') { const c = await sheetCfg(); return send(res, 200, { linked: !!(c.url && c.key), url: c.url ? c.url.replace(/(macros\/s\/)[^/]{6}[^/]*/, '$1…') : '', last: sheetLast }); }
      if (method === 'POST') {
        const b = await readBody(req);
        const url = String(b.url || '').trim();
        if (url && !/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url)) return send(res, 400, { error: 'اللينك لازم يكون لينك Web app من Google Apps Script وآخره /exec' });
        const key = url ? String(b.key || '').trim() : '';
        if (url && key.length < 16) return send(res, 400, { error: 'المفتاح قصير' });
        await sb('POST', 'app_records', { body: { col: 'settings', id: 'sheet', data: url ? { url, key } : {}, updated_at: new Date().toISOString() }, prefer: 'resolution=merge-duplicates,return=minimal' });
        await audit(me, url ? 'sheet-link' : 'sheet-unlink', '', '', null);
        return send(res, 200, url ? await syncSheet() : { ok: true });
      }
    }
    if (method === 'POST' && p === '/api/admin/sheet/sync') return send(res, 200, await syncSheet());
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
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const html = await readFile(path.join(here, 'public', 'index.html'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(html);
    }
    if (url.pathname === '/orders.html' || url.pathname === '/customers.html' || url.pathname === '/work.html' || url.pathname.startsWith('/trip/')) {
      const file = url.pathname.startsWith('/trip/') ? 'trip.html' : url.pathname.slice(1);
      const html = await readFile(path.join(here, 'public', file));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(html);
    }
    const STATIC = { '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
    const ext = path.extname(url.pathname);
    if (STATIC[ext] && !url.pathname.includes('..')) {
      try {
        const file = await readFile(path.join(here, 'public', url.pathname));
        // Versioned files (?v=...) can be kept for a long time; anything else is checked again every time,
        // so a phone never keeps an old logo, colours or menu.
        const cc = /(^|[?&])v=/.test(url.search) ? 'public, max-age=31536000, immutable' : 'no-cache';
        res.writeHead(200, { 'Content-Type': STATIC[ext], 'Cache-Control': cc });
        return res.end(file);
      } catch {
        res.writeHead(404);
        return res.end('Not found');
      }
    }
    if (url.pathname === '/ops.html') {
      const html = await readFile(path.join(here, 'public', 'ops.html'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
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

// One test to each phone that has never had a recorded send yet, so its push service's answer shows in /api/push/health.
setTimeout(async () => {
  try {
    if (!(await pushSetup())) return;
    const subs = await sb('GET', 'app_records', { query: '?col=eq.pushsubs&select=id,data&limit=500' });
    for (const r of subs) if (r.data && r.data.sub && !r.data.dead && !r.data.last) await notify('إشعار تجربة', 'لو الرسالة دي وصلتك، يبقى إشعارات RTC Fleet شغالة على الموبايل ده.', '/', r.id);
  } catch (e) { console.error('startup push test failed', e); }
}, 8000);

// Once (Hussein's yes on Dec 31): the GS4 Max is an SUV, not a sedan. Only the type changes; a flag keeps it from running again.
setTimeout(async () => {
  try {
    const cfg = await sb('GET', 'app_records', { query: '?col=eq.pushcfg&id=eq.migrations&select=data' });
    const c = (cfg[0] && cfg[0].data) || {};
    if (c.gacTypeSet) return;
    const gac = await gacVehicleId();
    if (!gac) return;
    const v = await sb('GET', 'app_records', { query: `?col=eq.vehicles&id=eq.${encodeURIComponent(gac)}&select=data&limit=1` });
    const d = v[0] && v[0].data;
    if (d && (!d.type || d.type === 'سيدان')) await sb('POST', 'app_records', { body: { col: 'vehicles', id: gac, data: { ...d, type: 'SUV' }, updated_at: new Date().toISOString() }, prefer: 'resolution=merge-duplicates,return=minimal' });
    await sb('POST', 'app_records', { body: { col: 'pushcfg', id: 'migrations', data: { ...c, gacTypeSet: true }, updated_at: new Date().toISOString() }, prefer: 'resolution=merge-duplicates,return=minimal' });
  } catch (e) { console.error('gac type set failed', e); }
}, 10000);
