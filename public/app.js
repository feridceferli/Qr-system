const app = document.querySelector('#app');
const header = document.querySelector('#header-action');
const notice = document.querySelector('#notice');
const money = cents => (cents / 100).toFixed(2).replace('.', ',') + ' ₼';
const time = date => new Intl.DateTimeFormat('az-AZ', { timeZone: 'Asia/Baku', hour: '2-digit', minute: '2-digit' }).format(date);
const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const label = { new: 'Qəbul gözləyir', preparing: 'Hazırlanır', ready: 'Hazırdır', served: 'Təqdim edildi', cancelled: 'Ləğv edildi' };
const paymentLabel = { cash: 'Nağd', pos: 'POS-terminal (köhnə sorğu)', online: 'Apple Pay / Google Pay', card: 'Bank kartı', apple: 'Apple Pay', google: 'Google Pay' };
const remaining = order => Math.max(0, Math.ceil((order.eta - Date.now()) / 60000));
const storage = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} }
};
let noticeTimer;
function show(message) {
  notice.textContent = message;
  notice.classList.add('visible');
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => notice.classList.remove('visible'), 4500);
}
async function api(route, body) {
  const response = await fetch('/api/' + route, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
  return data;
}
function submit(form, action) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.submitter || form.querySelector('button');
    button.disabled = true;
    try { await action(new FormData(form), button); }
    catch (error) { show(error.message); }
    finally { button.disabled = false; }
  });
}
function status(order) {
  return `<span class="status ${order.status}">${label[order.status]}</span>`;
}
function orderLines(order) {
  return order.items.map(item => `<div class="line"><span>${item.quantity} × ${escape(item.name)}</span><strong>${money(item.price * item.quantity)}</strong></div>`).join('');
}
function minutes(order) {
  if (!['new', 'preparing'].includes(order.status)) return label[order.status];
  const left = remaining(order);
  return left ? `Təxminən ${left} dəqiqə` : 'Müddət yenilənir';
}

function ingredientsLine(item) {
  return `<p class="ingredients"><strong>Tərkibi:</strong> ${escape(item.ingredients || 'Qeyd edilməyib')}</p>`;
}

async function encodePhoto(file) {
  if (file.size > 12 * 1024 * 1024) throw new Error('Şəkil 12 MB-dan kiçik olmalıdır.');
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 760 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d', { alpha: false });
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.84, 0.7, 0.52, 0.35]) {
      const encoded = canvas.toDataURL('image/jpeg', quality).split(',')[1];
      if (encoded.length <= Math.floor(160 * 1024 / 3) * 4) return encoded;
    }
    throw new Error('Şəkil çox böyükdür. Daha kiçik şəkil seçin.');
  } catch (error) {
    if (error.name === 'EncodingError') throw new Error('Şəkil açıla bilmədi. JPG, PNG və ya WebP faylı seçin.');
    throw error;
  } finally {
    URL.revokeObjectURL(url);
  }
}

const feeRateLabel = points => new Intl.NumberFormat('az-AZ', { maximumFractionDigits: 2 }).format(points / 100) + '%';
function feeLines(order) {
  if (order.subtotal === undefined) return '';
  return `<div class="line"><span>Məhsulların məbləği</span><strong>${money(order.subtotal)}</strong></div>
    <div class="line"><span>Xidmət haqqı (${feeRateLabel(order.serviceFeeBasisPoints)})</span><strong>${money(order.serviceFee)}</strong></div>`;
}

async function menu(tableId) {
  let table = await api(tableId ? 'table/' + tableId : 'menu');
  const cart = new Map();
  const categories = () => [...new Set(table.menu.map(item => item.category))];
  let category = '';
  let requestId;
  let note = '';
  const lastOrder = storage.get('order:' + tableId);
  if (typeof lastOrder === 'string' && /^[a-f0-9]{36}$/.test(lastOrder)) header.innerHTML = `<a class="quiet" href="/sifarish/${lastOrder}">Son sifarişim</a>`;
  app.innerHTML = `<section class="hero">
    <span class="eyebrow"><i></i> ${escape(table.name)}</span>
    <h1>Menyu</h1><p>${tableId ? 'Sevdiyiniz yeməkləri seçin, sifarişinizi birbaşa mətbəxə göndərin.' : 'Sifariş vermək üçün masanızdakı QR kodu oxudun.'}</p>
    <p id="menu-service-fee"></p></section><nav id="categories" class="tabs" aria-label="Menyu kateqoriyaları"></nav>
    <section id="products" class="products"></section>
    <section id="basket" class="basket" hidden></section>`;
  function render(restore) {
    document.querySelector('#menu-service-fee').textContent = 'Məcburi xidmət haqqı ' + feeRateLabel(table.serviceFeeBasisPoints);
    document.querySelector('#categories').innerHTML = ['', ...categories()].map((name, index) => `<button type="button" data-category="${index}" aria-pressed="${name === category}">${escape(name || 'Hamısı')}</button>`).join('');
    document.querySelector('#products').innerHTML = table.menu.filter(item => !category || category === item.category).map(item => `
      <article class="product">${item.image ? `<img class="product-photo" src="${escape(item.image)}" alt="${escape(item.name)}" width="760" height="475" loading="lazy" decoding="async">` : ''}
      <div class="product-copy"><span class="eyebrow">${escape(item.category)}</span>
      <h2>${escape(item.name)}</h2>
      ${item.description && !item.ingredients ? `<p>${escape(item.description)}</p>` : ''}
      ${ingredientsLine(item)}</div>
      <div class="product-bottom"><strong>${money(item.price)}</strong>
      ${tableId ? `<div class="stepper">${cart.has(item.id) ? `<button type="button" data-item="${item.id}" data-delta="-1" aria-label="${escape(item.name)} sayını azalt">−</button><output>${cart.get(item.id)}</output>` : ''}
      <button type="button" data-item="${item.id}" data-delta="1" aria-label="${escape(item.name)} əlavə et" ${cart.get(item.id) === 20 ? 'disabled' : ''}>+</button></div>` : ''}</div>
      </article>`).join('') || '<p>Menyu hazırda boşdur.</p>';
    const basket = document.querySelector('#basket');
    basket.hidden = !cart.size;
    if (cart.size) {
      const items = table.menu.filter(item => cart.has(item.id)).map(item => ({ ...item, quantity: cart.get(item.id) }));
      const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
      const serviceFeeBasisPoints = table.serviceFeeBasisPoints;
      const serviceFee = Math.round(subtotal * serviceFeeBasisPoints / 10000);
      const total = subtotal + serviceFee;
      basket.innerHTML = `<h2>Səbət</h2>${orderLines({items})}
      <div class="total">${feeLines({subtotal, serviceFeeBasisPoints, serviceFee})}</div><form>
        <label>Qeyd <span class="muted">(istəyə görə)</span><textarea name="note" maxlength="250" rows="2">${escape(note)}</textarea></label>
        <button class="primary wide" type="submit">Sifariş ver · ${money(total)}</button>
      </form>`;
      basket.querySelector('textarea').addEventListener('input', event => { note = event.target.value; requestId = null; });
      submit(basket.querySelector('form'), async () => {
        requestId ||= crypto.randomUUID();
        try {
          const order = await api('order/' + tableId, { requestId, note, expectedTotal: total, items: items.map(({ id, quantity }) => ({ id, quantity })) });
          storage.set('order:' + tableId, order.id);
          storage.set('table:' + order.id, tableId);
          location.assign('/sifarish/' + order.id);
        } catch (error) {
          if (error.status === 409) {
            table = await api('table/' + tableId);
            const available = new Set(table.menu.map(item => item.id));
            for (const id of cart.keys()) if (!available.has(id)) cart.delete(id);
            if (!categories().includes(category)) category = '';
            requestId = null;
            render();
          }
          throw error;
        }
      });
    }
    if (restore) app.querySelector(restore)?.focus({ preventScroll: true });
  }
  app.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.category !== undefined) {
      category = (['', ...categories()])[Number(button.dataset.category)];
      render(`[data-category="${button.dataset.category}"]`);
    }
    if (button.dataset.item) {
      const { item, delta } = button.dataset;
      const quantity = (cart.get(item) || 0) + Number(delta);
      if (quantity > 0) cart.set(item, quantity); else cart.delete(item);
      requestId = null;
      render(`[data-item="${item}"][data-delta="${quantity === 0 ? 1 : quantity === 20 ? -1 : delta}"]`);
    }
  });
  render();
}

