import { api } from '../api.js';
import {
  esc,
  debounce,
  CLASSES,
  SUBJECTS,
  formatBytes,
  formatDate,
  icon,
} from '../utils.js';
import { openModal, toast, skeletonCards, emptyState } from '../ui.js';

export async function render(container, ctx) {
  const user = ctx.user;
  const canUpload = user.role === 'admin' || user.role === 'staff';
  const availableClasses =
    user.role === 'admin'
      ? CLASSES
      : user.role === 'staff'
      ? user.assignedClasses || []
      : [user.classGrade];

  let selectedClass = user.role === 'student' ? String(user.classGrade) : 'all';
  let selectedSubject = 'all';
  let searchQuery = '';
  let abortCtrl = null;

  container.innerHTML = `
    <div class="anim-enter">
      ${
        user.role !== 'student'
          ? `<div class="pill-bar" id="noteClassPills">
               <button class="pill active" data-ncls="all">All Classes</button>
               ${availableClasses.map((g) => `<button class="pill" data-ncls="${g}">Class ${g}</button>`).join('')}
             </div>`
          : `<div class="holiday-banner" style="background:var(--brand-soft);border-color:var(--brand-mid);color:var(--brand)">
               <strong>Class ${user.classGrade} Study Notes:</strong> You only see notes published for your class. Staff-only and Admin-only files stay strictly protected.
             </div>`
      }

      <div class="toolbar">
        <div class="input-search-wrap">
          ${icon('search')}
          <input type="search" id="noteSearch" class="input" placeholder="Search notes by title, chapter, subject..." />
          <span class="search-spinner" id="noteSpinner"></span>
        </div>
        <select id="noteSubjectFilter" class="select" style="width:auto;min-width:150px">
          <option value="all">All Subjects</option>
          ${SUBJECTS.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('')}
        </select>
        ${canUpload ? `<button class="btn btn-primary" id="uploadNoteBtn">${icon('plus')} Upload Note</button>` : ''}
      </div>

      <div id="notesGridArea">${skeletonCards(6)}</div>
    </div>
  `;

  const gridArea = container.querySelector('#notesGridArea');
  const spinner = container.querySelector('#noteSpinner');

  async function loadNotes() {
    if (abortCtrl) abortCtrl.abort();
    abortCtrl = new AbortController();
    spinner?.classList.add('active');

    const params = new URLSearchParams();
    if (selectedClass !== 'all') params.set('classGrade', selectedClass);
    if (selectedSubject !== 'all') params.set('subject', selectedSubject);
    if (searchQuery) params.set('q', searchQuery);

    try {
      const data = await api(`/api/notes?${params.toString()}`, { signal: abortCtrl.signal });
      const notes = data.notes || [];

      if (notes.length === 0) {
        gridArea.innerHTML = emptyState({
          title: 'Abhi koi notes available nahi hain',
          description: canUpload
            ? 'Is class ya subject ke liye naye PDF, DOC ya Image notes upload karein (images automatically WebP mein optimize ho jaati hain!).'
            : 'Teacher jaise hi notes upload karenge, yahan turant dikhenge.',
          ctaLabel: canUpload ? 'Upload First Note' : '',
          ctaAttr: 'id="emptyUploadNoteBtn"',
        });
        gridArea.querySelector('#emptyUploadNoteBtn')?.addEventListener('click', openUploadModal);
        return;
      }

      gridArea.innerHTML = `
        <div class="notes-grid anim-stagger">
          ${notes
            .map((n) => {
              const visBadge =
                n.visibility === 'admin_only'
                  ? '<span class="badge badge-danger">Admin Only</span>'
                  : n.visibility === 'staff_only'
                  ? '<span class="badge badge-warn">Staff Only</span>'
                  : '<span class="badge badge-ok">Students + Staff</span>';
              const isImg = n.mimeType?.startsWith('image/');
              return `
              <article class="note-card">
                <div>
                  ${
                    isImg
                      ? `<div class="note-cover" style="margin-bottom:12px">
                           <img src="/api/notes/${n.id}/download?inline=1" alt="${esc(n.title)}" loading="lazy" width="400" height="225" />
                         </div>`
                      : ''
                  }
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:9px">
                    <span class="badge badge-brand">Class ${n.classGrade} · ${esc(n.subject)}</span>
                    ${user.role !== 'student' ? visBadge : ''}
                  </div>
                  <h4 style="font-size:1rem;margin-bottom:5px">${esc(n.title)}</h4>
                  <p class="muted text-sm" style="margin:0">${esc(n.description || n.originalName)}</p>
                </div>

                <div>
                  <div class="muted text-xs" style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:4px">
                    <span>By ${esc(n.uploadedByName)} · ${esc(formatDate(n.createdAt))}</span>
                    <span class="mono">${n.isWebp ? 'WebP · ' : ''}${formatBytes(n.fileSize)}</span>
                  </div>
                  <div style="display:flex;gap:8px;justify-content:space-between;align-items:center">
                    <a class="btn btn-primary btn-sm" href="/api/notes/${n.id}/download" style="flex:1">
                      ${icon('download')} Download (${n.downloads})
                    </a>
                    ${
                      canUpload && (user.role === 'admin' || n.uploadedByName === user.fullName)
                        ? `<button class="btn btn-danger btn-sm btn-icon" data-del-note="${n.id}" title="Delete note">${icon('trash')}</button>`
                        : ''
                    }
                  </div>
                </div>
              </article>`;
            })
            .join('')}
        </div>
      `;

      gridArea.querySelectorAll('[data-del-note]').forEach((b) => {
        b.addEventListener('click', async () => {
          if (!confirm('Delete this note permanently?')) return;
          try {
            await api(`/api/notes/${b.dataset.delNote}`, { method: 'DELETE' });
            toast('Note deleted.', 'ok');
            loadNotes();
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

  function openUploadModal() {
    openModal({
      title: 'Upload Study Note (Auto-WebP for Images)',
      bodyHtml: `
        <form id="uploadNoteForm" class="modal-form">
          <div class="field">
            <label>Title *</label>
            <input name="title" class="input" required placeholder="e.g. Quadratic Equations Formula Sheet" />
          </div>
          <div class="form-row-2">
            <div class="field">
              <label>Class (6–12) *</label>
              <select name="classGrade" class="select" required>
                ${availableClasses.map((g) => `<option value="${g}">Class ${g}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label>Subject *</label>
              <select name="subject" class="select" required>
                ${SUBJECTS.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="field">
            <label>Who can view this note? (Role Separation)</label>
            <select name="visibility" class="select">
              <option value="all">Students + Staff + Admin (Batch Note)</option>
              <option value="staff_only">Staff + Admin Only (Answer Key / Internal)</option>
              ${user.role === 'admin' ? '<option value="admin_only">Admin Only (Private Audit / Blueprint)</option>' : ''}
            </select>
          </div>
          <div class="field">
            <label>Description</label>
            <textarea name="description" class="textarea" placeholder="Chapter summary or exam instructions"></textarea>
          </div>
          <div class="field">
            <label>Attachment (PDF, PNG, JPG, WebP, DOC, TXT — max 10MB) *</label>
            <input name="file" type="file" class="input" accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.txt" required style="padding:7px" />
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-outline btn-sm" data-close-modal>Cancel</button>
            <button type="submit" id="noteSubmitBtn" class="btn btn-primary btn-sm">Upload & Publish</button>
          </div>
        </form>
      `,
      onMount(backdrop, close) {
        backdrop.querySelector('#uploadNoteForm')?.addEventListener('submit', async (e) => {
          e.preventDefault();
          const btn = backdrop.querySelector('#noteSubmitBtn');
          btn.disabled = true;
          btn.textContent = 'Uploading...';
          try {
            const fd = new FormData(e.target);
            const res = await api('/api/notes', { method: 'POST', body: fd });
            toast(
              res.optimizing
                ? 'Note uploaded! Image background mein optimize ho rahi hai.'
                : 'Note uploaded successfully!',
              'ok'
            );
            close();
            loadNotes();
          } catch (err) {
            toast(err.message, 'err');
            btn.disabled = false;
            btn.textContent = 'Upload & Publish';
          }
        });
      },
    });
  }

  container.querySelectorAll('[data-ncls]').forEach((b) => {
    b.addEventListener('click', () => {
      selectedClass = b.dataset.ncls;
      container.querySelectorAll('[data-ncls]').forEach((p) => p.classList.remove('active'));
      b.classList.add('active');
      loadNotes();
    });
  });

  const debouncedSearch = debounce((val) => {
    searchQuery = val.trim();
    loadNotes();
  }, 260);
  container.querySelector('#noteSearch')?.addEventListener('input', (e) => debouncedSearch(e.target.value));
  container.querySelector('#noteSubjectFilter')?.addEventListener('change', (e) => {
    selectedSubject = e.target.value;
    loadNotes();
  });
  container.querySelector('#uploadNoteBtn')?.addEventListener('click', openUploadModal);

  await loadNotes();
}
