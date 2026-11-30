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
    const rows = await sb('GET', 'app_users', { query: `?username=eq.${encodeURIComponent(username || '')}&select=*` });
    const u = rows[0];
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
