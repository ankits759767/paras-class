import { api } from '../api.js';
import { esc, formatINR, formatMonth, formatDate } from '../utils.js';

export async function render(container, ctx) {
  const data = await api('/api/dashboard/summary');
  const holidayBanner = data.todayHoliday
    ? `<div class="holiday-banner">
         <div><strong>Today is a Holiday:</strong> ${esc(data.todayHoliday.title)} — Regular attendance is paused for all batches.</div>
       </div>`
    : '';

  if (data.role === 'admin') {
    const k = data.kpis;
    container.innerHTML = `
      <div class="anim-enter">
        ${holidayBanner}
        <div class="kpi-grid anim-stagger">
          <div class="kpi-card">
            <div class="kpi-label"><span>Total Students</span><span class="badge badge-brand">6th–12th</span></div>
            <div class="kpi-value">${k.totalStudents}</div>
            <div class="kpi-sub">${k.totalStaff} active faculty members</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>Staff Present Today</span></div>
            <div class="kpi-value">${k.staffPresentToday}/${k.totalStaff}</div>
            <div class="kpi-sub">Updated in real time</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>Pending Fees</span><span class="badge ${k.unpaidStudents > 0 ? 'badge-danger' : 'badge-ok'}">${k.unpaidStudents} due</span></div>
            <div class="kpi-value">${formatINR(k.pendingAmount)}</div>
            <div class="kpi-sub">${k.remindersSentThisMonth} parent alert(s) logged this month</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>Collected (${esc(formatMonth(data.currMonth))})</span></div>
            <div class="kpi-value">${formatINR(k.collectedThisMonth)}</div>
            <div class="kpi-sub">${k.receiptsThisMonth} receipt(s) · ${k.notesCount} notes live</div>
          </div>
        </div>

        <div class="card" style="margin-bottom:20px">
          <div class="card-header">
            <h3>Separate Class Batches (6 to 12)</h3>
            <button class="btn btn-outline btn-sm" id="goStudentsAll">Manage All Students</button>
          </div>
          <div class="class-grid anim-stagger">
            ${data.classes
              .map(
                (c) => `
              <button class="class-tile" data-open-class="${c.grade}">
                <div class="class-tile-num">Class ${c.grade}</div>
                <div class="class-tile-meta"><strong>${c.studentCount}</strong> students</div>
                <div class="class-tile-meta" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">
                  <span class="badge badge-ok">${c.presentToday} P</span>
                  ${c.unpaidCount > 0 ? `<span class="badge badge-danger">${c.unpaidCount} fee due</span>` : '<span class="badge badge-neutral">All paid</span>'}
                </div>
              </button>`
              )
              .join('')}
          </div>
        </div>

        <div class="grid-2">
          <div class="card">
            <div class="card-header">
              <h3>Upcoming Holidays</h3>
              <button class="btn btn-ghost btn-sm" id="goHolidays">Manage</button>
            </div>
            ${
              data.upcomingHolidays.length === 0
                ? '<p class="muted text-sm">No upcoming holidays scheduled.</p>'
                : data.upcomingHolidays
                    .map(
                      (h) => `
                <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid var(--border)">
                  <div>
                    <div style="font-weight:600;font-size:0.9rem">${esc(h.title)}</div>
                    <div class="muted text-xs">${esc(h.description || h.type)}</div>
                  </div>
                  <span class="badge badge-warn mono">${esc(formatDate(h.date))}</span>
                </div>`
                    )
                    .join('')
            }
          </div>

          <div class="card" style="display:flex;flex-direction:column;justify-content:space-between;gap:14px">
            <div style="display:flex;gap:14px;align-items:center">
              <picture style="width:96px;height:72px;border-radius:12px;overflow:hidden;flex-shrink:0;display:block">
                <source srcset="/assets/study-notes.webp" type="image/webp" />
                <img src="/assets/study-notes.jpg" alt="Study notes" width="96" height="72" loading="lazy" style="width:100%;height:100%;object-fit:cover" />
              </picture>
              <div>
                <h3 style="font-size:1.02rem;margin-bottom:4px">Quick Actions</h3>
                <p class="muted text-sm" style="margin:0">Mark daily attendance, upload notes, or trigger monthly parent reminders.</p>
              </div>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:9px">
              <button class="btn btn-primary btn-sm" data-jump="attendance">Daily Attendance</button>
              <button class="btn btn-outline btn-sm" data-jump="notes">Upload Notes</button>
              <button class="btn btn-accent btn-sm" data-jump="fees">Fee Reminders</button>
              <button class="btn btn-outline btn-sm" data-jump="system">System Health</button>
            </div>
          </div>
        </div>
      </div>
    `;

    container.querySelector('#goStudentsAll')?.addEventListener('click', () => ctx.navigate('students'));
    container.querySelector('#goHolidays')?.addEventListener('click', () => ctx.navigate('holidays'));
    container.querySelectorAll('[data-open-class]').forEach((el) => {
      el.addEventListener('click', () => ctx.navigate('students', { classGrade: Number(el.dataset.openClass) }));
    });
    container.querySelectorAll('[data-jump]').forEach((el) => {
      el.addEventListener('click', () => ctx.navigate(el.dataset.jump));
    });
    return;
  }

  if (data.role === 'staff') {
    const k = data.kpis;
    container.innerHTML = `
      <div class="anim-enter">
        ${holidayBanner}
        <div class="kpi-grid anim-stagger">
          <div class="kpi-card">
            <div class="kpi-label"><span>Assigned Classes</span></div>
            <div class="kpi-value">${k.assignedClassesCount}</div>
            <div class="kpi-sub">Classes ${esc(data.assignedClasses.join(', '))}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>My Students</span></div>
            <div class="kpi-value">${k.myStudents}</div>
            <div class="kpi-sub">Across assigned batches</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>Today Check-in</span></div>
            <div class="kpi-value" style="font-size:1.35rem;text-transform:capitalize">${esc(data.myTodayStatus)}</div>
            <div class="kpi-sub">${k.myPresentDays}/${k.myRecordedDays} days present this month</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-label"><span>Notes Visible</span></div>
            <div class="kpi-value">${k.notesAvailable}</div>
            <div class="kpi-sub">Includes staff-only answer keys</div>
          </div>
        </div>

        <div class="card" style="margin-bottom:20px">
          <div class="card-header">
            <h3>Your Assigned Batches</h3>
            <button class="btn btn-primary btn-sm" id="staffMarkAtt">Mark Daily Attendance</button>
          </div>
          <div class="class-grid">
            ${data.classes
              .map(
                (c) => `
              <button class="class-tile" data-att-class="${c.grade}">
                <div class="class-tile-num">Class ${c.grade}</div>
                <div class="class-tile-meta">${c.studentCount} students · ${c.presentToday} present today</div>
              </button>`
              )
              .join('')}
          </div>
        </div>

        <div class="card">
          <div class="card-header"><h3>Upcoming Holidays</h3></div>
          ${data.upcomingHolidays
            .map(
              (h) => `
            <div style="display:flex;justify-content:space-between;padding:10px 0;border-bottom:1px solid var(--border)">
              <strong>${esc(h.title)}</strong>
              <span class="badge badge-warn mono">${esc(formatDate(h.date))}</span>
            </div>`
            )
            .join('')}
        </div>
      </div>
    `;
    container.querySelector('#staffMarkAtt')?.addEventListener('click', () => ctx.navigate('attendance'));
    container.querySelectorAll('[data-att-class]').forEach((el) => {
      el.addEventListener('click', () => ctx.navigate('attendance', { classGrade: Number(el.dataset.attClass) }));
    });
    return;
  }

  // STUDENT view (strictly personal!)
  const k = data.kpis;
  const f = data.feeStatus;
  container.innerHTML = `
    <div class="anim-enter">
      ${holidayBanner}
      ${
        f.isDue
          ? `<div class="fee-due-banner">
               <div><strong>Fees Pending (${esc(formatMonth(data.currMonth))}):</strong> Monthly fee ${formatINR(f.monthlyFee)} is due. Last paid until: <strong>${esc(formatMonth(f.paidUntil))}</strong>.</div>
               <button class="btn btn-danger btn-sm" id="goMyFees">View Fee Status</button>
             </div>`
          : ''
      }
      <div class="kpi-grid anim-stagger">
        <div class="kpi-card">
          <div class="kpi-label"><span>My Class</span></div>
          <div class="kpi-value">Class ${data.classGrade}</div>
          <div class="kpi-sub">Roll No: ${esc(ctx.user.rollNo || 'N/A')}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Attendance</span></div>
          <div class="kpi-value">${k.attendancePct}%</div>
          <div class="kpi-sub">${k.presentDays} present · ${k.absentDays} absent</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Fees Paid Until</span><span class="badge ${f.isDue ? 'badge-danger' : 'badge-ok'}">${f.isDue ? 'Due' : 'Paid'}</span></div>
          <div class="kpi-value" style="font-size:1.28rem">${esc(formatMonth(f.paidUntil))}</div>
          <div class="kpi-sub">${formatINR(f.monthlyFee)} / month</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Class ${data.classGrade} Notes</span></div>
          <div class="kpi-value">${k.notesCount}</div>
          <div class="kpi-sub">Only your batch materials</div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-header">
            <h3>Latest Class ${data.classGrade} Notes</h3>
            <button class="btn btn-outline btn-sm" id="studentAllNotes">Open Library</button>
          </div>
          ${
            data.recentNotes.length === 0
              ? '<p class="muted text-sm">No notes uploaded yet for your class.</p>'
              : data.recentNotes
                  .map(
                    (n) => `
              <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid var(--border);gap:10px">
                <div>
                  <div style="font-weight:600;font-size:0.9rem">${esc(n.title)}</div>
                  <div class="muted text-xs">${esc(n.subject)} · by ${esc(n.teacher_name || 'Faculty')}</div>
                </div>
                <a class="btn btn-ghost btn-sm" href="/api/notes/${n.id}/download">Download</a>
              </div>`
                  )
                  .join('')
          }
        </div>
        <div class="card">
          <div class="card-header"><h3>Recent Attendance</h3></div>
          ${
            data.recentAttendance.length === 0
              ? '<p class="muted text-sm">No attendance records yet.</p>'
              : data.recentAttendance
                  .map(
                    (a) => `
              <div style="display:flex;justify-content:space-between;align-items:center;padding:9px 0;border-bottom:1px solid var(--border)">
                <span class="mono text-sm">${esc(formatDate(a.date))}</span>
                <span class="badge ${a.status === 'present' ? 'badge-ok' : a.status === 'absent' ? 'badge-danger' : 'badge-warn'}" style="text-transform:capitalize">${esc(a.status)}</span>
              </div>`
                  )
                  .join('')
          }
        </div>
      </div>
    </div>
  `;
  container.querySelector('#goMyFees')?.addEventListener('click', () => ctx.navigate('fees'));
  container.querySelector('#studentAllNotes')?.addEventListener('click', () => ctx.navigate('notes'));
}
