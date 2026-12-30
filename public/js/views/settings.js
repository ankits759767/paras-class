import { api } from '../api.js';
import { esc, CLASSES, applyBranding } from '../utils.js';
import { toast } from '../ui.js';

export async function render(container, ctx) {
  const s = await api('/api/settings/public');
  const fees = s.class_fees || {};

  container.innerHTML = `
    <div class="anim-enter">
      <div class="grid-2">
        <div class="card">
          <div class="card-header"><h3>Brand & Live Theme Customizer</h3></div>
          <form id="brandForm" class="modal-form">
            <div class="field">
              <label>Institute Name</label>
              <input name="institute_name" class="input" value="${esc(s.institute_name)}" required />
            </div>
            <div class="field">
              <label>Tagline</label>
              <input name="tagline" class="input" value="${esc(s.tagline)}" required />
            </div>
            <div class="form-row-2">
              <div class="field">
                <label>Academic Year</label>
                <input name="academic_year" class="input" value="${esc(s.academic_year)}" />
              </div>
              <div class="field">
                <label>Animations</label>
                <select name="animations_enabled" class="select">
                  <option value="true" ${s.animations_enabled ? 'selected' : ''}>Enabled (Smooth)</option>
                  <option value="false" ${!s.animations_enabled ? 'selected' : ''}>Disabled (Static)</option>
                </select>
              </div>
            </div>
            <div class="form-row-2">
              <div class="field">
                <label>Primary Brand Color</label>
                <div class="color-picker-row">
                  <input type="color" id="primaryPicker" name="primary_color" value="${esc(s.primary_color)}" />
                  <span class="mono text-xs" id="primaryHex">${esc(s.primary_color)}</span>
                </div>
              </div>
              <div class="field">
                <label>Accent Color</label>
                <div class="color-picker-row">
                  <input type="color" id="accentPicker" name="accent_color" value="${esc(s.accent_color)}" />
                  <span class="mono text-xs" id="accentHex">${esc(s.accent_color)}</span>
                </div>
              </div>
            </div>
            <div class="field">
              <label>Monthly Fee Reminder Day (1–28)</label>
              <input type="number" name="reminder_day" min="1" max="28" class="input" value="${esc(s.reminder_day || 1)}" />
            </div>
            <div class="field">
              <label>Parent Fee Reminder Message Template</label>
              <textarea name="reminder_template" class="textarea">${esc(s.reminder_template)}</textarea>
              <span class="muted text-xs">Placeholders: {parent_name}, {institute_name}, {student_name}, {class_grade}, {month_label}, {amount}</span>
            </div>
            <div style="display:flex;gap:10px;flex-wrap:wrap">
              <button type="submit" class="btn btn-primary">Save Customization</button>
              <button type="button" class="btn btn-outline" id="resetThemeBtn">Reset Emerald Default</button>
            </div>
          </form>
        </div>

        <div style="display:flex;flex-direction:column;gap:20px">
          <div class="card">
            <div class="card-header"><h3>UPI Payment (QR Code)</h3></div>
            <form id="upiForm" class="modal-form">
              <div class="field">
                <label for="upiId">Coaching ki UPI ID (khali = band)</label>
                <input id="upiId" name="upi_id" class="input mono" value="${esc(s.upi_id)}" placeholder="yourname@okaxis" />
              </div>
              <button type="submit" class="btn btn-primary btn-sm" style="align-self:flex-start">Save UPI ID</button>
            </form>
          </div>

          <div class="card">
            <div class="card-header"><h3>Logo Upload (Auto-WebP)</h3></div>
            <div style="display:flex;align-items:center;gap:16px;margin-bottom:14px">
              <img src="${esc(s.logo_url)}" id="logoPreview" alt="Current logo" width="72" height="72" style="border-radius:16px;object-fit:cover;border:1px solid var(--border)" />
              <div class="text-sm muted">Upload any PNG, JPG, or WebP logo. The backend automatically optimizes it to a crisp 192×192 WebP.</div>
            </div>
            <form id="logoForm" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
              <input type="file" name="logo" accept="image/png,image/jpeg,image/webp" class="input" style="flex:1;padding:7px" required />
              <button type="submit" class="btn btn-outline btn-sm">Upload WebP Logo</button>
            </form>
          </div>

          <div class="card">
            <div class="card-header"><h3>Default Monthly Fees (Classes 6–12)</h3></div>
            <form id="feesMapForm" class="modal-form">
              <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:10px">
                ${CLASSES.map(
                  (g) => `
                  <div class="field">
                    <label>Class ${g} (₹/month)</label>
                    <input type="number" name="cls_${g}" class="input mono" value="${esc(fees[g] || 1500)}" min="0" required />
                  </div>`
                ).join('')}
              </div>
              <button type="submit" class="btn btn-primary btn-sm" style="align-self:flex-start">Update Class Fees</button>
            </form>
          </div>
        </div>
      </div>
    </div>
  `;

  const pPick = container.querySelector('#primaryPicker');
  const aPick = container.querySelector('#accentPicker');
  pPick?.addEventListener('input', () => {
    container.querySelector('#primaryHex').textContent = pPick.value;
    applyBranding({ primary_color: pPick.value });
  });
  aPick?.addEventListener('input', () => {
    container.querySelector('#accentHex').textContent = aPick.value;
    applyBranding({ accent_color: aPick.value });
  });

  container.querySelector('#resetThemeBtn')?.addEventListener('click', () => {
    pPick.value = '#0F5132';
    aPick.value = '#D97706';
    container.querySelector('#primaryHex').textContent = '#0F5132';
    container.querySelector('#accentHex').textContent = '#D97706';
    applyBranding({ primary_color: '#0F5132', accent_color: '#D97706', surface_tint: '#FAF8F4' });
  });

  container.querySelector('#brandForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = {
      institute_name: fd.get('institute_name'),
      tagline: fd.get('tagline'),
      academic_year: fd.get('academic_year'),
      animations_enabled: fd.get('animations_enabled'),
      primary_color: fd.get('primary_color'),
      accent_color: fd.get('accent_color'),
      reminder_day: Number(fd.get('reminder_day')),
      reminder_template: fd.get('reminder_template'),
    };
    try {
      await api('/api/settings', { method: 'PUT', body: payload });
      ctx.updateSettings({
        ...payload,
        animations_enabled: payload.animations_enabled === 'true',
      });
      toast('Customization saved & applied live!', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  container.querySelector('#upiForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/settings', { method: 'PUT', body: { upi_id: new FormData(e.target).get('upi_id').trim() } });
      toast('UPI ID save ho gayi.', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  container.querySelector('#logoForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const fd = new FormData(e.target);
      const res = await api('/api/settings/logo', { method: 'POST', body: fd });
      container.querySelector('#logoPreview').src = res.logo_url;
      ctx.updateSettings({ logo_url: res.logo_url });
      toast('Custom logo converted to WebP & saved!', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  container.querySelector('#feesMapForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const class_fees = {};
    for (const g of CLASSES) class_fees[String(g)] = Number(fd.get(`cls_${g}`));
    try {
      await api('/api/settings', { method: 'PUT', body: { class_fees } });
      ctx.updateSettings({ class_fees });
      toast('Default class fees updated!', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  });
}
