const subtotal = 2200;
const serviceFee = 110;
const money = cents => (cents / 100).toFixed(2).replace('.', ',') + ' ₼';
const dialog = document.querySelector('#wallet-dialog');
const status = document.querySelector('#demo-status');
let wallet;
let tip = 0;
const total = () => subtotal + serviceFee + tip;

document.querySelector('.tip-options').addEventListener('change', event => {
  tip = Math.round(subtotal * Number(event.target.value) / 100);
  document.querySelector('#tip').textContent = money(tip);
  document.querySelector('#total').textContent = money(total());
  status.hidden = true;
});
document.querySelector('.payment-actions').addEventListener('click', event => {
  const selected = event.target.closest('[data-wallet]');
  if (!selected) return;
  wallet = selected.dataset.wallet;
  dialog.returnValue = '';
  document.querySelector('#wallet-title').textContent = wallet;
  document.querySelector('#wallet-total').textContent = money(total());
  dialog.showModal();
});
dialog.addEventListener('close', () => {
  if (dialog.returnValue !== 'confirm') return;
  status.textContent = wallet + ' · ' + money(total()) + ' məbləğində test tamamlandı.';
  status.hidden = false;
});
