const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { Pool } = require('pg');
const QRCode = require('qrcode');

const recording = process.env.RECORDING_MODE === '1'
  && (process.env.NODE_ENV !== 'production' || process.env.RENDER_SERVICE_NAME === 'masa-menyu-studio');
const studioTables = [1, 2, 7].map(number => ({
  id: String(number).padStart(36, '0'), name: 'Masa ' + number, active: true
}));
const token = () => crypto.randomBytes(18).toString('hex');
const initial = {
  tables: recording ? studioTables : [],
  orders: [],
  onlinePayments: false,
  reservations: [],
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

const pool = !recording && process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL }) : null;
let sqlite;
async function setup() {
  const seed = process.env.RESTAURANT_BOOTSTRAP
    ? JSON.parse(process.env.RESTAURANT_BOOTSTRAP) : null;
  if (seed && (!Array.isArray(seed.tables) || !Array.isArray(seed.menu))) {
    throw new Error('RESTAURANT_BOOTSTRAP requires tables and menu arrays');
  }
  const initialData = JSON.stringify(seed ? {
    ...initial,
    tables: seed.tables,
    menu: seed.menu,
    orders: seed.orders ?? [],
    reservations: seed.reservations ?? [],
    serviceFeeBasisPoints: seed.serviceFeeBasisPoints,
    onlinePayments: seed.onlinePayments === true
  } : initial);
  if (pool) {
    await pool.query('CREATE TABLE IF NOT EXISTS restaurant_state (id integer PRIMARY KEY, data jsonb NOT NULL)');
    await pool.query('INSERT INTO restaurant_state VALUES (1, $1) ON CONFLICT DO NOTHING', [initialData]);
    return;
  }
  const directory = process.env.DATA_DIR || path.join(__dirname, 'data');
  fs.mkdirSync(directory, { recursive: true });
  sqlite = new DatabaseSync(path.join(directory, 'restaurant.sqlite'));
  sqlite.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY, data TEXT NOT NULL)');
  sqlite.prepare('INSERT OR IGNORE INTO state VALUES (1, ?)').run(initialData);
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
const staffRoles = ['cashier', 'kitchen'];
const staffVersion = credential => credential?.hash || '';
const derivePassword = (value, salt) => new Promise((resolve, reject) => {
  crypto.scrypt(value, salt, 32, (error, key) => error ? reject(error) : resolve(key.toString('hex')));
});
async function authenticatedRole(req) {
  const cookie = req.headers.cookie || '';
  const legacy = /(?:^|; )admin=(\d+)\.([a-f0-9]{64})(?:;|$)/.exec(cookie);
  if (legacy && Number(legacy[1]) > Date.now() && same(sign(legacy[1]), legacy[2])) return 'admin';
  const match = /(?:^|; )admin=(admin|cashier|kitchen)\.(\d+)\.([a-f0-9]{64})(?:;|$)/.exec(cookie);
  if (!match || Number(match[2]) <= Date.now()) return null;
  const [, role, expiry, signature] = match;
  const version = role === 'admin' ? '' : await state(data => staffVersion(data.staffCredentials?.[role]));
  if (role !== 'admin' && !version) return null;
  return same(sign(role + '.' + expiry + '.' + version), signature) ? role : null;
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
const epointReady = !recording && Boolean(epointPublic && epointPrivate);
const recordingWallet = payment => recording && ['apple', 'google'].includes(payment);
const paymentOrigin = 'https://epoint.az';
const checkoutRequests = new Map();
const onlineMethod = payment => payment === 'online' || payment === 'card';
const serviceRate = data => data.serviceFeeBasisPoints ?? (recording ? 500 : 1000);
const serviceFee = (subtotal, basisPoints) => Math.round(subtotal * basisPoints / 10000);
const amountDue = order => order.total + (order.bill?.tip ?? 0);
const paymentConfig = data => ({ configured: epointReady, enabled: epointReady && data.onlinePayments === true || recording });
const signEpoint = data => crypto.createHash('sha1').update(epointPrivate + data + epointPrivate).digest('base64');

async function createCheckout(order) {
  const card = order.bill.payment === 'card';
  const origin = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL;
  const returnUrl = origin ? new URL('/sifarish/' + order.id, origin).href : undefined;
  const data = Buffer.from(JSON.stringify({ public_key: epointPublic, amount: amountDue(order) / 100,
    order_id: order.id, description: 'Masa Menyu #' + order.id.slice(0, 6).toUpperCase(),
    ...(card ? { currency: 'AZN', language: 'az', success_redirect_url: returnUrl, error_redirect_url: returnUrl } : {}) })).toString('base64');
  try {
    const response = await fetch(paymentOrigin + '/api/1/' + (card ? 'request' : 'token/widget'), {
      method: 'POST', body: new URLSearchParams({ data, signature: signEpoint(data) }),
      signal: AbortSignal.timeout(9000), redirect: 'error'
    });
    if (!response.ok) throw new Error();
    const result = await response.json();
    const url = new URL(card ? result.redirect_url : result.widget_url);
    if (result.status !== 'success' || url.protocol !== 'https:' || url.username || url.password) throw new Error();
    if (!card && (url.origin !== paymentOrigin || !url.pathname.startsWith('/api/1/token/widget/'))) throw new Error();
    if (card && (typeof result.transaction !== 'string' || !result.transaction)) throw new Error();
    return card ? { redirect: url.href, providerTransaction: result.transaction } : { widget: url.href };
  } catch {
    fail(502, 'Ödəniş səhifəsi açıla bilmədi. Bir qədər sonra yenidən yoxlayın.');
  }
}

async function requestBill(orderId, payment, tip) {
  const order = await state(data => {
    const order = data.orders.find(entry => entry.id === orderId);
    if (!order) fail(404, 'Sifariş tapılmadı.');
    if (order.status !== 'served') fail(409, 'Ödəniş sifariş masaya təqdim ediləndən sonra açılır.');
    if (order.bill && (order.bill.payment !== payment || (order.bill.tip ?? 0) !== tip)) fail(409, 'Hesab sorğusu artıq göndərilib.');
    if (!order.bill) {
      if (!data.tables.some(table => table.id === order.tableId && table.active)) fail(409, 'Bu masa aktiv deyil.');
      if (onlineMethod(payment) && !paymentConfig(data).enabled) fail(503, 'Onlayn ödəniş hazırda bağlıdır.');
      order.bill = { payment, tip, requested: Date.now(), paid: null };
    }
    if (recordingWallet(payment)) order.bill.paid ??= Date.now();
    return order;
  }, true);
  if (!onlineMethod(payment) || order.bill.paid || order.bill.widget || order.bill.redirect) return order.bill;
  if (!epointReady) fail(503, 'Onlayn ödəniş hazırda əlçatan deyil.');
  if (!checkoutRequests.has(orderId)) {
    const request = (async () => {
      const checkout = await createCheckout(order);
      return state(data => {
        const bill = data.orders.find(entry => entry.id === orderId).bill;
        Object.assign(bill, checkout);
        return bill;
      }, true);
    })().finally(() => checkoutRequests.delete(orderId));
    checkoutRequests.set(orderId, request);
  }
  return checkoutRequests.get(orderId);
}

const reservationLength = 2 * 60 * 60 * 1000;
const dayLength = 24 * 60 * 60 * 1000;
const bakuOffset = 4 * 60 * 60 * 1000;
const bookingTableId = table => crypto.createHash('sha256').update('reservation:' + table.id).digest('hex');
const dateInBaku = time => new Date(time + bakuOffset).toISOString().slice(0, 10);
const liveReservation = booking => booking.status === 'confirmed' || booking.status === 'pending';
const overlaps = (start, end, otherStart, otherEnd) => start < otherEnd && end > otherStart;
function dayStart(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) fail(400, 'Tarixi seçin.');
  const start = Date.parse(date + 'T00:00:00+04:00');
  if (!Number.isFinite(start) || dateInBaku(start) !== date) fail(400, 'Tarix yanlışdır.');
  return start;
}
function mobile(value) {
  const number = clean(value, 40).replace(/[ ()-]/g, '');
  if (/^0\d{9}$/.test(number)) return '+994' + number.slice(1);
  if (/^994\d{9}$/.test(number)) return '+' + number;
  if (/^\+[1-9]\d{7,14}$/.test(number) && (!number.startsWith('+994') || number.length === 13)) return number;
  fail(400, 'Mobil nömrəni 050 123 45 67 və ya +994 50 123 45 67 formatında yazın.');
}