function paymentBreakdown(order, tip) {
  return `<div class="payment-summary">
    ${order.subtotal === undefined ? `<div class="line"><span>Hesab</span><strong>${money(order.total)}</strong></div>` : feeLines(order)}
    <div class="line"><span>Bəxşiş</span><strong>${money(tip)}</strong></div>
    <div class="line total"><span>Yekun məbləğ</span><strong>${money(order.total + tip)}</strong></div>
  </div>`;
}

function showPaymentThanks(menuPath) {
  app.innerHTML = `<section class="thanks" aria-labelledby="thanks-title">
    <div class="thanks-confetti" aria-hidden="true"></div>
    <div class="panel thanks-card"><span class="status">Hesab ödənildi</span>
      <h1 id="thanks-title" tabindex="-1">Bizi seçdiyiniz üçün təşəkkürlər</h1>
      <p>Menyu bir neçə saniyəyə açılacaq.</p>
      <a class="primary" href="${menuPath}">Menyuya qayıt</a>
    </div>
  </section>`;
  app.querySelector('#thanks-title').focus({ preventScroll: true });
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches && typeof Element.prototype.animate === 'function') {
    const confetti = app.querySelector('.thanks-confetti');
    const colors = ['#dfab45', '#a33f28', '#368066', '#f2c780', '#326987', '#d78380'];
    for (let index = 0; index < 48; index++) {
      const piece = document.createElement('span');
      piece.style.backgroundColor = colors[index % colors.length];
      confetti.append(piece);
      const angle = Math.random() * 2 * Math.PI;
      const distance = 90 + Math.random() * Math.min(innerWidth * 0.55, 380);
      const x = Math.cos(angle) * distance;
      const y = Math.sin(angle) * distance;
      const rotation = Math.round(Math.random() * 900 - 450);
      piece.animate([
        { transform: 'translate(0, 0) rotate(0deg)', opacity: 0 },
        { transform: `translate(${x}px, ${y}px) rotate(${rotation}deg)`, opacity: 1, offset: 0.45 },
        { transform: `translate(${x * 1.2}px, ${y + 270}px) rotate(${rotation * 2}deg)`, opacity: 0 }
      ], { duration: 1300 + Math.random() * 650, delay: Math.random() * 200, easing: 'ease-out', fill: 'both' });
    }
  }
  setTimeout(() => location.replace(menuPath), 4000);
}

