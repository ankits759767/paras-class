import { api } from '../api.js';
import { esc, formatINR, formatDate } from '../utils.js';
import { toast } from '../ui.js';

const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
const STATUS = { pending: ['badge-warn', 'Verification pending'], approved: ['badge-ok', 'Approved'], rejected: ['badge-danger', 'Rejected'] };

export function studentUpiCard(data) {
  if (!data.upiEnabled || data.student.monthlyFee <= 0) return '';
  const last = data.upiClaim;
  const badge = last ? `<p><span class="badge ${STATUS[last.status][0]}">${STATUS[last.status][1]}</span>
    <span class="text-sm">${formatINR(last.amount)} · UTR <span class="mono">${esc(last.utr)}</span></span></p>` : '';
  const form = last?.status === 'pending' ? '' : `
    <div class="toolbar">
      <select id="upiMonths" class="select" style="width:auto" aria-label="Kitne mahine">
        ${[1, 2, 3, 6, 12].map((n) => `<option value="${n}">${n} Month — ${formatINR(data.student.monthlyFee * n)}</option>`).join('')}
      </select>
      <button type="button" class="btn btn-primary" id="upiShowQr">QR Code Dikhayein</button>
    </div>
    <div id="upiBox"></div>`;
  return `<div class="card" style="margin-bottom:20px">
    <div class="card-header"><h3>UPI se Fees Bharein (PhonePe / GPay / Paytm)</h3></div>${badge}${form}</div>`;
}

export function bindStudentUpi(container, reload) {
  const select = container.querySelector('#upiMonths');
  const box = container.querySelector('#upiBox');
  select?.addEventListener('change', () => { box.innerHTML = ''; }); // purana QR = purana amount
  container.querySelector('#upiShowQr')?.addEventListener('click', async () => {
    const monthsCount = Number(select.value);
    try {
      const q = await api(`/api/upi/qr?months=${monthsCount}`);
      box.innerHTML = `
        <div style="text-align:center;margin:12px 0">
          <img src="${esc(q.qr)}" alt="UPI QR code" width="240" height="240" />
          <div style="font-weight:700">${formatINR(q.amount)}</div>
          <div class="muted text-sm">UPI ID: <span class="mono">${esc(q.upiId)}</span></div>
          <p><a class="btn btn-outline btn-sm" href="${esc(q.uri)}">Phone par UPI app kholein</a></p>
        </div>
        <form id="utrForm" class="modal-form">
          <div class="field">
            <label for="utrInput">Payment ke baad 12 digit UTR / UPI Ref No likhein</label>
            <input id="utrInput" name="utr" class="input mono" inputmode="numeric" pattern="[0-9]{12}" maxlength="12" required />
          </div>
          <button type="submit" class="btn btn-primary">Verification ke liye bhejein</button>
        </form>`;
      const key = newKey();
      box.querySelector('#utrForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api('/api/upi/claims', {
            method: 'POST',
            headers: { 'Idempotency-Key': key },
            body: { monthsCount, utr: new FormData(e.target).get('utr') },
          });
          toast('Bhej diya! Admin verify karke receipt banayega.', 'ok', 4500);
          reload();
        } catch (err) {
          toast(err.message, 'err');
        }
      });
    } catch (err) {
      toast(err.message, 'err');
    }
  });
}

export async function renderAdminClaims(slot, reload) {
  if (!slot) return;
  const { claims } = await api('/api/upi/claims');
  if (!claims.length) { slot.innerHTML = ''; return; }
  slot.innerHTML = `<div class="card" style="margin-bottom:20px">
    <div class="card-header"><h3>UPI Payments — Verify Karein (${claims.length})</h3></div>
    <p class="muted text-xs">Approve karne se pehle bank / UPI app mein UTR aur amount zaroor milayein.</p>
    <div class="table-wrap"><table>
      <thead><tr><th>Student</th><th>Amount</th><th>UTR</th><th>Date</th><th>Action</th></tr></thead>
      <tbody>${claims.map((c) => `<tr>
        <td>${esc(c.full_name)} (Class ${c.class_grade})</td>
        <td class="mono">${formatINR(c.amount)}</td>
        <td class="mono">${esc(c.utr)}</td>
        <td class="muted text-xs">${esc(formatDate(c.created_at.slice(0, 10)))}</td>
        <td><button class="btn btn-primary btn-sm" data-claim="${c.id}" data-action="approve">Approve</button>
            <button class="btn btn-outline btn-sm" data-claim="${c.id}" data-action="reject">Reject</button></td>
      </tr>`).join('')}</tbody>
    </table></div></div>`;
  slot.querySelectorAll('[data-claim]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm(`${btn.dataset.action === 'approve' ? 'Paise mil gaye? Approve' : 'Reject'} karein?`)) return;
      btn.disabled = true;
      try {
        await api(`/api/upi/claims/${btn.dataset.claim}/${btn.dataset.action}`, { method: 'POST' });
        toast('Ho gaya.', 'ok');
      } catch (err) {
        toast(err.message, 'err');
      }
      reload();
    });
  });
}
