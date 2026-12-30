import { api } from '../api.js';
import {
  esc,
  CLASSES,
  formatINR,
  formatMonth,
  formatDate,
  icon,
} from '../utils.js';
import { studentUpiCard, bindStudentUpi, renderAdminClaims } from './upi.js';
import { openModal, toast, emptyState } from '../ui.js';

function loadCheckout() {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.onload = resolve;
    script.onerror = () => {
      script.remove();
      reject(new Error('Payment page load nahi hua. Internet check karein.'));
    };
    document.head.appendChild(script);
  });
}

// crypto.randomUUID sirf HTTPS par hota hai, getRandomValues har jagah
const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

// Network fail ho to agli click par wahi key jaye
const orderKeys = new Map();

async function payOnline(button, monthsCount, onPaid) {
  button.disabled = true;
  const enable = () => { button.disabled = false; };
  try {
    await loadCheckout();
    if (!orderKeys.has(monthsCount)) orderKeys.set(monthsCount, newKey());
    const order = await api('/api/payments/order', {
      method: 'POST',
      headers: { 'Idempotency-Key': orderKeys.get(monthsCount) },
      body: { monthsCount },
    });
    orderKeys.delete(monthsCount);
    const checkout = new window.Razorpay({
      key: order.keyId,
      order_id: order.orderId,
      amount: order.amountPaise,
      currency: 'INR',
      name: 'Paras Coaching',
      description: `Tuition fee (${monthsCount} month)`,
      prefill: { name: order.name, email: order.email, contact: order.phone },
      modal: { ondismiss: enable },
      handler: async (response) => {
        try {
          const result = await api('/api/payments/verify', { method: 'POST', body: response });
          toast(`Payment successful! Receipt ${result.receiptNo}`, 'ok', 5000);
          onPaid();
        } catch (err) {
          toast(err.message, 'err', 8000);
        }
      },
    });
    checkout.open();
  } catch (err) {
    toast(err.message, 'err');
    enable();
  }
}

