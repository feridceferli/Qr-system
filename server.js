const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { Pool } = require('pg');
const QRCode = require('qrcode');

const token = () => crypto.randomBytes(18).toString('hex');
const initial = {
  tables: [],
  orders: [],
  onlinePayments: false,
  menu: [
    { id: 'burger', name: 'Ev burgeri', category: 'Əsas yeməklər', description: 'Mal əti, çedar, turşu xiyar və ev sousu', price: 1250, minutes: 18, active: true },
    { id: 'pasta', name: 'Göbələkli pasta', category: 'Əsas yeməklər', description: 'Qaymaqlı göbələk sousu və parmezan', price: 1400, minutes: 20, active: true },
    { id: 'salad', name: 'Sezar salatı', category: 'Salatlar', description: 'Toyuq filesi, kahı, parmezan və kruton', price: 950, minutes: 12, active: true },
    { id: 'cake', name: 'San Sebastian', category: 'Desertlər', description: 'Kremli çizkeyk və şokolad sousu', price: 800, minutes: 8, active: true },
    { id: 'lemonade', name: 'Nanəli limonad', category: 'İçkilər', description: 'Təzə limon, nanə və buz', price: 550, minutes: 5, active: true }
  ]
};
const sampleIngredients = {
  burger: 'Burger çörəyi, mal əti, çedar, turşu xiyar, ev sousu',
  pasta: 'Makaron, göbələk, qaymaq, parmezan',
  salad: 'Toyuq filesi, kahı, parmezan, kruton, Sezar sousu',
  cake: 'Krem pendir, qaymaq, yumurta, şəkər, şokolad sousu',
  lemonade: 'Limon, nanə, buz'
};
const maxPhotoSize = 160 * 1024;
const sampleFor = item => initial.menu.find(sample => sample.id === item.id && sample.name === item.name);
function displayMenuItem({ photo, ...item }) {
  const sample = sampleFor(item);
  return { ...item, ingredients: item.ingredients ?? (sample && sample.description === item.description ? sampleIngredients[item.id] : ''),
    image: photo ? '/food/' + item.id + '/' + photo.version + '.jpg' : sample ? '/food/' + item.id + '.webp' : null };
}

const pool = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL }) : null;
let sqlite;
async function setup() {
  if (pool) {
    await pool.query('CREATE TABLE IF NOT EXISTS restaurant_state (id integer PRIMARY KEY, data jsonb NOT NULL)');
    await pool.query('INSERT INTO restaurant_state VALUES (1, $1) ON CONFLICT DO NOTHING', [JSON.stringify(initial)]);
    return;
  }
  const directory = process.env.DATA_DIR || path.join(__dirname, 'data');
  fs.mkdirSync(directory, { recursive: true });
  sqlite = new DatabaseSync(path.join(directory, 'restaurant.sqlite'));
  sqlite.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY, data TEXT NOT NULL)');
  sqlite.prepare('INSERT OR IGNORE INTO state VALUES (1, ?)').run(JSON.stringify(initial));
}
async function state(action, write = false) {
  if (!pool) {
    if (write) sqlite.exec('BEGIN IMMEDIATE');
    try {
      const data = JSON.parse(sqlite.prepare('SELECT data FROM state WHERE id = 1').get().data);
      const result = action(data);
      if (write) {
        sqlite.prepare('UPDATE state SET data = ? WHERE id = 1').run(JSON.stringify(data));
        sqlite.exec('COMMIT');
      }
      return result;
    } catch (error) {
      if (write) sqlite.exec('ROLLBACK');
      throw error;
    }
  }
  if (!write) return action((await pool.query('SELECT data FROM restaurant_state WHERE id = 1')).rows[0].data);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const data = (await client.query('SELECT data FROM restaurant_state WHERE id = 1 FOR UPDATE')).rows[0].data;
    const result = action(data);
    await client.query('UPDATE restaurant_state SET data = $1 WHERE id = 1', [JSON.stringify(data)]);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

const password = process.env.ADMIN_PASSWORD;
if (!password || password.length < 12) throw new Error('ADMIN_PASSWORD must have at least 12 characters');
const production = process.env.NODE_ENV === 'production';
const sessionKey = process.env.SESSION_SECRET || password;
const authCookie = (value, age) => `admin=${value}; HttpOnly; SameSite=Strict; Path=/api; Max-Age=${age}${production ? '; Secure' : ''}`;
const sign = value => crypto.createHmac('sha256', sessionKey).update(value).digest('hex');
const same = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());
const limits = new Map();
const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

