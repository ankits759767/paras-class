import { api } from '../api.js';
import { esc, CLASSES, getTodayStr, formatDate } from '../utils.js';
import { toast, skeletonTable, emptyState } from '../ui.js';

export async function render(container, ctx) {
  const user = ctx.user;
  let date = getTodayStr();
  let roleTab = user.role === 'student' ? 'student' : 'student';
  let classGrade = ctx.params?.classGrade || (user.role === 'staff' ? user.assignedClasses?.[0] || 10 : 10);

  if (user.role === 'student') {
    const data = await api(`/api/attendance/daily?date=${date}`);
    container.innerHTML = `
      <div class="anim-enter">
        ${
          data.holiday
            ? `<div class="holiday-banner"><strong>Holiday:</strong> ${esc(data.holiday.title)} (${esc(formatDate(date))})</div>`
            : ''
        }
        <div class="card">
          <div class="card-header">
            <h3>My Daily Attendance History</h3>
            <span class="badge badge-brand">Class ${user.classGrade}</span>
          </div>
          ${
            data.history.length === 0
              ? emptyState({ title: 'No attendance marked yet', description: 'Your daily attendance records will appear here.' })
              : `
            <div class="table-wrap">
              <table>
                <thead><tr><th>Date</th><th>Status</th><th>Remark</th></tr></thead>
                <tbody>
                  ${data.history
                    .map(
                      (h) => `
                    <tr>
                      <td class="mono">${esc(formatDate(h.date))}</td>
                      <td><span class="badge ${h.status === 'present' ? 'badge-ok' : h.status === 'absent' ? 'badge-danger' : h.status === 'holiday' ? 'badge-warn' : 'badge-info'}" style="text-transform:capitalize">${esc(h.status)}</span></td>
                      <td class="muted">${esc(h.remark || '—')}</td>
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
    return;
  }

  const isAdmin = user.role === 'admin';
  const availableClasses = isAdmin ? CLASSES : user.assignedClasses || [];

  container.innerHTML = `
    <div class="anim-enter">
      <div class="toolbar">
        <div class="pill-bar" style="margin:0">
          <button class="pill active" data-role-tab="student">Students</button>
          <button class="pill" data-role-tab="staff">${isAdmin ? 'Staff' : 'My Attendance'}</button>
          ${isAdmin ? `<button class="pill" data-role-tab="admin">Admin</button>` : ''}
        </div>
        <input type="date" id="attDateInput" class="input" style="width:auto" value="${date}" />
        <select id="attClassSelect" class="select" style="width:auto">
          ${availableClasses.map((g) => `<option value="${g}" ${Number(classGrade) === g ? 'selected' : ''}>Class ${g}</option>`).join('')}
        </select>
        <button class="btn btn-primary btn-sm" id="markAllPresentBtn">Mark All Present</button>
      </div>

      <div id="attHolidaySlot"></div>
      <div id="attSheetArea">${skeletonTable(6)}</div>
    </div>
  `;

  const sheetArea = container.querySelector('#attSheetArea');
  const holidaySlot = container.querySelector('#attHolidaySlot');
  const classSelect = container.querySelector('#attClassSelect');
  let currentEntries = [];

  async function loadSheet() {
    classSelect.style.display = roleTab === 'student' ? 'block' : 'none';
    sheetArea.innerHTML = skeletonTable(5);

    const params = new URLSearchParams({ date, role: roleTab });
    if (roleTab === 'student' && classGrade) params.set('classGrade', String(classGrade));

    try {
      const data = await api(`/api/attendance/daily?${params.toString()}`);
      currentEntries = data.entries || [];

      holidaySlot.innerHTML = data.holiday
        ? `<div class="holiday-banner">
             <div><strong>Holiday Scheduled (${esc(formatDate(date))}):</strong> ${esc(data.holiday.title)} — ${esc(data.holiday.description || 'Institute closed.')}</div>
           </div>`
        : '';

      if (currentEntries.length === 0) {
        sheetArea.innerHTML = emptyState({
          title: 'Koi record nahi mila',
          description: 'Selected class ya date ke liye koi active member nahi mila.',
        });
        return;
      }

      const statuses = ['present', 'absent', 'late', 'leave', 'holiday'];

      sheetArea.innerHTML = `
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>${roleTab === 'student' ? 'Class / Roll' : 'Role / Subject'}</th>
                <th>Status (Optimistic UI — Instant Save)</th>
              </tr>
            </thead>
            <tbody>
              ${currentEntries
                .map(
                  (entry) => `
                <tr data-row-user="${entry.userId}">
                  <td><strong>${esc(entry.fullName)}</strong></td>
                  <td class="muted text-xs mono">${
                    roleTab === 'student'
                      ? `Class ${entry.classGrade} · ${esc(entry.rollNo)}`
                      : esc(entry.subjectSpecialty || entry.role)
                  }</td>
                  <td>
                    <div class="att-toggle-group">
                      ${statuses
                        .map(
                          (st) => `
                        <button
                          type="button"
                          class="att-btn ${entry.status === st ? `active-${st}` : ''}"
                          data-mark-user="${entry.userId}"
                          data-status="${st}"
                          style="text-transform:capitalize"
                        >${st}</button>`
                        )
                        .join('')}
                    </div>
                  </td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      `;

      // OPTIMISTIC UI update with automatic rollback on server error!
      sheetArea.querySelectorAll('[data-mark-user]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const userId = Number(btn.dataset.markUser);
          const nextStatus = btn.dataset.status;
          const entry = currentEntries.find((e) => e.userId === userId);
          if (!entry || entry.status === nextStatus) return;

          const prevStatus = entry.status;
          const rowEl = sheetArea.querySelector(`[data-row-user="${userId}"]`);

          // 1. Update UI immediately (Optimistic!)
          entry.status = nextStatus;
          rowEl?.querySelectorAll('.att-btn').forEach((b) => {
            b.className = `att-btn ${b.dataset.status === nextStatus ? `active-${nextStatus}` : ''}`;
          });
          rowEl?.classList.add('row-syncing');

          // 2. Sync to backend
          try {
            await api('/api/attendance/mark', {
              method: 'POST',
              body: { date, records: [{ userId, status: nextStatus }] },
            });
            toast(`${entry.fullName} → ${nextStatus}`, 'ok', 1600);
          } catch (err) {
            // 3. Rollback cleanly if server rejected!
            entry.status = prevStatus;
            rowEl?.querySelectorAll('.att-btn').forEach((b) => {
              b.className = `att-btn ${b.dataset.status === prevStatus ? `active-${prevStatus}` : ''}`;
            });
            toast(`Failed to save: ${err.message} (reverted)`, 'err');
          } finally {
            rowEl?.classList.remove('row-syncing');
          }
        });
      });
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  container.querySelectorAll('[data-role-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      roleTab = btn.dataset.roleTab;
      container.querySelectorAll('[data-role-tab]').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      loadSheet();
    });
  });

  container.querySelector('#attDateInput')?.addEventListener('change', (e) => {
    date = e.target.value;
    loadSheet();
  });

  classSelect?.addEventListener('change', (e) => {
    classGrade = Number(e.target.value);
    loadSheet();
  });

  container.querySelector('#markAllPresentBtn')?.addEventListener('click', async () => {
    if (currentEntries.length === 0) return;
    const prevMap = new Map(currentEntries.map((e) => [e.userId, e.status]));

    // Optimistic bulk update
    currentEntries.forEach((e) => {
      e.status = 'present';
      const row = sheetArea.querySelector(`[data-row-user="${e.userId}"]`);
      row?.querySelectorAll('.att-btn').forEach((b) => {
        b.className = `att-btn ${b.dataset.status === 'present' ? 'active-present' : ''}`;
      });
    });

    try {
      await api('/api/attendance/mark', {
        method: 'POST',
        body: {
          date,
          records: currentEntries.map((e) => ({ userId: e.userId, status: 'present' })),
        },
      });
      toast(`Marked ${currentEntries.length} members Present!`, 'ok');
    } catch (err) {
      // Rollback
      currentEntries.forEach((e) => {
        e.status = prevMap.get(e.userId);
      });
      toast(err.message, 'err');
      loadSheet();
    }
  });

  await loadSheet();
}
