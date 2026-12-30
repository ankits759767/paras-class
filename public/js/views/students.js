import { api } from '../api.js';
import {
  esc,
  debounce,
  CLASSES,
  formatINR,
  formatMonth,
  icon,
} from '../utils.js';
import { openModal, toast, emptyState, skeletonTable } from '../ui.js';

export async function render(container, ctx) {
  const isAdmin = ctx.user.role === 'admin';
  const availableClasses = isAdmin ? CLASSES : ctx.user.assignedClasses || [];
  let selectedClass = ctx.params?.classGrade || 'all';
  let feeFilter = 'all';
  let searchQuery = '';
  let abortCtrl = null;

  container.innerHTML = `
    <div class="anim-enter">
      <div class="pill-bar" id="classPills">
        <button class="pill ${selectedClass === 'all' ? 'active' : ''}" data-cls="all">All Classes</button>
        ${availableClasses
          .map(
            (g) => `<button class="pill ${Number(selectedClass) === g ? 'active' : ''}" data-cls="${g}">Class ${g}</button>`
          )
          .join('')}
      </div>

      <div class="toolbar">
        <div class="input-search-wrap">
          ${icon('search')}
          <input type="search" id="studentSearch" class="input" placeholder="Search by name, roll no, email, parent..." autocomplete="off" />
          <span class="search-spinner" id="searchSpinner"></span>
        </div>
        ${
          isAdmin
            ? `
          <select id="feeStatusFilter" class="select" style="width:auto;min-width:140px">
            <option value="all">All Fees</option>
            <option value="due">Fees Due</option>
            <option value="paid">Fees Paid</option>
          </select>
          <button class="btn btn-primary" id="addStudentBtn">${icon('plus')} Add Student</button>
        `
            : ''
        }
      </div>

      <div id="studentsTableArea">${skeletonTable(6)}</div>
    </div>
  `;

  const tableArea = container.querySelector('#studentsTableArea');
  const spinner = container.querySelector('#searchSpinner');

  async function loadStudents() {
    if (abortCtrl) abortCtrl.abort();
    abortCtrl = new AbortController();
    spinner?.classList.add('active');

    const params = new URLSearchParams();
    if (selectedClass !== 'all') params.set('classGrade', String(selectedClass));
    if (searchQuery) params.set('q', searchQuery);
    if (feeFilter !== 'all') params.set('feeStatus', feeFilter);

    try {
      const data = await api(`/api/students?${params.toString()}`, { signal: abortCtrl.signal });
      const list = data.students || [];

      if (list.length === 0) {
        tableArea.innerHTML = emptyState({
          title: 'Koi student nahi mila',
          description: searchQuery
            ? `"${searchQuery}" se matching koi student is filter mein nahi hai.`
            : 'Is class mein abhi koi student register nahi hua hai.',
          ctaLabel: isAdmin ? 'Add New Student' : '',
          ctaAttr: 'id="emptyAddStudentBtn"',
        });
        tableArea.querySelector('#emptyAddStudentBtn')?.addEventListener('click', openAddModal);
        return;
      }

      tableArea.innerHTML = `
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Student</th>
                <th>Class</th>
                <th>Attendance</th>
                ${isAdmin ? '<th>Parent</th><th>Fees Paid Until</th><th>Action</th>' : '<th>Parent Name</th>'}
              </tr>
            </thead>
            <tbody>
              ${list
                .map(
                  (st) => `
                <tr>
                  <td>
                    <div style="font-weight:600">${esc(st.fullName)}</div>
                    <div class="muted text-xs mono">${esc(st.rollNo)} · ${esc(st.email)}</div>
                  </td>
                  <td><span class="badge badge-brand">Class ${st.classGrade}</span></td>
                  <td>
                    <span class="badge ${st.attendancePct >= 75 ? 'badge-ok' : 'badge-warn'} mono">${st.attendancePct}%</span>
                    <span class="muted text-xs">(${st.presentDays}/${st.totalAttDays})</span>
                  </td>
                  ${
                    isAdmin
                      ? `
                    <td>
                      <div style="font-size:0.86rem;font-weight:500">${esc(st.parentName)}</div>
                      <div class="muted text-xs mono">${esc(st.parentPhone)}</div>
                    </td>
                    <td>
                      <span class="badge ${st.isFeeDue ? 'badge-danger' : 'badge-ok'}">
                        ${st.isFeeDue ? 'Due · ' : 'Paid · '}${esc(formatMonth(st.paidUntil))}
                      </span>
                      <div class="muted text-xs">${formatINR(st.monthlyFee)}/mo</div>
                    </td>
                    <td>
                      <div style="display:flex;gap:6px">
                        <button class="btn btn-outline btn-sm" data-pay-student="${st.id}">Fees</button>
                        <button class="btn btn-danger btn-sm btn-icon" data-del-student="${st.id}" data-name="${esc(st.fullName)}" title="Remove student">${icon('trash')}</button>
                      </div>
                    </td>
                  `
                      : `<td>${esc(st.parentName || '—')}</td>`
                  }
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      `;

      tableArea.querySelectorAll('[data-pay-student]').forEach((b) => {
        b.addEventListener('click', () => ctx.navigate('fees'));
      });
      tableArea.querySelectorAll('[data-del-student]').forEach((b) => {
        b.addEventListener('click', async () => {
          if (!confirm(`Remove ${b.dataset.name} from active students?`)) return;
          try {
            await api(`/api/students/${b.dataset.delStudent}`, { method: 'DELETE' });
            toast('Student removed.', 'ok');
            loadStudents();
          } catch (err) {
            toast(err.message, 'err');
          }
        });
      });
    } catch (err) {
      if (err.name === 'AbortError') return;
      toast(err.message, 'err');
    } finally {
      spinner?.classList.remove('active');
    }
  }

  function openAddModal() {
    const feesMap = ctx.settings?.class_fees || {};
    openModal({
      title: 'Add New Student (Class 6–12)',
      bodyHtml: `
        <form id="addStudentForm" class="modal-form">
          <div class="form-row-2">
            <div class="field">
              <label>Full Name *</label>
              <input name="fullName" class="input" required placeholder="e.g. Rohan Kumar" />
            </div>
            <div class="field">
              <label>Class (6–12) *</label>
              <select name="classGrade" id="newStudentClass" class="select" required>
                ${CLASSES.map((g) => `<option value="${g}" ${Number(selectedClass) === g ? 'selected' : ''}>Class ${g}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="form-row-2">
            <div class="field">
              <label>Email *</label>
              <input name="email" type="email" class="input" required placeholder="student@parascoaching.in" />
            </div>
            <div class="field">
              <label>Password</label>
              <input name="password" type="password" class="input" minlength="8" maxlength="72" autocomplete="new-password" placeholder="8+ characters, letter aur number" required />
            </div>
          </div>
          <div class="form-row-2">
            <div class="field">
              <label>Parent Name *</label>
              <input name="parentName" class="input" required placeholder="Father / Mother name" />
            </div>
            <div class="field">
              <label>Parent WhatsApp / Phone *</label>
              <input name="parentPhone" class="input" required placeholder="9876543210" />
            </div>
          </div>
          <div class="form-row-2">
            <div class="field">
              <label>Monthly Fee (₹)</label>
              <input name="monthlyFee" id="newStudentFee" type="number" class="input" value="${feesMap[6] || 1200}" required />
            </div>
            <div class="field">
              <label>Paid Until (Month)</label>
              <input name="paidUntil" type="month" class="input" />
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-outline btn-sm" data-close-modal>Cancel</button>
            <button type="submit" class="btn btn-primary btn-sm">Save Student</button>
          </div>
        </form>
      `,
      onMount(backdrop, close) {
        const clsEl = backdrop.querySelector('#newStudentClass');
        const feeEl = backdrop.querySelector('#newStudentFee');
        clsEl?.addEventListener('change', () => {
          feeEl.value = feesMap[clsEl.value] || 1500;
        });
        backdrop.querySelector('#addStudentForm')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          try {
            await api('/api/students', {
              method: 'POST',
              body: Object.fromEntries(fd.entries()),
            });
            toast('Student added successfully!', 'ok');
            close();
            loadStudents();
          } catch (err) {
            toast(err.message, 'err');
          }
        });
      },
    });
  }

  // Class pill switcher
  container.querySelectorAll('[data-cls]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedClass = btn.dataset.cls;
      container.querySelectorAll('[data-cls]').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      loadStudents();
    });
  });

  // Debounced search (280ms) with AbortController
  const onDebouncedSearch = debounce((val) => {
    searchQuery = val.trim();
    loadStudents();
  }, 280);

  container.querySelector('#studentSearch')?.addEventListener('input', (e) => {
    onDebouncedSearch(e.target.value);
  });

  container.querySelector('#feeStatusFilter')?.addEventListener('change', (e) => {
    feeFilter = e.target.value;
    loadStudents();
  });

  container.querySelector('#addStudentBtn')?.addEventListener('click', openAddModal);

  await loadStudents();
}