function fail(status, message) { throw Object.assign(new Error(message), { status }); }
function limited(key, max, interval) {
  const now = Date.now();
  if (limits.size > 1000) for (const [id, record] of limits) if (record.until < now) limits.delete(id);
  const record = limits.get(key) || {};
  if (!(record.until > now)) Object.assign(record, { count: 0, until: now + interval });
  limits.set(key, record);
  if (++record.count > max) fail(429, 'Çox sayda cəhd. Bir az sonra yenidən yoxlayın.');
}
function isAdmin(req) {
  const match = /(?:^|; )admin=(\d+)\.([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '');
  return match && Number(match[1]) > Date.now() && same(sign(match[1]), match[2]);
}
async function payload(req, limit = 16000, allowForm = false) {
  const type = (req.headers['content-type'] || '').split(';')[0];
  if (type !== 'application/json' && !(allowForm && type === 'application/x-www-form-urlencoded')) fail(415, 'Məlumat formatı dəstəklənmir.');
  let body = '';
  for await (const part of req) {
    body += part;
    if (body.length > limit) fail(413, 'Məlumat çox böyükdür.');
  }
  if (type === 'application/x-www-form-urlencoded') return Object.fromEntries(new URLSearchParams(body));
  let data;
  try { data = JSON.parse(body); } catch { fail(400, 'Məlumatı oxumaq mümkün olmadı.'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, 'Məlumat yanlışdır.');
  return data;
}
const clean = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const statuses = { new: ['preparing', 'cancelled'], preparing: ['preparing', 'ready', 'cancelled'], ready: ['served'], served: [], cancelled: [] };
const publicOrder = ({ requestId, tableId, ...order }) => order;

const epointPublic = process.env.EPOINT_PUBLIC_KEY;
const epointPrivate = process.env.EPOINT_PRIVATE_KEY;
const epointReady = Boolean(epointPublic && epointPrivate);
const paymentOrigin = 'https://epoint.az';
const widgetRequests = new Map();
const paymentConfig = data => ({ configured: epointReady, enabled: epointReady && data.onlinePayments === true });
const signEpoint = data => crypto.createHash('sha1').update(epointPrivate + data + epointPrivate).digest('base64');

async function createWidget(orderId, total) {
  const data = Buffer.from(JSON.stringify({ public_key: epointPublic, amount: total / 100,
    order_id: orderId, description: 'Masa Menyu #' + orderId.slice(0, 6).toUpperCase() })).toString('base64');
  try {
    const response = await fetch(paymentOrigin + '/api/1/token/widget', { method: 'POST',
      body: new URLSearchParams({ data, signature: signEpoint(data) }), signal: AbortSignal.timeout(9000), redirect: 'error' });
    if (!response.ok) throw new Error();
    const result = await response.json();
    const url = new URL(result.widget_url);
    if (result.status !== 'success' || url.origin !== paymentOrigin || !url.pathname.startsWith('/api/1/token/widget/') || url.username || url.password) throw new Error();
    return url.href;
  } catch {
    fail(502, 'Ödəniş səhifəsi açıla bilmədi. Bir qədər sonra yenidən yoxlayın.');
  }
}

async function onlineCheckout(orderId) {
  const order = await state(data => {
    const order = data.orders.find(entry => entry.id === orderId);
    if (!order) fail(404, 'Sifariş tapılmadı.');
    if (order.bill?.payment === 'online' && order.bill.paid) return order;
    if (order.bill && order.bill.payment !== 'online') fail(409, 'Bu sifariş üçün hesab artıq istənilib.');
    if (!order.bill && !paymentConfig(data).enabled) fail(503, 'Onlayn ödəniş hazırda bağlıdır.');
    if (!epointReady) fail(503, 'Onlayn ödəniş hazırda əlçatan deyil.');
    if (!['ready', 'served'].includes(order.status)) fail(409, 'Onlayn ödəniş sifariş hazır olanda açılır.');
    if (!order.bill && !data.tables.some(table => table.id === order.tableId && table.active)) fail(409, 'Bu masa aktiv deyil.');
    order.bill ??= { payment: 'online', requested: Date.now(), paid: null };
    return order;
  }, true);
  if (order.bill.paid || order.bill.widget) return order.bill;
  if (!widgetRequests.has(orderId)) {
    const request = (async () => {
      const widget = await createWidget(orderId, order.total);
      return state(data => {
        const bill = data.orders.find(entry => entry.id === orderId).bill;
        bill.widget ??= widget;
        return bill;
      }, true);
    })().finally(() => widgetRequests.delete(orderId));
    widgetRequests.set(orderId, request);
  }
  return widgetRequests.get(orderId);
}

async function api(req, res, url) {
  const [, , route, id, extra] = url.pathname.split('/');
  const method = req.method;
  const ip = production ? (req.headers['x-forwarded-for'] || '').split(',').at(-1).trim() : req.socket.remoteAddress;
  if (route === 'health' && method === 'GET') return { ok: true };
  if (route === 'login' && method === 'POST') {
    limited('login:' + ip, 10, 600000);
    const body = await payload(req);
    if (typeof body.password !== 'string' || !same(body.password, password)) fail(401, 'Şifrə yanlışdır.');
    const expiry = String(Date.now() + 43200000);
    res.setHeader('Set-Cookie', authCookie(expiry + '.' + sign(expiry), 43200));
    return { ok: true };
  }
  if (route === 'logout' && method === 'POST') {
    await payload(req);
    res.setHeader('Set-Cookie', authCookie('', 0));
    return { ok: true };
  }
  if (route === 'table' && method === 'GET') return state(data => {
    const table = data.tables.find(entry => entry.id === id && entry.active);
    if (!table) fail(404, 'Bu masa aktiv deyil. Masanın QR kodunu yenidən yoxlayın.');
    return { name: table.name, menu: data.menu.filter(item => item.active).map(displayMenuItem) };
  });
  if (route === 'order' && method === 'GET') return state(data => {
    const order = data.orders.find(entry => entry.id === id);
    if (!order) fail(404, 'Sifariş tapılmadı.');
    return { ...publicOrder(order), onlinePaymentAvailable: paymentConfig(data).enabled };
  });
  if (route === 'payment-callback' && method === 'POST') {
    if (!epointReady) fail(503, 'Ödəniş xidməti hazır deyil.');
    const body = await payload(req, 32000, true);
    if (typeof body.data !== 'string' || typeof body.signature !== 'string'
      || !same(signEpoint(body.data), body.signature)) fail(403, 'İmza yanlışdır.');
    let result;
    try { result = JSON.parse(Buffer.from(body.data, 'base64').toString('utf8')); }
    catch { fail(400, 'Ödəniş məlumatı yanlışdır.'); }
    if (result?.status !== 'success') return { ok: true };
    return state(data => {
      const order = data.orders.find(entry => entry.id === result.order_id);
      if (order?.bill?.payment !== 'online') fail(404, 'Ödəniş tapılmadı.');
      const amount = typeof result.amount === 'number' || typeof result.amount === 'string' ? Number(result.amount) : NaN;
      if (amount !== order.total / 100 || (result.currency && result.currency !== 'AZN')
        || typeof result.transaction !== 'string' || !result.transaction) fail(400, 'Ödəniş məlumatı uyğun gəlmir.');
      if (order.bill.paid && order.bill.transaction !== result.transaction) fail(409, 'Başqa əməliyyat artıq təsdiqlənib.');
      order.bill.transaction = result.transaction;
      order.bill.paid ??= Date.now();
      return { ok: true };
    }, true);
  }
  if (route === 'bill' && method === 'POST') {
    limited('bill:' + ip, 30, 60000);
    const { payment } = await payload(req);
    if (payment === 'online') return onlineCheckout(id);
    if (payment !== 'cash') fail(400, 'Ödəniş üsulunu seçin.');
    return state(data => {
      const order = data.orders.find(entry => entry.id === id);
      if (!order) fail(404, 'Sifariş tapılmadı.');
      if (order.status === 'cancelled') fail(409, 'Ləğv edilmiş sifariş üçün hesab istəmək olmur.');
      if (order.bill) return order.bill;
      if (!data.tables.some(table => table.id === order.tableId && table.active)) fail(409, 'Bu masa aktiv deyil.');
      order.bill = { payment, requested: Date.now(), paid: null };
      return order.bill;
    }, true);
  }
  if (route === 'order' && method === 'POST') {
    limited('order:' + ip, 45, 60000);
    const body = await payload(req);
    return state(data => {
      if (!/^[0-9a-f-]{36}$/i.test(body.requestId || '')) fail(400, 'Sifariş açarı yanlışdır.');
      const previous = data.orders.find(entry => entry.requestId === body.requestId && entry.tableId === id);
      if (previous) return publicOrder(previous);
      const table = data.tables.find(entry => entry.id === id && entry.active);
      if (!table) fail(404, 'Bu masa aktiv deyil.');
      if (!Array.isArray(body.items) || !body.items.length || body.items.length > 30) fail(400, 'Səbəti yoxlayın.');
      const seen = new Set();
      const items = body.items.map(selection => {
        const product = data.menu.find(entry => entry.id === selection?.id && entry.active);
        if (!product || !integer(selection.quantity, 1, 20) || seen.has(product.id)) fail(400, 'Səbətdəki məhsulları yenidən yoxlayın.');
        seen.add(product.id);
        return { name: product.name, price: product.price, quantity: selection.quantity, minutes: product.minutes };
      });
      const now = Date.now();
      const order = { id: token(), requestId: body.requestId, tableId: table.id, table: table.name,
        items, note: clean(body.note, 250), total: items.reduce((total, item) => total + item.price * item.quantity, 0),
        status: 'new', created: now, eta: now + Math.max(...items.map(item => item.minutes)) * 60000 };
      data.orders.unshift(order);
      return publicOrder(order);
    }, true);
  }
  if (route !== 'admin') fail(404, 'Səhifə tapılmadı.');
  if (!isAdmin(req)) fail(401, 'Panelə daxil olun.');
  if (method === 'GET' && !id) return state(data => ({ ...data,
    paymentSettings: paymentConfig(data),
    menu: data.menu.map(displayMenuItem),
    orders: data.orders.filter((order, index) => index < 100 || ['new', 'preparing', 'ready'].includes(order.status)
      || (order.bill && !order.bill.paid && order.status !== 'cancelled')).map(publicOrder)
  }));
  if (method === 'POST') {
    const body = await payload(req, id === 'menu' ? Math.ceil(maxPhotoSize / 3) * 4 + 12000 : undefined);
    return state(data => {
      if (id === 'table') {
        const name = clean(body.name, 40);
        const existing = data.tables.find(entry => entry.id === extra);
        if (extra && !existing) fail(404, 'Masa tapılmadı.');
        if (!name || data.tables.some(table => table.name.toLocaleLowerCase('az') === name.toLocaleLowerCase('az') && table !== existing)) fail(400, 'Masa üçün fərqli ad yazın.');
        const table = { id: existing?.id || token(), name, active: body.active !== false };
        if (existing) Object.assign(existing, table);
        else data.tables.push(table);
        return table;
      }
      if (id === 'menu') {
        const existing = data.menu.find(entry => entry.id === extra);
        if (extra && !existing) fail(404, 'Məhsul tapılmadı.');
        const name = clean(body.name, 80);
        const category = clean(body.category, 40);
        if (!name || !category || !integer(body.price, 1, 10000000) || !integer(body.minutes, 1, 240)) fail(400, 'Adı, kateqoriyanı, qiyməti və müddəti yoxlayın.');
        const ingredients = clean(body.ingredients ?? (existing && displayMenuItem(existing).ingredients), 600);
        let photo = existing?.photo;
        if (body.photo !== undefined) {
          if (typeof body.photo !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(body.photo)) fail(400, 'Şəkil yanlışdır.');
          const bytes = Buffer.from(body.photo, 'base64');
          if (bytes.length > maxPhotoSize || bytes.length < 5 || bytes[0] !== 255 || bytes[1] !== 216 || bytes.at(-2) !== 255 || bytes.at(-1) !== 217) fail(400, 'Şəkil JPEG formatında və 160 KB-dan kiçik olmalıdır.');
          photo = { data: body.photo, version: token() };
        }
        const item = { id: existing?.id || token(), name, category, description: clean(body.description, 160), ingredients, photo, price: body.price, minutes: body.minutes, active: body.active !== false };
        if (item.active && !ingredients) fail(400, 'Yeməyin tərkibini yazın.');
        if (item.active && !displayMenuItem(item).image) fail(400, 'Yemək üçün şəkil seçin.');
        if (existing) Object.assign(existing, item);
        else data.menu.push(item);
        return displayMenuItem(item);
      }
      if (id === 'payment-settings') {
        if (typeof body.enabled !== 'boolean') fail(400, 'Ödəniş ayarı yanlışdır.');
        if (body.enabled && !epointReady) fail(409, 'Əvvəlcə Render-də Epoint açarlarını quraşdırın.');
        data.onlinePayments = body.enabled;
        return paymentConfig(data);
      }
      if (id === 'bill') {
        const order = data.orders.find(entry => entry.id === extra);
        if (!order?.bill || order.status === 'cancelled') fail(404, 'Hesab sorğusu tapılmadı.');
        if (order.bill.payment === 'online') fail(409, 'Onlayn ödənişi Epoint təsdiqləyir.');
        order.bill.paid ??= Date.now();
        return order.bill;
      }
      if (id === 'order') {
        const order = data.orders.find(entry => entry.id === extra);
        if (!order) fail(404, 'Sifariş tapılmadı.');
        if (!statuses[order.status].includes(body.status)) fail(409, 'Sifarişin vəziyyəti dəyişib. Paneli yeniləyin.');
        if (body.status === 'preparing') {
          if (!integer(body.minutes, 1, 240)) fail(400, 'Hazırlıq müddəti 1–240 dəqiqə olmalıdır.');
          order.eta = Date.now() + body.minutes * 60000;
        }
        order.status = body.status;
        return publicOrder(order);
      }
      fail(404, 'Səhifə tapılmadı.');
    }, true);
  }
  fail(404, 'Səhifə tapılmadı.');
}

const files = { '/app.js': 'text/javascript', '/style.css': 'text/css', '/manifest.webmanifest': 'application/manifest+json', '/sw.js': 'text/javascript', '/icon.png': 'image/png' };
const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' blob:; frame-src https://epoint.az; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store');
      const result = await api(req, res, url);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      return res.end(JSON.stringify(result));
    }
    const samplePhoto = /^\/food\/(burger|pasta|salad|cake|lemonade)\.webp$/.exec(url.pathname);
    if (samplePhoto && req.method === 'GET') {
      res.setHeader('Content-Type', 'image/webp');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.end(fs.readFileSync(path.join(__dirname, 'public', 'food', samplePhoto[1] + '.webp')));
    }
    const uploadedPhoto = /^\/food\/([a-z0-9]{1,36})\/([a-f0-9]{36})\.jpg$/.exec(url.pathname);
    if (uploadedPhoto && req.method === 'GET') {
      const photo = await state(data => data.menu.find(item => item.id === uploadedPhoto[1])?.photo);
      if (!photo || photo.version !== uploadedPhoto[2]) fail(404, 'Şəkil tapılmadı.');
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.end(Buffer.from(photo.data, 'base64'));
    }
    const qr = /^\/qr\/([a-f0-9]{36})\.svg$/.exec(url.pathname);
    if (qr && req.method === 'GET') {
      if (!await state(data => data.tables.some(table => table.id === qr[1]))) fail(404, 'Masa tapılmadı.');
      const origin = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${process.env.PORT || 3000}`;
      const svg = await QRCode.toString(new URL('/m/' + qr[1], origin).href, { type: 'svg', margin: 4, errorCorrectionLevel: 'M' });
      res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
      return res.end(svg);
    }
    const asset = files[url.pathname];
    if (!asset && !/^\/(?:admin\/?|m\/[a-f0-9]{36}|sifarish\/[a-f0-9]{36})?$/.test(url.pathname)) fail(404, 'Səhifə tapılmadı.');
    res.setHeader('Content-Type', asset ? asset + (asset.startsWith('image/') ? '' : '; charset=utf-8') : 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    const file = asset ? url.pathname.slice(1) : 'index.html';
    res.end(fs.readFileSync(path.join(__dirname, 'public', file)));
  } catch (error) {
    if (!error.status) console.error(error);
    res.statusCode = error.status || 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: error.status ? error.message : 'Əməliyyat baş tutmadı. Yenidən yoxlayın.' }));
  }
});
server.requestTimeout = 15000;
setup().then(() => server.listen(process.env.PORT || 3000, '0.0.0.0')).catch(error => { console.error(error); process.exit(1); });