export async function render(container, ctx) {
  const user = ctx.user;

  // STUDENT personal fee status & receipts
  if (user.role === 'student') {
    const data = await api('/api/fees/overview');
    const st = data.student;
    container.innerHTML = `
      <div class="anim-enter">
        <div class="kpi-grid">
          <div class="kpi-card">
            <div class="kpi-label"><span>Fee Status</span><span class="badge ${st.isDue ? 'badge-danger' : 'badge-ok'}">${st.isDue ? 'Pending' : 'Paid'}</span></div>
            <div class="kpi-value" style="font-size:1.3rem">${st.isDue ? 'Due Now' : 'Up to Date'}</div>
            <div class="kpi-sub">Current month: ${esc(formatMonth(data.currMonth))}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>Fees Paid Until</span></div>
            <div class="kpi-value" style="font-size:1.3rem">${esc(st.paidUntilLabel)}</div>
            <div class="kpi-sub">Auto-reminders send on 1st of month if unpaid</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>Monthly Tuition Fee</span></div>
            <div class="kpi-value">${formatINR(st.monthlyFee)}</div>
            <div class="kpi-sub">Class ${st.classGrade} · ${esc(st.rollNo)}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>Total Receipts</span></div>
            <div class="kpi-value">${data.payments.length}</div>
            <div class="kpi-sub">Verified coaching receipts</div>
          </div>
        </div>

        ${studentUpiCard(data)}

        ${
          data.onlinePayments && st.monthlyFee > 0
            ? `
        <div class="card" style="margin-bottom:20px">
          <div class="card-header"><h3>Online Fees Jama Karein</h3></div>
          <div class="toolbar">
            <select id="onlineMonths" class="select" style="width:auto" aria-label="Kitne mahine">
              ${[1, 2, 3, 6, 12].map((n) => `<option value="${n}">${n} Month — ${formatINR(st.monthlyFee * n)}</option>`).join('')}
            </select>
            <button type="button" class="btn btn-primary" id="payOnlineBtn">${icon('wallet')} Pay Online</button>
          </div>
          <div class="muted text-xs">UPI, Card, Net Banking — Razorpay ke secure checkout se</div>
        </div>`
            : ''
        }

        <div class="card">
          <div class="card-header"><h3>My Payment History</h3></div>
          ${
            data.payments.length === 0
              ? emptyState({ title: 'No payments recorded yet', description: 'Receipts will appear here after your fee is deposited.' })
              : `
            <div class="table-wrap">
              <table>
                <thead><tr><th>Receipt No</th><th>Amount</th><th>Paid Until</th><th>Mode</th><th>Date</th></tr></thead>
                <tbody>
                  ${data.payments
                    .map(
                      (p) => `
                    <tr>
                      <td class="mono" style="font-weight:600">${esc(p.receipt_no)}</td>
                      <td class="mono">${formatINR(p.amount)}</td>
                      <td><span class="badge badge-ok">${esc(formatMonth(p.paid_until_after))}</span></td>
                      <td style="text-transform:uppercase">${esc(p.mode)}</td>
                      <td class="muted text-xs">${esc(formatDate(p.paid_at))}</td>
                    </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          `
          }
        </div>
      </div>
    `;
    bindStudentUpi(container, () => render(container, ctx));
    container.querySelector('#payOnlineBtn')?.addEventListener('click', (e) => {
      payOnline(e.currentTarget, Number(container.querySelector('#onlineMonths').value), () => render(container, ctx));
    });
    return;
  }

  // ADMIN fees & start-of-month parent reminder engine
  let classFilter = 'all';
  let statusFilter = 'all';

  async function loadAdminFees() {
    const params = new URLSearchParams();
    if (classFilter !== 'all') params.set('classGrade', classFilter);
    if (statusFilter !== 'all') params.set('status', statusFilter);

    const data = await api(`/api/fees/overview?${params.toString()}`);
    const s = data.summary;

    container.innerHTML = `
      <div class="anim-enter">
        <div class="kpi-grid anim-stagger">
          <div class="kpi-card">
            <div class="kpi-label"><span>Paid Students</span></div>
            <div class="kpi-value" style="color:var(--ok)">${s.paidCount}</div>
            <div class="kpi-sub">Up to ${esc(data.currMonthLabel)}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>Pending Students</span></div>
            <div class="kpi-value" style="color:var(--danger)">${s.dueCount}</div>
            <div class="kpi-sub">Auto-alerted on 1st of month</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>Pending Amount</span></div>
            <div class="kpi-value">${formatINR(s.pendingAmount)}</div>
            <div class="kpi-sub">Across visible batches</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>Reminder Logs</span></div>
            <div class="kpi-value">${data.reminderLogs.length}</div>
            <div class="kpi-sub">Circuit-breaker protected</div>
          </div>
        </div>

        <div class="toolbar" style="justify-content:space-between">
          <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
            <select id="feeClassSel" class="select" style="width:auto">
              <option value="all" ${classFilter === 'all' ? 'selected' : ''}>All Classes (6–12)</option>
              ${CLASSES.map((g) => `<option value="${g}" ${classFilter === String(g) ? 'selected' : ''}>Class ${g}</option>`).join('')}
            </select>
            <select id="feeStatusSel" class="select" style="width:auto">
              <option value="all" ${statusFilter === 'all' ? 'selected' : ''}>All Status</option>
              <option value="due" ${statusFilter === 'due' ? 'selected' : ''}>Unpaid / Due Only</option>
              <option value="paid" ${statusFilter === 'paid' ? 'selected' : ''}>Paid Only</option>
            </select>
          </div>
          <button class="btn btn-accent" id="runRemindersBtn">
            ${icon('send')} Run Start-of-Month Reminders Now
          </button>
        </div>

        <div id="upiClaims"></div>

        <div class="card" style="margin-bottom:20px">
          <div class="card-header">
            <h3>Student Fee Status ("Kab Tak Jama Hai")</h3>
            <span class="badge badge-brand">${esc(data.currMonthLabel)}</span>
          </div>
          ${
            data.students.length === 0
              ? emptyState({ title: 'No students match filter', description: 'Try switching class or fee status filters.' })
              : `
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Student</th>
                    <th>Class</th>
                    <th>Monthly Fee</th>
                    <th>Paid Until</th>
                    <th>Parent Alert</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  ${data.students
                    .map(
                      (st) => `
                    <tr>
                      <td>
                        <div style="font-weight:600">${esc(st.fullName)}</div>
                        <div class="muted text-xs">${esc(st.parentName)} · <span class="mono">${esc(st.parentPhone)}</span></div>
                      </td>
                      <td><span class="badge badge-neutral">Class ${st.classGrade}</span></td>
                      <td class="mono">${formatINR(st.monthlyFee)}</td>
                      <td>
                        <span class="badge ${st.isDue ? 'badge-danger' : 'badge-ok'}">
                          ${st.isDue ? 'Due · ' : 'Paid · '}${esc(st.paidUntilLabel)}
                        </span>
                      </td>
                      <td>
                        ${
                          st.reminderStatus
                            ? `<span class="badge ${st.reminderStatus === 'sent' ? 'badge-ok' : 'badge-warn'}">${esc(st.reminderStatus)}</span>`
                            : `<span class="muted text-xs">${st.isDue ? 'Pending run' : 'Not needed'}</span>`
                        }
                      </td>
                      <td>
                        <div style="display:flex;gap:6px;flex-wrap:wrap">
                          <button class="btn btn-primary btn-sm" data-record-pay="${st.id}" data-name="${esc(st.fullName)}" data-fee="${st.monthlyFee}">Collect</button>
                          ${
                            st.isDue
                              ? `<a class="btn btn-outline btn-sm" href="${esc(st.waLink)}" target="_blank" rel="noopener noreferrer">WhatsApp</a>`
                              : ''
                          }
                        </div>
                      </td>
                    </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
          `
          }
        </div>

        <div class="grid-2">
          <div class="card">
            <div class="card-header"><h3>Recent Parent Fee Reminders</h3></div>
            ${
              data.reminderLogs.length === 0
                ? '<p class="muted text-sm">No reminders dispatched yet.</p>'
                : data.reminderLogs
                    .slice(0, 6)
                    .map(
                      (r) => `
                <div style="padding:10px 0;border-bottom:1px solid var(--border)">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px">
                    <strong class="text-sm">${esc(r.student_name)} (Class ${r.class_grade})</strong>
                    <span class="badge ${r.status === 'sent' ? 'badge-ok' : 'badge-warn'}">${esc(r.status)}</span>
                  </div>
                  <div class="muted text-xs" style="margin-bottom:6px">${esc(r.message_body)}</div>
                  <a class="text-xs" style="color:var(--brand);font-weight:600" href="${esc(r.waLink)}" target="_blank" rel="noopener noreferrer">Open in WhatsApp →</a>
                </div>`
                    )
                    .join('')
            }
          </div>

          <div class="card">
            <div class="card-header"><h3>Recent Payment Receipts</h3></div>
            ${
              data.recentPayments.length === 0
                ? '<p class="muted text-sm">No receipts yet.</p>'
                : data.recentPayments
                    .slice(0, 8)
                    .map(
                      (p) => `
                <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid var(--border);gap:10px">
                  <div>
                    <div style="font-weight:600;font-size:0.88rem">${esc(p.student_name)} (Class ${p.class_grade})</div>
                    <div class="muted text-xs mono">${esc(p.receipt_no)} · ${esc(p.mode.toUpperCase())}</div>
                  </div>
                  <div style="text-align:right">
                    <div class="mono" style="font-weight:700;color:var(--ok)">${formatINR(p.amount)}</div>
                    <div class="muted text-xs">Until ${esc(formatMonth(p.paid_until_after))}</div>
                  </div>
                </div>`
                    )
                    .join('')
            }
          </div>
        </div>
      </div>
    `;

    renderAdminClaims(container.querySelector('#upiClaims'), loadAdminFees).catch((e) => toast(e.message, 'err'));
    container.querySelector('#feeClassSel')?.addEventListener('change', (e) => {
      classFilter = e.target.value;
      loadAdminFees();
    });
    container.querySelector('#feeStatusSel')?.addEventListener('change', (e) => {
      statusFilter = e.target.value;
      loadAdminFees();
    });

    const reminderKey = newKey();
    container.querySelector('#runRemindersBtn')?.addEventListener('click', async () => {
      const btn = container.querySelector('#runRemindersBtn');
      btn.disabled = true;
      btn.textContent = 'Sending...';
      try {
        const { jobId } = await api('/api/fees/reminders/run', {
          method: 'POST',
          headers: { 'Idempotency-Key': reminderKey },
          body: { forceResend: true },
        });
        let job = { status: 'queued' };
        for (let i = 0; i < 30 && !['done', 'failed'].includes(job.status); i++) {
          await new Promise((r) => setTimeout(r, 1000));
          job = await api(`/api/fees/reminders/jobs/${jobId}`);
        }
        if (job.status === 'done') {
          const r = job.result;
          toast(`${r.totalUnpaid} unpaid: ${r.sentCount} sent, ${r.queuedFallbackCount} failed.`, r.queuedFallbackCount ? 'warn' : 'ok', 4200);
        } else {
          toast('Reminders background mein chal rahe hain. Thodi der baad logs dekhein.', 'info', 4200);
        }
        loadAdminFees();
      } catch (err) {
        toast(err.message, 'err');
      } finally {
        btn.disabled = false;
      }
    });

    container.querySelectorAll('[data-record-pay]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const studentId = Number(btn.dataset.recordPay);
        const name = btn.dataset.name;
        const monthlyFee = Number(btn.dataset.fee);

        openModal({
          title: `Record Fee Payment — ${name}`,
          bodyHtml: `
            <form id="payForm" class="modal-form">
              <div class="form-row-2">
                <div class="field">
                  <label>Months to Pay</label>
                  <select name="monthsCount" id="payMonths" class="select">
                    <option value="1">1 Month (${formatINR(monthlyFee)})</option>
                    <option value="2">2 Months (${formatINR(monthlyFee * 2)})</option>
                    <option value="3">3 Months (${formatINR(monthlyFee * 3)})</option>
                    <option value="6">6 Months (${formatINR(monthlyFee * 6)})</option>
                    <option value="12">12 Months (${formatINR(monthlyFee * 12)})</option>
                  </select>
                </div>
                <div class="field">
                  <label>Payment Mode</label>
                  <select name="mode" class="select">
                    <option value="upi">UPI / GPay / PhonePe</option>
                    <option value="cash">Cash at Desk</option>
                    <option value="bank">Bank Transfer</option>
                    <option value="card">Card</option>
                  </select>
                </div>
              </div>
              <div class="field">
                <label>Reference / Transaction ID (optional)</label>
                <input name="referenceId" class="input" placeholder="e.g. UTR / UPI Ref ID" />
              </div>
              <div class="modal-footer">
                <button type="button" class="btn btn-outline btn-sm" data-close-modal>Cancel</button>
                <button type="submit" class="btn btn-primary btn-sm">Confirm & Generate Receipt</button>
              </div>
            </form>
          `,
          onMount(backdrop, close) {
            const paymentKey = newKey(); // form dobara submit ho to bhi ek hi receipt
            backdrop.querySelector('#payForm')?.addEventListener('submit', async (e) => {
              e.preventDefault();
              const fd = new FormData(e.target);
              try {
                const res = await api('/api/fees/pay', {
                  method: 'POST',
                  headers: { 'Idempotency-Key': paymentKey },
                  body: {
                    studentId,
                    monthsCount: Number(fd.get('monthsCount')),
                    mode: fd.get('mode'),
                    referenceId: fd.get('referenceId'),
                  },
                });
                toast(`Receipt ${res.receiptNo} saved! Paid until ${res.paidUntilLabel}`, 'ok', 4000);
                close();
                loadAdminFees();
              } catch (err) {
                toast(err.message, 'err');
              }
            });
          },
        });
      });
    });
  }

  await loadAdminFees();
}
