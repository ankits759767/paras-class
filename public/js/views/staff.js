import { api } from '../api.js';
import { esc, CLASSES, icon } from '../utils.js';
import { openModal, toast, emptyState } from '../ui.js';

export async function render(container) {
  const data = await api('/api/staff');
  const staff = data.staff || [];

  container.innerHTML = `
    <div class="anim-enter">
      <div class="card-header">
        <div>
          <h3>Faculty & Staff Directory</h3>
          <p class="muted text-sm" style="margin:2px 0 0">Assign specific classes (6 to 12) so each teacher only sees their batches.</p>
        </div>
        <button class="btn btn-primary" id="addStaffBtn">${icon('plus')} Add Staff Member</button>
      </div>

      ${
        staff.length === 0
          ? emptyState({
              title: 'No staff members added',
              description: 'Add teachers and assign them to classes 6–12.',
              ctaLabel: 'Add Staff Member',
              ctaAttr: 'id="emptyAddStaffBtn"',
            })
          : `
        <div class="grid-2 anim-stagger">
          ${staff
            .map(
              (s) => `
            <div class="card">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px">
                <div>
                  <h4 style="font-size:1.05rem">${esc(s.fullName)}</h4>
                  <div class="muted text-xs">${esc(s.email)} · ${esc(s.phone || 'No phone')}</div>
                  <div style="margin-top:8px">
                    <span class="badge badge-brand">${esc(s.subjectSpecialty)}</span>
                    <span class="badge badge-ok">${s.presentDays}/${s.totalDays} Days Present</span>
                  </div>
                </div>
                <button class="btn btn-danger btn-sm btn-icon" data-del-staff="${s.id}" data-name="${esc(s.fullName)}" title="Remove staff">${icon('trash')}</button>
              </div>
              <div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--border);display:flex;gap:6px;flex-wrap:wrap;align-items:center">
                <span class="text-xs muted" style="font-weight:600">Assigned:</span>
                ${s.assignedClasses.map((g) => `<span class="badge badge-neutral">Class ${g}</span>`).join('')}
              </div>
            </div>`
            )
            .join('')}
        </div>
      `
      }
    </div>
  `;

  function openAddStaff() {
    openModal({
      title: 'Add Faculty / Staff Member',
      bodyHtml: `
        <form id="addStaffForm" class="modal-form">
          <div class="form-row-2">
            <div class="field">
              <label>Full Name *</label>
              <input name="fullName" class="input" required placeholder="e.g. Amit Kulkarni" />
            </div>
            <div class="field">
              <label>Subject Specialty *</label>
              <input name="subjectSpecialty" class="input" required placeholder="Mathematics / Physics" />
            </div>
          </div>
          <div class="form-row-2">
            <div class="field">
              <label>Email *</label>
              <input name="email" type="email" class="input" required placeholder="teacher@parascoaching.in" />
            </div>
            <div class="field">
              <label>Phone</label>
              <input name="phone" class="input" placeholder="9811122233" />
            </div>
          </div>
          <div class="field">
            <label>Password</label>
            <input name="password" type="password" class="input" minlength="8" maxlength="72" autocomplete="new-password" placeholder="8+ characters, letter aur number" required />
          </div>
          <div class="field">
            <label>Assign Classes (6–12) *</label>
            <div class="class-checks">
              ${CLASSES.map((g) => `<label class="class-check"><input type="checkbox" name="assignedClasses" value="${g}" /> Class ${g}</label>`).join('')}
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-outline btn-sm" data-close-modal>Cancel</button>
            <button type="submit" class="btn btn-primary btn-sm">Add Staff</button>
          </div>
        </form>
      `,
      onMount(backdrop, close) {
        backdrop.querySelector('#addStaffForm')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          const classes = fd.getAll('assignedClasses').map(Number);
          if (classes.length === 0) {
            toast('Select at least one class (6–12).', 'warn');
            return;
          }
          try {
            await api('/api/staff', {
              method: 'POST',
              body: {
                fullName: fd.get('fullName'),
                subjectSpecialty: fd.get('subjectSpecialty'),
                email: fd.get('email'),
                phone: fd.get('phone'),
                password: fd.get('password'),
                assignedClasses: classes,
              },
            });
            toast('Staff member added!', 'ok');
            close();
            render(container);
          } catch (err) {
            toast(err.message, 'err');
          }
        });
      },
    });
  }

  container.querySelector('#addStaffBtn')?.addEventListener('click', openAddStaff);
  container.querySelector('#emptyAddStaffBtn')?.addEventListener('click', openAddStaff);
  container.querySelectorAll('[data-del-staff]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm(`Remove ${btn.dataset.name}?`)) return;
      try {
        await api(`/api/staff/${btn.dataset.delStaff}`, { method: 'DELETE' });
        toast('Staff member removed.', 'ok');
        render(container);
      } catch (err) {
        toast(err.message, 'err');
      }
    });
  });
}
