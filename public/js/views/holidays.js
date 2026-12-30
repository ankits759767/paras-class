import { api } from '../api.js';
import { esc, formatDate, icon } from '../utils.js';
import { openModal, toast, emptyState } from '../ui.js';

export async function render(container, ctx) {
  const isAdmin = ctx.user.role === 'admin';
  const data = await api('/api/holidays');
  const holidays = data.holidays || [];

  container.innerHTML = `
    <div class="anim-enter">
      <div class="card-header">
        <div>
          <h3>Holiday & Academic Break Calendar</h3>
          <p class="muted text-sm" style="margin:2px 0 0">Marked holidays automatically show on Daily Attendance for Admin, Staff, and Students.</p>
        </div>
        ${isAdmin ? `<button class="btn btn-primary" id="addHolidayBtn">${icon('plus')} Declare Holiday</button>` : ''}
      </div>

      ${
        holidays.length === 0
          ? emptyState({
              title: 'No holidays scheduled',
              description: 'Upcoming festivals, national holidays, or exam breaks will appear here.',
              ctaLabel: isAdmin ? 'Declare Holiday' : '',
              ctaAttr: 'id="emptyHolidayBtn"',
            })
          : `
        <div class="grid-3 anim-stagger">
          ${holidays
            .map(
              (h) => `
            <div class="card" style="display:flex;flex-direction:column;justify-content:space-between;gap:12px">
              <div>
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px">
                  <span class="badge badge-warn mono">${esc(formatDate(h.date))}</span>
                  <span class="badge badge-neutral" style="text-transform:capitalize">${esc(h.type.replace('_', ' '))}</span>
                </div>
                <h4 style="font-size:1.03rem;margin-bottom:4px">${esc(h.title)}</h4>
                <p class="muted text-sm" style="margin:0">${esc(h.description || 'Institute closed for scheduled break.')}</p>
              </div>
              ${
                isAdmin
                  ? `<div style="display:flex;justify-content:flex-end">
                       <button class="btn btn-danger btn-sm" data-del-hol="${h.id}">${icon('trash')} Remove</button>
                     </div>`
                  : ''
              }
            </div>`
            )
            .join('')}
        </div>
      `
      }
    </div>
  `;

  function openAddHoliday() {
    openModal({
      title: 'Declare Institute Holiday',
      bodyHtml: `
        <form id="holidayForm" class="modal-form">
          <div class="form-row-2">
            <div class="field">
              <label>Holiday Date *</label>
              <input name="date" type="date" class="input" required />
            </div>
            <div class="field">
              <label>Type</label>
              <select name="type" class="select">
                <option value="holiday">General Holiday</option>
                <option value="festival">Festival</option>
                <option value="exam_break">Exam Break</option>
                <option value="maintenance">Maintenance</option>
              </select>
            </div>
          </div>
          <div class="field">
            <label>Holiday Title *</label>
            <input name="title" class="input" required placeholder="e.g. Holi Festival Break" />
          </div>
          <div class="field">
            <label>Description</label>
            <textarea name="description" class="textarea" placeholder="Optional note for staff and students"></textarea>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-outline btn-sm" data-close-modal>Cancel</button>
            <button type="submit" class="btn btn-primary btn-sm">Save Holiday</button>
          </div>
        </form>
      `,
      onMount(backdrop, close) {
        backdrop.querySelector('#holidayForm')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          try {
            await api('/api/holidays', {
              method: 'POST',
              body: Object.fromEntries(fd.entries()),
            });
            toast('Holiday declared!', 'ok');
            close();
            render(container, ctx);
          } catch (err) {
            toast(err.message, 'err');
          }
        });
      },
    });
  }

  container.querySelector('#addHolidayBtn')?.addEventListener('click', openAddHoliday);
  container.querySelector('#emptyHolidayBtn')?.addEventListener('click', openAddHoliday);
  container.querySelectorAll('[data-del-hol]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await api(`/api/holidays/${b.dataset.delHol}`, { method: 'DELETE' });
        toast('Holiday removed.', 'ok');
        render(container, ctx);
      } catch (err) {
        toast(err.message, 'err');
      }
    });
  });
}