async function tracking(id) {
  let order;
  let sendingBill = false;
  let selectedTip = '0';
  let customTip = '';
  const tableId = storage.get('table:' + id);
  const menuPath = typeof tableId === 'string' && /^[a-f0-9]{36}$/.test(tableId) ? '/m/' + tableId : '/menyu';
  let celebrating = false;
  function renderBill() {
    const panel = document.querySelector('#bill-panel');
    if (!panel) return;
    const bill = order.bill;
    panel.innerHTML = `<h3>Ödəniş</h3><div data-breakdown>${paymentBreakdown(order, bill?.tip ?? 0)}</div>`;
    if (bill) {
      if (bill.paid || bill.payment === 'cash' || bill.payment === 'pos') {
        panel.insertAdjacentHTML('beforeend', `<p class="note" role="status">${bill.paid ? 'Ödənilib' : 'Hesab istəyi işçiyə göndərildi'} · ${paymentLabel[bill.payment]}</p>`);
      } else if (bill.widget) {
        panel.insertAdjacentHTML('beforeend', `<iframe class="payment-frame" src="${escape(bill.widget)}" title="Apple Pay və Google Pay ilə ödəniş" allow="payment https://epoint.az"></iframe>`);
      } else if (bill.redirect) {
        panel.insertAdjacentHTML('beforeend', `<a class="primary" href="${escape(bill.redirect)}">Kartla ödənişə davam et</a>`);
      } else {
        panel.insertAdjacentHTML('beforeend', '<form><button class="primary" type="submit">Ödəniş səhifəsini yenidən aç</button></form>');
        submit(panel.querySelector('form'), () => sendBill(bill.payment, bill.tip ?? 0));
      }
      return;
    }
    const estimateTip = () => selectedTip === 'custom' ? Math.round(Number(customTip) * 100) : Math.min(100000, Math.round((order.subtotal ?? order.total) * Number(selectedTip) / 100));
    panel.insertAdjacentHTML('beforeend', `<form>
      <fieldset class="tip-options"><legend>Bəxşiş (istəyə görə)</legend>
        ${[['0','Bəxşişsiz'],['5','5%'],['10','10%'],['15','15%'],['custom','Başqa məbləğ']].map(([value,name]) =>
          `<label><input type="radio" name="tip-choice" value="${value}" ${selectedTip === value ? 'checked' : ''}> ${name}</label>`).join('')}
      </fieldset>
      <label data-custom-tip ${selectedTip === 'custom' ? '' : 'hidden'}>Bəxşiş məbləği (₼)
        <input name="custom-tip" type="number" inputmode="decimal" min="0" max="1000" step="0.01" value="${escape(customTip)}" ${selectedTip === 'custom' ? 'required' : 'disabled'}></label>
      <div class="payment-actions">
        ${order.recording ? '<button type="submit" class="primary wallet-apple" value="apple">Apple Pay</button><button type="submit" class="button wallet-google" value="google">Google Pay</button>'
          : order.onlinePaymentAvailable ? '<button type="submit" class="primary" value="online">Apple Pay / Google Pay</button><button type="submit" class="button" value="card">Kartla ödə</button>'
          : '<p class="muted">Onlayn ödəniş hazırda bağlıdır.</p>'}
        <button type="submit" class="button" value="cash">Nağd · Hesabı istə</button>
      </div></form>`);
    const form = panel.querySelector('form');
    const custom = form.elements['custom-tip'];
    function updateBreakdown() {
      const value = estimateTip();
      panel.querySelector('[data-breakdown]').innerHTML = paymentBreakdown(order, value >= 0 && value <= 100000 ? value : 0);
    }
    form.addEventListener('input', event => {
      if (event.target.name === 'tip-choice') {
        selectedTip = event.target.value;
        custom.disabled = selectedTip !== 'custom';
        custom.required = !custom.disabled;
        panel.querySelector('[data-custom-tip]').hidden = custom.disabled;
      } else if (event.target === custom) customTip = custom.value;
      updateBreakdown();
    });
    updateBreakdown();
    submit(form, (_, button) => {
      const method = button.value;
      const tip = estimateTip();
      if (order.recording && ['apple', 'google'].includes(method)) return openWallet(method, tip);
      return sendBill(method, tip);
    });
  }
  async function openWallet(method, tip) {
    const dialog = document.createElement('dialog');
    dialog.className = 'wallet-sheet';
    dialog.setAttribute('aria-labelledby', 'wallet-title');
    dialog.innerHTML = `<form method="dialog">
      <h2 id="wallet-title">${paymentLabel[method]}</h2>
      <p>Masa Menyu · ${escape(order.table)}</p>
      <div class="wallet-total"><span>Ödəniləcək məbləğ</span><strong>${money(order.total + tip)}</strong></div>
      <button class="primary wide" value="pay">Ödənişi təsdiqlə</button>
      <button class="quiet wide" value="cancel">Ləğv et</button>
    </form>`;
    document.body.append(dialog);
    const decision = new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true }));
    dialog.showModal();
    const choice = await decision;
    dialog.remove();
    if (choice === 'pay') await sendBill(method, tip);
  }
  async function sendBill(method, tip) {
    if (sendingBill) return;
    sendingBill = true;
    document.querySelectorAll('#bill-panel button').forEach(button => { button.disabled = true; });
    try {
      order.bill = await api('bill/' + id, { payment: method, tip });
      if (order.bill.redirect && !order.bill.paid) location.assign(order.bill.redirect);
    } catch (error) {
      try { order = await api('order/' + id); } catch {}
      throw error;
    } finally {
      sendingBill = false;
      renderBill();
    }
    if (order.bill?.paid) await refresh();
  }
  async function refresh() {
    const next = await api('order/' + id);
    if (sendingBill || celebrating || document.querySelector('.wallet-sheet[open]')) return;
    const thanksKey = 'thanks:' + id;
    if (next.checkoutComplete && !storage.get(thanksKey)) {
      celebrating = true;
      storage.set(thanksKey, true);
      showPaymentThanks(menuPath);
      return;
    }
    if (!next.bill?.paid && document.querySelector('.payment-frame')) return;
    if (next.status === order?.status && JSON.stringify(next.bill) === JSON.stringify(order?.bill)
      && next.onlinePaymentAvailable === order?.onlinePaymentAvailable
      && document.querySelector('#bill-panel')?.contains(document.activeElement)) return;
    order = next;
    app.innerHTML = `<section class="hero compact"><span class="eyebrow"><i></i> ${escape(order.table)}</span>
      <h1>Sifarişiniz</h1><p>#${id.slice(0, 6).toUpperCase()} · ${time(order.created)}</p></section>
      <section class="panel tracking"><div class="row">${status(order)}</div>
      <h2>${minutes(order)}</h2>
      ${['new', 'preparing'].includes(order.status) ? `<p class="muted">Təxmini hazır olma vaxtı ${time(order.eta)}</p>` : ''}
      <div class="order-lines">${orderLines(order)}${feeLines(order)}<div class="line total"><span>Cəmi</span><strong>${money(order.total)}</strong></div></div>
      ${order.status === 'served' ? '<section id="bill-panel" class="checkout"></section>' : ''}
      <a class="button" href="${menuPath}">Menyuya qayıt</a>
      <p id="connection" class="muted" role="status"></p></section>`;
    renderBill();
  }
  await refresh();
  let refreshing = false;
  setInterval(async () => {
    if (document.hidden || refreshing || sendingBill || celebrating || order.status === 'cancelled' || order.checkoutComplete) return;
    refreshing = true;
    try { await refresh(); }
    catch { document.querySelector('#connection').textContent = 'Son yeniləmə alınmadı. Yenidən yoxlanılır.'; }
    finally { refreshing = false; }
  }, 4000);
}
const staffLabels = { admin: 'İdarəetmə', cashier: 'Kassa', kitchen: 'Mətbəx' };
function reportTable(title, columns, rows) {
  return `<section class="panel report"><h2>${title}</h2><div class="table-scroll"><table>
    <thead><tr><th scope="col">Göstərici</th>${columns.map(c => `<th scope="col">${c}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(([name, ...values]) => `<tr><th scope="row">${name}</th>${values.map(value => `<td>${value}</td>`).join('')}</tr>`).join('')}</tbody>
  </table></div></section>`;
}
const reportFields = [
  ['receipts', 'Ödənilmiş hesab sayı'], ['sales', 'Məhsullar'], ['fees', 'Xidmət haqqı'], ['tips', 'Bəxşiş'], ['total', 'Cəmi daxilolma']
];
const storageNotice = '<p class="note">Daimi baza qoşulmayıb. Servis yenidən başladıqda son daxilolmalar hesabatdan itə bilər.</p>';
function reportingRows(periods, compare = false) {
  return [...reportFields, ...Object.entries(paymentLabel).map(([key, name]) => ['method:' + key, name])].map(([key, name]) => {
    const values = periods.map(period => key.startsWith('method:') ? period.methods[key.slice(7)] ?? 0 : period[key]);
    if (compare) values.push(values[0] - values[1]);
    return [name, ...values.map(value => key === 'receipts' ? value : money(value))];
  });
}
function monthLabel(value) {
  return new Intl.DateTimeFormat('az-AZ', { timeZone: 'Asia/Baku', month: 'long', year: 'numeric' }).format(value);
}

async function staff(role) {
  const endpoint = 'admin?panel=' + role;
  let dashboard;
  try { dashboard = await api(endpoint); }
  catch (error) { if ([401, 403].includes(error.status)) return adminLogin(role); throw error; }
  let busy = false;
  let polling = false;
  header.innerHTML = dashboard.recording
    ? '<a class="quiet" href="/admin">İdarəetmə</a>'
    : '<button class="quiet" id="logout" type="button">Çıxış</button>';
  if (!dashboard.recording) header.querySelector('button').onclick = async () => {
    try { await api('logout', {}); clearInterval(timer); adminLogin(role); }
    catch (error) { show(error.message); }
  };
  const cashier = role === 'cashier';
  app.innerHTML = `<section class="hero compact"><h1>${staffLabels[role]}</h1></section><div id="staff-content"></div>`;
  const content = document.querySelector('#staff-content');
  function orderCard(order) {
    const count = order.items.map(item => `<li>${item.quantity} × ${escape(item.name)}</li>`).join('');
    const kitchenActions = order.status === 'ready' ? '' : `<label>Dəqiqə<input name="minutes" type="number" min="1" max="240" value="${Math.max(1, remaining(order))}" required></label>
      <button class="primary" value="preparing">${order.status === 'new' ? 'Qəbul et' : 'Vaxtı yenilə'}</button>
      ${order.status === 'preparing' ? '<button class="button" value="ready" formnovalidate>Hazırdır</button>' : ''}`;
    const cashierActions = order.status === 'ready' ? '<button class="primary" value="served">Təqdim edildi</button>'
      : ['new', 'preparing'].includes(order.status) ? '<button class="quiet danger" value="cancelled">Ləğv et</button>' : '';
    const bill = order.bill;
    const cashAction = cashier && order.status === 'served' && !bill?.paid && (!bill || ['cash', 'pos'].includes(bill.payment))
      ? `<form data-settle="${order.id}"><button class="primary">${bill ? 'Ödənildi' : 'Nağd ödənişi qeyd et'}</button></form>` : '';
    return `<article class="panel"><div class="row"><h3>${escape(order.table)}</h3>${status(order)}</div>
      <p class="muted">#${order.id.slice(0, 6).toUpperCase()} · ${time(order.created)}</p>
      <ul>${count}</ul>${order.note ? `<p class="note">${escape(order.note)}</p>` : ''}
      ${cashier ? paymentBreakdown(order, bill?.tip ?? 0) : ''}
      ${bill ? `<p class="muted">${paymentLabel[bill.payment]} · ${bill.paid ? 'Ödənilib' : 'Ödəniş gözləyir'}</p>` : ''}
      <form data-order="${order.id}">${cashier ? cashierActions : kitchenActions}</form>${cashAction}</article>`;
  }
  function tableCard(table) {
    const visits = dashboard.visits.filter(visit => visit.tableId === table.id);
    const active = visits.find(visit => !visit.closed);
    return `<article class="panel"><div class="row"><h3>${escape(table.name)}</h3>
      <span class="status">${active ? 'Açıq' : 'Bağlı'}</span></div>
      <p>Bu gün açılıb · <strong>${visits.filter(visit => visit.today).length} dəfə</strong></p>
      ${active || table.active ? `<form data-table="${table.id}" data-visit="${active?.id ?? ''}">
        <button class="button" value="${active ? 'close' : 'open'}">${active ? 'Masanı bağla' : 'Masanı aç'}</button></form>` : ''}
      ${visits.map(visit => `<section class="visit"><p><strong>${visit.today ? '' : reserveDate(visit.opened) + ' · '}${time(visit.opened)}${visit.closed ? '–' + time(visit.closed) : ' · davam edir'}</strong></p>
        <p>${visit.closed ? 'Çıxışda ödənilib' : 'Ödənilib'} · <strong>${money(visit.receipts.reduce((sum, receipt) => sum + receipt.amount, 0))}</strong></p>
        ${visit.unpaid ? `<p class="muted">${visit.unpaid} ödənilməmiş sifariş</p>` : ''}
        ${visit.receipts.length ? `<ul>${visit.receipts.map(receipt => `<li>#${receipt.number} · ${time(receipt.paid)} · ${paymentLabel[receipt.payment]} · ${money(receipt.amount)}</li>`).join('')}</ul>` : ''}</section>`).join('')}
      </article>`;
  }
  function render() {
    const orders = dashboard.orders.filter(order => !['served','cancelled'].includes(order.status) || (cashier && order.status === 'served' && !order.bill?.paid));
    const tables = cashier ? dashboard.tables.filter(table => table.active || dashboard.visits.some(visit => visit.tableId === table.id)) : [];
    content.innerHTML = `${cashier ? `
      ${dashboard.durableStorage || dashboard.recording ? '' : storageNotice}
      ${reportTable('Gəlir', ['Bu gün', 'Bu həftə', 'Bu ay'], reportingRows([dashboard.report.today, dashboard.report.week, dashboard.report.month]))}
      <h2 class="section-title">Masa oturuşları</h2><div class="grid">${tables.map(tableCard).join('') || '<p>Aktiv masa yoxdur.</p>'}</div>` : ''}
      <h2 class="section-title">${cashier ? 'Açıq sifariş və hesablar' : 'Mətbəx sifarişləri'}</h2>
      <div class="grid">${orders.map(orderCard).join('') || '<p>Gözləyən sifariş yoxdur.</p>'}</div>`;
    content.querySelectorAll('form').forEach(form => submit(form, async (data, button) => {
      if (busy) return;
      busy = true;
      try {
        if (form.dataset.table) {
          await api('admin/visit/' + form.dataset.table, { action: button.value, visitId: form.dataset.visit });
        } else if (form.dataset.settle) {
          if (!confirm('Ödənişin alındığını təsdiqləyirsən?')) return;
          await api('admin/bill/' + form.dataset.settle, { payment: 'cash' });
        } else {
          if (button.value === 'cancelled' && !confirm('Sifarişi ləğv etmək istəyirsiniz?')) return;
          await api('admin/order/' + form.dataset.order, { status: button.value, minutes: Number(data.get('minutes')) });
        }
        dashboard = await api(endpoint);
        render();
        show('Yadda saxlanıldı.');
      } finally { busy = false; }
    }));
  }
  render();
  const timer = setInterval(async () => {
    if (document.hidden || busy || polling) return;
    polling = true;
    try {
      const next = await api(endpoint);
      if (!busy && !content.contains(document.activeElement) && JSON.stringify(dashboard) !== JSON.stringify(next)) { dashboard = next; render(); }
    } catch (error) {
      if ([401,403].includes(error.status)) { clearInterval(timer); adminLogin(role); }
    } finally { polling = false; }
  }, 4000);
}

function adminLogin(role = 'admin') {
  header.innerHTML = '';
  app.innerHTML = `<section class="hero compact"><span class="eyebrow"><i></i> İşçi girişi</span><h1>${staffLabels[role]}</h1></section>
    <form class="panel login"><label>Giriş şifrəsi<input name="password" type="password" autocomplete="current-password" required></label>
    <button class="primary" type="submit">Daxil ol</button></form>`;
  submit(app.querySelector('form'), async data => {
    await api('login', { role, password: data.get('password') });
    if (role === 'admin') await admin();
    else await staff(role);
  });
}
let stopAdmin;
async function admin() {
  let current;
  try { current = await api('admin'); }
  catch (error) { if (error.status === 401) return adminLogin(); throw error; }
  let tab = 'orders';
  let expanded = '';
  let refreshTimer;
  let updating = false;
  stopAdmin?.();
  stopAdmin = () => clearInterval(refreshTimer);
  header.innerHTML = current.recording
    ? '<div class="row wrap"><a class="quiet" href="/kassa">Kassa</a><a class="quiet" href="/metbex">Mətbəx</a></div>'
    : '<button class="quiet" id="logout" type="button">Çıxış</button>';
  if (!current.recording) header.querySelector('button').onclick = async () => {
    try { await api('logout', {}); stopAdmin(); adminLogin(); }
    catch (error) { show(error.message); }
  };
  app.innerHTML = `<section class="hero compact"><span class="eyebrow"><i></i> İşçi paneli</span><h1>İdarəetmə</h1></section>
    <nav class="tabs" id="admin-tabs" aria-label="İdarəetmə bölmələri"></nav><section id="admin-content"></section>`;
  const content = document.querySelector('#admin-content');
  function actions(order) {
    if (order.status === 'new' || order.status === 'preparing') return `<div class="order-actions">
      <label>Dəqiqə<input type="number" name="minutes" min="1" max="240" value="${Math.max(1, remaining(order))}" required></label>
      <button class="primary" type="submit" value="preparing">${order.status === 'new' ? 'Qəbul et' : 'Vaxtı yenilə'}</button>
      ${order.status === 'preparing' ? '<button class="button" type="submit" value="ready" formnovalidate>Hazırdır</button>' : ''}
      <button class="quiet danger" type="submit" value="cancelled" formnovalidate>Ləğv et</button></div>`;
    return order.status === 'ready' ? '<button class="primary" type="submit" value="served">Təqdim edildi</button>' : '';
  }
  function orderCard(order) {
    return `<article class="panel"><div class="row"><h2>${escape(order.table)}</h2>${status(order)}</div>
      <p class="muted">#${order.id.slice(0, 6).toUpperCase()} · ${time(order.created)} · ${minutes(order)}</p>
      <div class="order-lines">${orderLines(order)}${feeLines(order)}<div class="line total"><span>Cəmi</span><strong>${money(order.total)}</strong></div></div>
      ${order.note ? `<p class="note">${escape(order.note)}</p>` : ''}
      ${order.bill?.paid ? `<p class="note">Ödənilib · ${paymentLabel[order.bill.payment]} · ${money(order.total + (order.bill.tip ?? 0))}</p>
        ${order.bill.tip ? `<p class="muted">Bəxşiş ${money(order.bill.tip)}</p>` : ''}` : ''}
      <form data-order="${order.id}">${actions(order)}</form></article>`;
  }
  function editor(type, item = {}) {
    const table = type === 'table';
    return `<form class="panel editor" data-type="${type}" data-id="${item.id || ''}">
      <h2>${item.id ? 'Redaktə et' : table ? 'Masa əlavə et' : 'Məhsul əlavə et'}</h2>
      <label>Ad<input name="name" maxlength="${table ? 40 : 80}" value="${escape(item.name)}" required></label>
      ${table ? '' : `<label>Kateqoriya<input name="category" maxlength="40" value="${escape(item.category)}" required></label>
      <div class="fields"><label>Qiymət (₼)<input type="number" name="price" min="0.01" max="100000" step="0.01" value="${item.price ? item.price / 100 : ''}" required></label>
      <label>Dəqiqə<input type="number" name="minutes" min="1" max="240" value="${item.minutes || 10}" required></label></div>
      <label>Təsvir<textarea name="description" maxlength="160" rows="2">${escape(item.description)}</textarea></label>
      <label>Tərkibi<textarea name="ingredients" maxlength="600" rows="3" placeholder="Məsələn, toyuq filesi, kahı, parmezan">${escape(item.ingredients)}</textarea></label>
      ${item.image ? `<img class="editor-photo" src="${escape(item.image)}" alt="${escape(item.name)}">` : ''}
      <label>Yeməyin şəkli<input type="file" name="photo" accept="image/jpeg,image/png,image/webp"></label>`}
      <label class="check"><input type="checkbox" name="active" ${item.active === false ? '' : 'checked'}> Aktiv</label>
      <button class="primary" type="submit">Yadda saxla</button></form>`;
  }
  function render() {
    const reservations = current.reservations.filter(booking => booking.status !== 'cancelled');
    const pending = reservations.filter(booking => booking.status === 'pending').length;
    const waiting = current.orders.filter(order => order.status === 'new').length;
    const bills = current.orders.filter(order => order.bill && !order.bill.paid && order.status !== 'cancelled');
    document.querySelector('#admin-tabs').innerHTML = Object.entries({
      orders: `Sifarişlər${waiting ? ' · ' + waiting : ''}`,
      bills: `Hesablar${bills.length ? ' · ' + bills.length : ''}`, reservations: `Rezervlər${pending ? ' · ' + pending : ''}`, tables: 'Masalar', menu: 'Menyu', payments: 'Ödəniş ayarları', reports: 'Hesabatlar', ...(current.recording ? {} : { staff: 'İşçi girişləri' })
    }).map(([id, name]) => `<button type="button" data-tab="${id}" aria-pressed="${tab === id}">${name}</button>`).join('');
    if (tab === 'orders') {
      const active = current.orders.filter(order => ['new', 'preparing', 'ready'].includes(order.status));
      const history = current.orders.filter(order => !active.includes(order));
      content.innerHTML = `${bills.length ? `<p class="note" role="status">${bills.length} hesab istəyi gözləyir.</p>` : ''}
        <h2 class="section-title">Aktiv sifarişlər</h2><div class="grid">${active.map(orderCard).join('') || '<p class="muted">Hazırda aktiv sifariş yoxdur.</p>'}</div>
        ${history.length ? `<h2 class="section-title">Son tamamlanan sifarişlər</h2><div class="grid">${history.map(orderCard).join('')}</div>` : ''}`;
    } else if (tab === 'bills') {
      content.innerHTML = `<div class="grid">${bills.map(order => `<article class="panel">
        <div class="row"><h2>${escape(order.table)}</h2><span class="status">${paymentLabel[order.bill.payment]}</span></div>
        <p class="muted">#${order.id.slice(0, 6).toUpperCase()} · ${time(order.bill.requested)}</p>
        ${paymentBreakdown(order, order.bill.tip ?? 0)}
        ${['online', 'card'].includes(order.bill.payment) ? '<p class="muted">Epoint təsdiqi gözlənilir.</p>' : `<form data-bill="${order.id}"><button type="submit" class="primary">Ödənildi</button></form>`}
        </article>`).join('') || '<p class="muted">Gözləyən hesab istəyi yoxdur.</p>'}</div>`;
    } else if (tab === 'reports') {
      const { month, lastMonth, monthStart, lastMonthStart } = current.report;
      content.innerHTML = (current.durableStorage || current.recording ? '' : storageNotice) + reportTable('Aylar üzrə gəlir müqayisəsi',
        [monthLabel(monthStart) + ' · bu günədək', monthLabel(lastMonthStart), 'Fərq'], reportingRows([month, lastMonth], true));
    } else if (tab === 'staff') {
      content.innerHTML = `<div class="grid">${[['cashier','/kassa'],['kitchen','/metbex']].map(([role, path]) => `<form class="panel editor" data-staff-role="${role}">
        <h2>${staffLabels[role]}</h2><p class="muted">${current.staffConfigured[role] ? 'Giriş şifrəsi qurulub.' : 'İşçi girişi üçün şifrə təyin et.'}</p>
        <a class="button" href="${path}">Paneli aç</a>
        <label>Yeni giriş şifrəsi<input name="password" type="password" autocomplete="new-password" minlength="12" maxlength="128" required></label>
        <button class="primary" type="submit">Şifrəni yadda saxla</button></form>`).join('')}</div>`;
    } else if (tab === 'payments') {
      const settings = current.paymentSettings;
      content.innerHTML = `<form class="panel editor" data-service-fee>
        <h2>Məcburi xidmət haqqı</h2>
        <label>Faiz (%)<input name="percentage" type="number" min="0.01" max="100" step="0.01" inputmode="decimal"
          value="${settings.serviceFeeBasisPoints / 100}" required></label>
        <p class="muted">Yeni sifarişlərdə məhsulların məbləğinə tətbiq edilir.</p>
        <button class="primary" type="submit">Faizi yadda saxla</button>
        </form>${current.recording ? '' : `<form class="panel editor" data-payment-settings>
        <h2>Apple Pay və Google Pay</h2>
        <p class="muted">${settings.configured ? 'Epoint açarları quraşdırılıb. Cüzdanlar tacir hesabında aktiv olmalıdır.' : 'Epoint bağlantısı qurulmayıb. Render-də EPOINT_PUBLIC_KEY və EPOINT_PRIVATE_KEY əlavə edin.'}</p>
        <p class="muted">Epoint nəticə ünvanı: <code>${escape(location.origin)}/api/payment-callback</code></p>
        <label class="check"><input type="checkbox" name="enabled" ${settings.enabled ? 'checked' : ''} ${settings.configured ? '' : 'disabled'}> Onlayn ödənişi aç</label>
        <button class="primary" type="submit" ${settings.configured ? '' : 'disabled'}>Yadda saxla</button>
      </form>`}`;
    } else if (tab === 'reservations') {
      content.innerHTML = `<div class="grid">${reservations.map(booking => `<article class="panel">
        <div class="row"><h2>${escape(booking.table)}</h2><span class="status ${booking.status === 'pending' ? 'new' : ''}">${reservationStatus[booking.status]}</span></div>
        <p>${reserveDate(booking.start)} · ${slotLabel(booking.start, booking.end)}</p>
        <p><a class="button" href="tel:${escape(booking.phone)}">${escape(booking.phone)} · Zəng et</a></p>
        <form class="row wrap" data-booking="${booking.id}">
        ${booking.status === 'pending' ? '<button class="primary" type="submit" value="confirmed">Təsdiqlə</button>' : ''}
        <button class="quiet danger" type="submit" value="cancelled">Ləğv et</button></form></article>`).join('') || '<p class="muted">Gözləyən və ya təsdiqlənmiş rezerv yoxdur.</p>'}</div>`;
    } else if (tab === 'tables') {
      content.innerHTML = `<div class="grid">${editor('table')}${current.tables.map(table => `
        <article class="panel table-card"><div class="row"><h2>${escape(table.name)}</h2><span class="status">${table.active ? 'Aktiv' : 'Bağlı'}</span></div>
        <img src="/qr/${table.id}.svg" alt="${escape(table.name)} üçün QR kod" width="144" height="144">
        <div class="row wrap"><a class="button" href="/qr/${table.id}.svg" download>QR yüklə</a>
        <button class="button" type="button" data-copy="${table.id}">NFC linkini kopyala</button>
        <a class="quiet" href="/m/${table.id}" target="_blank" rel="noopener">Menyunu aç</a>
        <button class="quiet" type="button" data-edit="${table.id}">Redaktə et</button></div>
        ${table.active ? `<form data-occupancy="${table.id}"><button class="button" type="submit" value="${table.occupiedUntil > Date.now() ? 'free' : 'occupied'}">${table.occupiedUntil > Date.now() ? 'Boş kimi qeyd et' : 'Dolu kimi qeyd et'}</button></form>` : ''}</article>`).join('')}</div>`;
      if (expanded) content.insertAdjacentHTML('afterbegin', editor('table', current.tables.find(item => item.id === expanded)));
    } else {
      content.innerHTML = `<div class="grid">${editor('menu')}${current.menu.map(item => `
        <article class="panel"><div class="row"><h2>${escape(item.name)}</h2><span class="status">${item.active ? 'Aktiv' : 'Bağlı'}</span></div>
        <p class="muted">${escape(item.category)} · ${money(item.price)} · ${item.minutes} dəq</p>
        ${ingredientsLine(item)}
        <button class="button" type="button" data-edit="${item.id}">Redaktə et</button></article>`).join('')}</div>`;
      if (expanded) content.insertAdjacentHTML('afterbegin', editor('menu', current.menu.find(item => item.id === expanded)));
    }
    content.querySelectorAll('form').forEach(form => submit(form, async (data, button) => {
      updating = true;
      try {
        if (form.dataset.staffRole) {
          await api('admin/staff-credentials', { role: form.dataset.staffRole, password: data.get('password') });
        } else if (form.hasAttribute('data-service-fee')) {
          await api('admin/service-fee', { basisPoints: Math.round(Number(data.get('percentage')) * 100) });
        } else if (form.hasAttribute('data-payment-settings')) {
          await api('admin/payment-settings', { enabled: data.has('enabled') });
        } else if (form.dataset.booking) {
          await api('admin/reservation/' + form.dataset.booking, { status: button.value });
        } else if (form.dataset.occupancy) {
          await api('admin/occupancy/' + form.dataset.occupancy, { occupied: button.value === 'occupied' });
        } else if (form.dataset.bill) {
          await api('admin/bill/' + form.dataset.bill, {});
        } else if (form.dataset.order) {
          if (button.value === 'cancelled' && !confirm('Sifarişi ləğv etmək istəyirsiniz?')) return;
          await api('admin/order/' + form.dataset.order, { status: button.value, minutes: Number(data.get('minutes')) });
        } else {
          const { type, id } = form.dataset;
          const file = data.get('photo');
          const photo = file?.size ? await encodePhoto(file) : undefined;
          await api('admin/' + type + (id ? '/' + id : ''), {
            name: data.get('name'), category: data.get('category'), description: data.get('description'),
            ingredients: data.get('ingredients'), photo,
            price: Math.round(Number(data.get('price')) * 100), minutes: Number(data.get('minutes')), active: data.has('active')
          });
          expanded = '';
        }
        current = await api('admin');
        render();
        show('Yadda saxlanıldı.');
      } catch (error) {
        if (error.status === 401) { stopAdmin(); adminLogin(); }
        throw error;
      } finally { updating = false; }
    }));
  }
  app.querySelector('#admin-tabs').onclick = event => {
    const next = event.target.dataset.tab;
    if (!next) return;
    tab = next;
    expanded = '';
    render();
    app.querySelector(`[data-tab="${next}"]`).focus();
  };
  content.onclick = async event => {
    const { edit, copy } = event.target.dataset;
    if (edit) {
      expanded = edit;
      render();
      content.querySelector('input[name="name"]').focus();
    }
    if (copy) {
      const url = new URL('/m/' + copy, location.origin).href;
      try { await navigator.clipboard.writeText(url); show('Masa linki kopyalandı.'); }
      catch { window.prompt('Masa linkini kopyalayın', url); }
    }
  };
  render();
  refreshTimer = setInterval(async () => {
    if (document.hidden || updating) return;
    try {
      const next = await api('admin');
      if (updating) return;
      if (JSON.stringify([current.orders, current.reservations, current.tables]) === JSON.stringify([next.orders, next.reservations, next.tables])) return;
      const liveTab = ['orders', 'bills', 'reservations', 'reports'].includes(tab);
      if (liveTab && content.contains(document.activeElement)) return;
      current = next;
      if (liveTab) render();
      else {
        const count = current.orders.filter(order => order.bill && !order.bill.paid && order.status !== 'cancelled').length;
        document.querySelector('[data-tab="bills"]').textContent = count ? 'Hesablar · ' + count : 'Hesablar';
        const pending = current.reservations.filter(booking => booking.status === 'pending').length;
        document.querySelector('[data-tab="reservations"]').textContent = pending ? 'Rezervlər · ' + pending : 'Rezervlər';
      }
    } catch (error) {
      if (error.status === 401) { stopAdmin(); adminLogin(); }
      else show('Panel yenilənmədi. Yenidən yoxlanılır.');
    }
  }, 4000);
}

const reservationStatus = { pending: 'Təsdiq gözləyir', confirmed: 'Rezerv olunub', cancelled: 'Ləğv edilib' };
const reserveDate = value => new Intl.DateTimeFormat('az-AZ', {
  timeZone: 'Asia/Baku', month: 'long', day: 'numeric'
}).format(value);
const slotLabel = (start, end) => time(start) + '–' + (reserveDate(start) === reserveDate(end) ? '' : reserveDate(end) + ' ') + time(end);

async function reservationsHome() {
  let schedule = await api('availability');
  header.innerHTML = '<a class="quiet" href="/admin">İşçi girişi</a>';
  app.innerHTML = `<section class="hero home"><h1>Masa Menyu</h1>
    <p>Boş masa seç və rezerv sorğusu göndər. Restoran təsdiq üçün sənə zəng edəcək.</p></section>
    <section aria-labelledby="tables-heading" class="reservation-section">
      <div class="row wrap"><h2 id="tables-heading">Masalar</h2><label>Rezerv tarixi
      <input type="date" id="booking-date" min="${schedule.today}" max="${schedule.lastDay}" value="${schedule.date}" required></label></div>
      <p class="muted">Hər rezerv ${schedule.durationMinutes} dəqiqəlikdir. Saatlar Bakı vaxtı ilə göstərilir.</p>
      <div id="table-availability" class="grid"></div>
      <section id="booking-panel" hidden></section>
    </section>
    <section class="panel install"><h2>iPhone-a əlavə et</h2><p>Safari-də Paylaş menyusundan <strong>Ana ekrana əlavə et</strong> seçin və <strong>Veb tətbiq kimi aç</strong> seçimini aktiv edin.</p></section>`;
  const grid = document.querySelector('#table-availability');
  const panel = document.querySelector('#booking-panel');
  const dateInput = document.querySelector('#booking-date');
  function drawTables() {
    const now = Date.now();
    grid.innerHTML = schedule.tables.map(table => {
      const occupied = schedule.date === schedule.today && (table.occupiedNow || table.occupiedUntil > now);
      const reserved = table.reservedNow;
      return `<article class="panel"><div class="row"><h3>${escape(table.name)}</h3>
        <span class="status ${occupied || reserved ? 'new' : ''}">${occupied ? 'Dolu' : reserved ? 'Rezerv olunub' : schedule.date === schedule.today ? 'Hazırda boş' : 'Rezervə açıq'}</span></div>
        ${occupied && table.occupiedUntil ? `<p class="muted">Təxmini boşalma vaxtı ${time(table.occupiedUntil)}</p>` : ''}
        ${table.slots.length ? `<ul class="reservation-slots">${table.slots.map(slot => `<li><strong>${slotLabel(slot.start, slot.end)}</strong> · ${reservationStatus[slot.status]}</li>`).join('')}</ul>` : '<p class="muted">Bu tarixə rezerv yoxdur.</p>'}
        ${table.menuPath ? `<a class="primary reserve-button" href="${escape(table.menuPath)}">Menyunu aç</a>` : ''}
        <button class="button reserve-button" data-reserve="${table.id}" type="button">Saat seç və rezerv et</button>
      </article>`;
    }).join('') || '<p class="muted">Hazırda rezerv üçün masa açılmayıb.</p>';
  }
  async function refreshDate() {
    const selected = dateInput.value;
    const next = await api('availability?date=' + encodeURIComponent(selected));
    if (selected !== dateInput.value) return;
    schedule = next;
    drawTables();
  }
  dateInput.onchange = async () => {
    panel.hidden = true;
    if (!dateInput.reportValidity()) return;
    grid.setAttribute('inert', '');
    try { await refreshDate(); }
    catch (error) { grid.textContent = 'Masalar yüklənmədi.'; show(error.message); }
    finally { grid.removeAttribute('inert'); }
  };
  grid.onclick = event => {
    const id = event.target.closest('[data-reserve]')?.dataset.reserve;
    const table = schedule.tables.find(entry => entry.id === id);
    if (!table || schedule.date !== dateInput.value) return;
    panel.hidden = false;
    panel.innerHTML = `<form class="panel editor">
      <h2>${escape(table.name)} üçün rezerv</h2><p class="muted">${reserveDate(Date.parse(schedule.date + 'T12:00:00+04:00'))}</p>
      <label>Saat<input type="time" name="time" required></label>
      <label>Mobil nömrə<input type="tel" name="phone" autocomplete="tel" placeholder="050 123 45 67" maxlength="40" required></label>
      <div class="row wrap"><button type="submit" class="primary">Rezerv sorğusu göndər</button>
      <button type="button" class="quiet" data-close>Bağla</button></div></form>`;
    const form = panel.querySelector('form');
    const date = schedule.date;
    const requestId = crypto.randomUUID();
    form.querySelector('[data-close]').onclick = () => { panel.hidden = true; event.target.focus(); };
    form.elements.time.focus();
    submit(form, async data => {
      await api('reservation/' + table.id, { date, requestId, time: data.get('time'), phone: data.get('phone') });
      if (panel.contains(form)) {
        panel.innerHTML = '<p class="panel" role="status">Sorğu göndərildi. Restoran rezervi dəqiqləşdirmək üçün sənə zəng edəcək.</p>';
      }
      try { await refreshDate(); } catch {}
    });
  };
  drawTables();
  setInterval(async () => {
    if (document.hidden || panel.querySelector('form') && !panel.hidden || grid.contains(document.activeElement) || !dateInput.validity.valid) return;
    try {
      const date = dateInput.value;
      const next = await api('availability?date=' + encodeURIComponent(date));
      if (date === dateInput.value && JSON.stringify(next) !== JSON.stringify(schedule)) {
        schedule = next;
        drawTables();
      }
    } catch {}
  }, 20000);
}

async function start() {
  const [, route, id] = location.pathname.split('/');
  if (route === 'admin') return admin();
  if (route === 'kassa') return staff('cashier');
  if (route === 'metbex') return staff('kitchen');
  if (route === 'm') return menu(id);
  if (route === 'menyu') return menu();
  if (route === 'odeme') {
    const order = await api('studio-order', {});
    storage.set('table:' + order.id, order.tableId);
    location.replace('/sifarish/' + order.id);
    return;
  }
  if (route === 'sifarish') return tracking(id);
  return reservationsHome();
}
start().catch(error => {
  app.innerHTML = `<section class="panel error"><h1>Səhifə açıla bilmədi</h1><p>${escape(error.message)}</p><a class="button" href="/">Ana səhifə</a></section>`;
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