function openVisit(data, table, now) {
  const visits = data.visits ??= [];
  const current = visits.find(visit => visit.tableId === table.id && !visit.closed);
  if (current) return current;
  const visit = { id: token(), tableId: table.id, table: table.name, opened: now, closed: null };
  for (const order of data.orders) {
    if (order.tableId === table.id && !order.visitId && order.status !== 'cancelled' && !order.bill?.paid) order.visitId = visit.id;
  }
  visits.unshift(visit);
  return visit;
}
function report(data, now) {
  const today = dayStart(dateInBaku(now));
  const local = new Date(now + bakuOffset);
  const week = today - ((local.getUTCDay() + 6) % 7) * dayLength;
  const month = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - bakuOffset;
  const lastMonth = Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - 1, 1) - bakuOffset;
  const paid = data.orders.filter(order => Number.isFinite(order.bill?.paid) && order.bill.paid <= now);
  function totals(start, end) {
    const result = { receipts: 0, sales: 0, fees: 0, tips: 0, total: 0, methods: {} };
    for (const order of paid) {
      if (order.bill.paid < start || order.bill.paid >= end) continue;
      result.receipts++;
      result.sales += order.subtotal ?? order.total;
      result.fees += order.serviceFee ?? 0;
      result.tips += order.bill.tip ?? 0;
      result.total += amountDue(order);
      const method = order.bill.payment;
      result.methods[method] = (result.methods[method] ?? 0) + amountDue(order);
    }
    return result;
  }
  return {
    today: totals(today, now + 1), week: totals(week, now + 1), month: totals(month, now + 1),
    lastMonth: totals(lastMonth, month), monthStart: month, lastMonthStart: lastMonth
  };
}
function visitOverview(data, now) {
  const today = dayStart(dateInBaku(now));
  return (data.visits ?? []).filter(visit => !visit.closed || visit.closed >= today).map(visit => {
    const orders = data.orders.filter(order => order.visitId === visit.id && order.status !== 'cancelled');
    const receipts = orders.filter(order => order.bill?.paid).map(order => ({
      number: order.id.slice(0, 6).toUpperCase(), paid: order.bill.paid, payment: order.bill.payment, amount: amountDue(order)
    }));
    return { ...visit, today: visit.opened >= today, receipts, unpaid: orders.length - receipts.length };
  });
}
const kitchenOrder = ({ id, table, items, note, status, created, eta }) => ({
  id, table, items: items.map(({name, quantity}) => ({name, quantity})), note, status, created, eta
});
function staffDashboard(data, role) {
  const orders = data.orders.filter((order, index) => index < 100 || ['new', 'preparing', 'ready'].includes(order.status)
    || (!order.bill?.paid && order.status !== 'cancelled'));
  if (role === 'kitchen') return { role, recording, orders: orders.filter(order => ['new', 'preparing', 'ready'].includes(order.status)).map(kitchenOrder) };
  const now = Date.now();
  const view = { role, recording, orders: orders.map(publicOrder), tables: data.tables, visits: visitOverview(data, now), report: report(data, now), durableStorage: Boolean(pool || process.env.RENDER_DISK_PATH) };
  if (role === 'cashier') return view;
  return { ...view,
    staffConfigured: Object.fromEntries(staffRoles.map(role => [role, Boolean(data.staffCredentials?.[role])])),
    paymentSettings: { ...paymentConfig(data), serviceFeeBasisPoints: serviceRate(data) },
    reservations: (data.reservations ?? []).filter(row => row.end > now).sort((a, b) => a.start - b.start),
    menu: data.menu.map(displayMenuItem)
  };
}

