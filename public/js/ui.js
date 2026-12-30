import { esc, icon } from './utils.js';

export function toast(message, type = 'info', duration = 3200) {
  const root = document.getElementById('toastRoot');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(-6px)';
    el.style.transition = 'all 0.22s ease';
    setTimeout(() => el.remove(), 240);
  }, duration);
}

export function openModal({ title, bodyHtml, onMount }) {
  const root = document.getElementById('modalRoot');
  if (!root) return () => {};

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-box" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="modal-header">
        <h3>${esc(title)}</h3>
        <button class="btn btn-ghost btn-icon" data-close-modal aria-label="Close">${icon('x')}</button>
      </div>
      <div class="modal-body">${bodyHtml}</div>
    </div>
  `;

  const close = () => backdrop.remove();
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop || e.target.closest('[data-close-modal]')) close();
  });
  const onKey = (e) => {
    if (e.key === 'Escape') {
      close();
      window.removeEventListener('keydown', onKey);
    }
  };
  window.addEventListener('keydown', onKey);

  root.appendChild(backdrop);
  if (typeof onMount === 'function') onMount(backdrop, close);
  return close;
}

// Zero-CLS Skeleton Loader templates matching exact component heights
export function skeletonDashboard() {
  return `
    <div class="kpi-grid">
      <div class="skeleton skel-kpi"></div>
      <div class="skeleton skel-kpi"></div>
      <div class="skeleton skel-kpi"></div>
      <div class="skeleton skel-kpi"></div>
    </div>
    <div class="grid-2">
      <div class="skeleton skel-card"></div>
      <div class="skeleton skel-card"></div>
    </div>
  `;
}

export function skeletonTable(rows = 5) {
  return `
    <div class="card">
      ${Array.from({ length: rows }).map(() => `<div class="skeleton skel-row"></div>`).join('')}
    </div>
  `;
}

export function skeletonCards(count = 6) {
  return `
    <div class="notes-grid">
      ${Array.from({ length: count }).map(() => `<div class="skeleton skel-card"></div>`).join('')}
    </div>
  `;
}

export function emptyState({ title, description, ctaLabel = '', ctaAttr = '' }) {
  return `
    <div class="empty-state">
      <div class="empty-state-icon">${icon('inbox')}</div>
      <h4>${esc(title)}</h4>
      <p>${esc(description)}</p>
      ${ctaLabel ? `<button class="btn btn-primary btn-sm" ${ctaAttr}>${esc(ctaLabel)}</button>` : ''}
    </div>
  `;
}

// PWA Install Prompt Manager
let deferredPrompt = null;
export function initPwaInstall() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    window.dispatchEvent(new CustomEvent('paras:pwa-ready'));
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    toast('Paras Coaching App install ho gayi! 🎉', 'ok');
    window.dispatchEvent(new CustomEvent('paras:pwa-installed'));
  });
}

export function canPromptInstall() {
  return Boolean(deferredPrompt);
}

export async function triggerPwaInstall() {
  if (deferredPrompt) {
    deferredPrompt.prompt();
    const res = await deferredPrompt.userChoice;
    deferredPrompt = null;
    return res.outcome;
  }
  openModal({
    title: 'Mobile par App Install Karein',
    bodyHtml: `
      <div style="display:flex;flex-direction:column;gap:12px;font-size:0.92rem;color:var(--ink-secondary)">
        <p style="margin:0"><strong>Android (Chrome):</strong> Browser menu (⋮) kholein aur <strong>"Install app"</strong> ya <strong>"Add to Home screen"</strong> select karein.</p>
        <p style="margin:0"><strong>iPhone / iPad (Safari):</strong> Share icon tap karein aur <strong>"Add to Home Screen"</strong> chunein.</p>
        <p style="margin:0;color:var(--brand);font-weight:600">Install hone ke baad ye offline shell aur fast mobile navigation ke saath bilkul app jaisa chalega!</p>
      </div>
      <div class="modal-footer"><button class="btn btn-primary btn-sm" data-close-modal>Samajh Gaya</button></div>
    `,
  });
  return 'manual';
}