async function api(req, res, url) {
  const [, , route, id, extra] = url.pathname.split('/');
  const method = req.method;
  const ip = production ? (req.headers['x-forwarded-for'] || '').split(',').at(-1).trim() : req.socket.remoteAddress;
  if (route === 'health' && method === 'GET') return { ok: true };
  if (recording && route === 'studio-order' && method === 'POST') {
    limited('studio-order:' + ip, 24, 60000);
    await payload(req);
    return state(data => {
      const table = data.tables.find(table => table.active && table.id === studioTables.at(-1).id) || data.tables.find(table => table.active);
      if (!table) fail(409, 'Ödəniş üçün aktiv masa seçilməyib.');
      const items = initial.menu.filter(item => ['burger', 'salad'].includes(item.id))
        .map(({ name, price, minutes }) => ({ name, price, minutes, quantity: 1 }));
      const subtotal = items.reduce((amount, item) => amount + item.price, 0);
      const serviceFeeBasisPoints = serviceRate(data);
      const fee = serviceFee(subtotal, serviceFeeBasisPoints);
      const order = { id: token(), tableId: table.id, table: table.name, items, status: 'served',
        subtotal, serviceFee: fee, serviceFeeBasisPoints, total: subtotal + fee, created: Date.now() };
      data.orders.unshift(order);
      return { id: order.id, tableId: table.id };
    }, true);
  }
  if (route === 'login' && method === 'POST') {
    limited('login:' + ip, 10, 600000);
    const body = await payload(req);
    const role = body.role ?? 'admin';
    if (typeof body.password !== 'string' || body.password.length > 256) fail(401, 'Şifrə yanlışdır.');
    let version = '';
    if (role === 'admin') {
      if (!same(body.password, password)) fail(401, 'Şifrə yanlışdır.');
    } else {
      if (!staffRoles.includes(role)) fail(401, 'Giriş yanlışdır.');
      const credential = await state(data => data.staffCredentials?.[role]);
      if (!credential || !same(await derivePassword(body.password, credential.salt), credential.hash)) fail(401, 'Şifrə yanlışdır və ya giriş hələ qurulmayıb.');
      version = staffVersion(credential);
    }
    const expiry = String(Date.now() + 43200000);
    res.setHeader('Set-Cookie', authCookie(role + '.' + expiry + '.' + sign(role + '.' + expiry + '.' + version), 43200));
    return { ok: true };
  }
  if (route === 'logout' && method === 'POST') {
    await payload(req);
    res.setHeader('Set-Cookie', authCookie('', 0));
    return { ok: true };
  }
  if (route === 'availability' && method === 'GET') {
    const now = Date.now();
    const today = dateInBaku(now);
    const lastDay = dateInBaku(now + 30 * dayLength);
    const date = url.searchParams.get('date') ?? today;
    const start = dayStart(date);
    if (date < today || date > lastDay) fail(400, 'Növbəti 30 gün üçün tarix seçin.');
    return state(data => ({
      date, today, lastDay, durationMinutes: reservationLength / 60000,
      tables: data.tables.filter(table => table.active).map(table => ({
        id: bookingTableId(table), name: table.name, ...(recording ? { menuPath: '/m/' + table.id } : {}), occupiedUntil: table.occupiedUntil > now ? table.occupiedUntil : null,
        occupiedNow: (data.visits ?? []).some(visit => visit.tableId === table.id && !visit.closed),
        reservedNow: date === today && (data.reservations ?? []).some(booking => booking.tableId === table.id
          && booking.status === 'confirmed' && booking.start <= now && now < booking.end),
        slots: (data.reservations ?? [])
          .filter(booking => booking.tableId === table.id && liveReservation(booking) && booking.end > now
            && overlaps(start, start + dayLength, booking.start, booking.end))
          .sort((a, b) => a.start - b.start)
          .map(({ start, end, status }) => ({ start, end, status }))
      }))
    }));
  }
  if (route === 'reservation' && method === 'POST') {
    limited('reservation:' + ip, 20, 600000);
    const body = await payload(req);
    const date = dayStart(body.date);
    if (typeof body.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(body.time)) fail(400, 'Saatı seçin.');
    const phone = recording ? '+994500000000' : mobile(body.phone);
    if (typeof body.requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(body.requestId)) fail(400, 'Sorğunu yenidən göndərin.');
    const start = Date.parse(body.date + 'T' + body.time + ':00+04:00');
    const end = start + reservationLength;
    return state(data => {
      const bookings = data.reservations ??= [];
      const table = data.tables.find(table => table.active && bookingTableId(table) === id);
      if (!table) fail(404, 'Bu masa rezerv üçün açıq deyil.');
      const previous = bookings.find(row => row.requestId === body.requestId && row.phone === phone && row.tableId === table.id && row.start === start);
      if (previous) return { status: previous.status };
      const now = Date.now();
      if (start <= now || date > dayStart(dateInBaku(now + 30 * dayLength))) fail(400, 'Gələcək tarix və saat seçin.');
      if (table.occupiedUntil > start || (data.visits ?? []).some(visit => visit.tableId === table.id && !visit.closed && now + reservationLength > start) || bookings.some(row => row.tableId === table.id && liveReservation(row)
        && overlaps(start, end, row.start, row.end))) fail(409, 'Masa bu saatda məşğuldur. Başqa masa və ya saat seçin.');
      if (bookings.filter(row => row.phone === phone && row.status === 'pending' && row.end > now).length >= 3) fail(429, 'Bu nömrə üçün gözləyən rezerv sorğularının limiti dolub.');
      bookings.push({ id: token(), requestId: body.requestId, tableId: table.id, table: table.name, phone, start, end, status: 'pending' });
      return { status: 'pending' };
    }, true);
  }
  if (route === 'menu' && method === 'GET') return state(data => ({
    name: 'Masa Menyu', serviceFeeBasisPoints: serviceRate(data), menu: data.menu.filter(item => item.active).map(displayMenuItem)
  }));
  if (route === 'table' && method === 'GET') return state(data => {
    const table = data.tables.find(entry => entry.id === id && entry.active);
    if (!table) fail(404, 'Bu masa aktiv deyil. Masanın QR kodunu yenidən yoxlayın.');
    return { name: table.name, serviceFeeBasisPoints: serviceRate(data), menu: data.menu.filter(item => item.active).map(displayMenuItem) };
  });
  if (route === 'order' && method === 'GET') return state(data => {
    const order = data.orders.find(entry => entry.id === id);
    if (!order) fail(404, 'Sifariş tapılmadı.');
    const checkoutComplete = Boolean(order.bill?.paid) && (!order.visitId
      || !data.orders.some(entry => entry.visitId === order.visitId && entry.status !== 'cancelled' && !entry.bill?.paid));
    return { ...publicOrder(order), checkoutComplete, onlinePaymentAvailable: paymentConfig(data).enabled, recording };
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
      if (!onlineMethod(order?.bill?.payment)) fail(404, 'Ödəniş tapılmadı.');
      const amount = typeof result.amount === 'number' || typeof result.amount === 'string' ? Number(result.amount) : NaN;
      if (amount !== amountDue(order) / 100 || (result.currency && result.currency !== 'AZN')
        || typeof result.transaction !== 'string' || !result.transaction) fail(400, 'Ödəniş məlumatı uyğun gəlmir.');
      if (order.bill.providerTransaction && order.bill.providerTransaction !== result.transaction) fail(400, 'Əməliyyat nömrəsi uyğun gəlmir.');
      if (order.bill.paid && order.bill.transaction !== result.transaction) fail(409, 'Başqa əməliyyat artıq təsdiqlənib.');
      order.bill.transaction = result.transaction;
      order.bill.paid ??= Date.now();
      return { ok: true };
    }, true);
  }
  if (route === 'bill' && method === 'POST') {
    limited('bill:' + ip, 30, 60000);
    const { payment, tip = 0 } = await payload(req);
    if (payment !== 'cash' && !onlineMethod(payment) && !recordingWallet(payment)) fail(400, 'Ödəniş üsulunu seçin.');
    if (!integer(tip, 0, 100000)) fail(400, 'Bəxşiş 0–1000 ₼ arasında olmalıdır.');
    return requestBill(id, payment, tip);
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
      const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
      const serviceFeeBasisPoints = serviceRate(data);
      const fee = serviceFee(subtotal, serviceFeeBasisPoints);
      const total = subtotal + fee;
      if (body.expectedTotal !== undefined && body.expectedTotal !== total) fail(409, 'Səbətin məbləği dəyişdi. Yekunu yoxlayıb yenidən göndərin.');
      const order = { id: token(), requestId: body.requestId, tableId: table.id, table: table.name,
        items, note: clean(body.note, 250), subtotal, serviceFee: fee, serviceFeeBasisPoints, total,
        status: 'new', created: now, eta: now + Math.max(...items.map(item => item.minutes)) * 60000 };
      order.visitId = openVisit(data, table, now).id;
      data.orders.unshift(order);
      return publicOrder(order);
    }, true);
  }
  if (route !== 'admin') fail(404, 'Səhifə tapılmadı.');
  const role = recording ? 'admin' : await authenticatedRole(req);
  if (!role) fail(401, 'Panelə daxil olun.');
  if (method === 'GET' && !id) {
    const panel = url.searchParams.get('panel') ?? 'admin';
    if (!['admin', ...staffRoles].includes(panel)) fail(404, 'Panel tapılmadı.');
    if (role !== 'admin' && role !== panel) fail(403, 'Bu panel üçün giriş icazəniz yoxdur.');
    return state(data => staffDashboard(data, panel));
  }
  if (method === 'POST') {
    if (role === 'kitchen' && id !== 'order' || role === 'cashier' && !['order', 'bill', 'visit'].includes(id)) fail(403, 'Bu əməliyyata icazəniz yoxdur.');
    const body = await payload(req, id === 'menu' ? Math.ceil(maxPhotoSize / 3) * 4 + 12000 : undefined);
    if (id === 'staff-credentials') {
      if (!staffRoles.includes(body.role) || typeof body.password !== 'string' || body.password.length < 12 || body.password.length > 128) fail(400, 'İşçi şifrəsi 12–128 simvol olmalıdır.');
      const salt = token();
      const hash = await derivePassword(body.password, salt);
      return state(data => {
        (data.staffCredentials ??= {})[body.role] = { salt, hash };
        return { ok: true };
      }, true);
    }
    return state(data => {
      if (id === 'visit') {
        if (!['open', 'close'].includes(body.action)) fail(400, 'Əməliyyatı seçin.');
        const table = data.tables.find(table => table.id === extra);
        if (!table || (body.action === 'open' && !table.active)) fail(404, 'Masa tapılmadı.');
        if (body.action === 'open') return openVisit(data, table, Date.now());
        const visit = (data.visits ?? []).find(entry => entry.id === body.visitId && entry.tableId === table.id);
        if (!visit) fail(404, 'Masa oturuşu tapılmadı.');
        if (visit.closed) return visit;
        if (data.orders.some(order => order.visitId === visit.id && order.status !== 'cancelled' && !order.bill?.paid)) fail(409, 'Ödənilməmiş sifariş var. Əvvəlcə hesabı bağlayın.');
        visit.closed = Date.now();
        table.occupiedUntil = null;
        return visit;
      }
      if (id === 'occupancy') {
        const table = data.tables.find(table => table.id === extra && table.active);
        if (!table) fail(404, 'Aktiv masa tapılmadı.');
        if (typeof body.occupied !== 'boolean') fail(400, 'Masanın vəziyyətini seçin.');
        const now = Date.now();
        const upcoming = (data.reservations ?? []).filter(row => row.tableId === table.id && liveReservation(row) && row.start > now);
        table.occupiedUntil = body.occupied ? Math.min(now + reservationLength, ...upcoming.map(row => row.start)) : null;
        return table;
      }
      if (id === 'reservation') {
        const booking = (data.reservations ?? []).find(row => row.id === extra);
        if (!booking) fail(404, 'Rezerv tapılmadı.');
        if (booking.status === body.status && ['confirmed', 'cancelled'].includes(body.status)) return booking;
        if (booking.end <= Date.now() || booking.status === 'cancelled'
          || (body.status !== 'cancelled' && !(body.status === 'confirmed' && booking.status === 'pending'))) fail(409, 'Rezervin vəziyyəti dəyişib.');
        if (body.status === 'confirmed' && !data.tables.some(table => table.id === booking.tableId && table.active)) fail(409, 'Bu masa aktiv deyil.');
        booking.status = body.status;
        return booking;
      }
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
      if (id === 'service-fee') {
        if (!integer(body.basisPoints, 1, 10000)) fail(400, 'Xidmət haqqı 0,01%–100% arasında olmalıdır.');
        data.serviceFeeBasisPoints = body.basisPoints;
        return { serviceFeeBasisPoints: data.serviceFeeBasisPoints };
      }
      if (id === 'payment-settings') {
        if (typeof body.enabled !== 'boolean') fail(400, 'Ödəniş ayarı yanlışdır.');
        if (body.enabled && !epointReady) fail(409, 'Əvvəlcə Render-də Epoint açarlarını quraşdırın.');
        data.onlinePayments = body.enabled;
        return paymentConfig(data);
      }
      if (id === 'bill') {
        const order = data.orders.find(entry => entry.id === extra);
        if (!order || order.status === 'cancelled') fail(404, 'Hesab sorğusu tapılmadı.');
        if (!order.bill && body.payment === 'cash' && order.status === 'served') {
          order.bill = { payment: 'cash', tip: 0, requested: Date.now(), paid: null };
        }
        if (!order.bill) fail(404, 'Hesab sorğusu tapılmadı.');
        if (onlineMethod(order.bill.payment)) fail(409, 'Onlayn ödənişi Epoint təsdiqləyir.');
        const table = data.tables.find(entry => entry.id === order.tableId);
        if (!order.visitId && !order.bill.paid && table) order.visitId = openVisit(data, table, Date.now()).id;
        order.bill.paid ??= Date.now();
        return order.bill;
      }
      if (id === 'order') {
        const order = data.orders.find(entry => entry.id === extra);
        if (!order) fail(404, 'Sifariş tapılmadı.');
        if (role === 'kitchen' && !['preparing', 'ready'].includes(body.status)
          || role === 'cashier' && !['served', 'cancelled'].includes(body.status)) fail(403, 'Bu sifariş əməliyyatına icazəniz yoxdur.');
        if (body.status === 'cancelled' && order.bill?.paid) fail(409, 'Ödənilmiş sifariş ləğv edilə bilməz.');
        if (!statuses[order.status].includes(body.status)) fail(409, 'Sifarişin vəziyyəti dəyişib. Paneli yeniləyin.');
        if (body.status === 'preparing') {
          if (!integer(body.minutes, 1, 240)) fail(400, 'Hazırlıq müddəti 1–240 dəqiqə olmalıdır.');
          order.eta = Date.now() + body.minutes * 60000;
        }
        order.status = body.status;
        return role === 'kitchen' ? kitchenOrder(order) : publicOrder(order);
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
  if (recording) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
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
    if (!asset && !/^\/(?:(?:admin|kassa|metbex|menyu|odeme)\/?|m\/[a-f0-9]{36}|sifarish\/[a-f0-9]{36})?$/.test(url.pathname)) fail(404, 'Səhifə tapılmadı.');
    if (url.pathname === '/odeme' && !recording) fail(404, 'Səhifə tapılmadı.');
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
