import { api, setCsrfToken } from './api.js';
import { esc, icon, getInitials, applyBranding } from './utils.js';
import {
  toast,
  initPwaInstall,
  triggerPwaInstall,
  skeletonDashboard,
  skeletonTable,
  skeletonCards,
} from './ui.js';

const state = {
  user: null,
  settings: null,
  route: 'dashboard',
  routeParams: {},
};

// Role-specific navigation maps — strict separation for Admin, Staff, Student!
function getNavItems(role) {
  if (role === 'admin') {
    return [
      { id: 'dashboard', label: 'Overview', icon: 'home' },
      { id: 'students', label: 'Students (6–12)', icon: 'users' },
      { id: 'staff', label: 'Staff & Faculty', icon: 'staff' },
      { id: 'attendance', label: 'Daily Attendance', icon: 'check' },
      { id: 'holidays', label: 'Holidays', icon: 'calendar' },
      { id: 'notes', label: 'Notes Upload', icon: 'book' },
      { id: 'fees', label: 'Fees & Reminders', icon: 'wallet' },
      { id: 'settings', label: 'Customize Theme', icon: 'palette' },
      { id: 'system', label: 'Security & Scale', icon: 'shield' },
    ];
  }
  if (role === 'staff') {
    return [
      { id: 'dashboard', label: 'My Workspace', icon: 'home' },
      { id: 'attendance', label: 'Attendance', icon: 'check' },
      { id: 'students', label: 'My Students', icon: 'users' },
      { id: 'notes', label: 'Notes Upload', icon: 'book' },
      { id: 'holidays', label: 'Holidays', icon: 'calendar' },
    ];
  }
  return [
    { id: 'dashboard', label: 'My Dashboard', icon: 'home' },
    { id: 'attendance', label: 'My Attendance', icon: 'check' },
    { id: 'notes', label: 'Class Notes', icon: 'book' },
    { id: 'fees', label: 'My Fees', icon: 'wallet' },
    { id: 'holidays', label: 'Holidays', icon: 'calendar' },
  ];
}

// Dynamic ES Module Lazy Loading (true code-splitting per view!)
const VIEW_LOADERS = {
  dashboard: () => import('./views/dashboard.js'),
  students: () => import('./views/students.js'),
  staff: () => import('./views/staff.js'),
  attendance: () => import('./views/attendance.js'),
  holidays: () => import('./views/holidays.js'),
  notes: () => import('./views/notes.js'),
  fees: () => import('./views/fees.js'),
  settings: () => import('./views/settings.js'),
  system: () => import('./views/system.js'),
};

function renderSkeletonForRoute(route) {
  if (route === 'dashboard') return skeletonDashboard();
  if (route === 'notes') return skeletonCards(6);
  return skeletonTable(6);
}

function renderLoginScreen() {
  const s = state.settings || {};
  const name = s.institute_name || 'Paras Coaching';
  const tagline = s.tagline || 'Focused Excellence for Classes 6 to 12';
  const logo = s.logo_url || '/assets/paras-logo.webp';
  const renderedAt = Date.now();

  const app = document.getElementById('app');
  app.innerHTML = `
    <main class="auth-screen">
      <section class="auth-hero">
        <div class="auth-hero-brand anim-enter">
          <img src="${esc(logo)}" alt="${esc(name)}" class="brand-logo-img" width="48" height="48" />
          <div>
            <div class="display-font" style="font-size:1.35rem;font-weight:600">${esc(name)}</div>
            <div style="font-size:0.78rem;opacity:0.8">Academic Year ${esc(s.academic_year || '2026–27')}</div>
          </div>
        </div>

        <div class="auth-hero-content anim-enter">
          <h1>${esc(tagline)}</h1>
          <p>Separate role portals for Admin, Staff, and Students (Class 6 to 12) — daily attendance, holiday calendar, study notes, fee tracking, and automatic start-of-month parent reminders.</p>
          <div class="hero-media-frame">
            <picture>
              <source media="(max-width: 640px)" srcset="/assets/hero-classroom-sm.webp" type="image/webp" />
              <source srcset="/assets/hero-classroom.webp" type="image/webp" />
              <img src="/assets/hero-classroom.jpg" alt="Students studying in ${esc(name)} classroom" width="1280" height="720" fetchpriority="high" />
            </picture>
          </div>
        </div>

        <div class="hero-highlights">
          <span>${icon('shield')} Zero-Loophole Security</span>
          <span>${icon('calendar')} Holiday-Aware Attendance</span>
          <span>${icon('wallet')} Monthly Fee Alerts</span>
        </div>
      </section>

      <section class="auth-panel">
        <div class="auth-card">
          <h2>Sign in to Portal</h2>
          <p class="muted text-sm" style="margin:0 0 8px">Apna email aur password daalein.</p>

          <div id="authError" class="auth-error" role="alert"></div>

          <form id="loginForm" class="modal-form" autocomplete="on" novalidate>
            <!-- Bot Honeypot Trap (hidden from real humans) -->
            <div class="hp-trap" aria-hidden="true">
              <label for="website_url">Leave blank</label>
              <input id="website_url" name="website_url" type="text" tabindex="-1" autocomplete="off" />
            </div>
            <input type="hidden" name="_formRenderedAt" value="${renderedAt}" />

            <div class="field">
              <label for="loginEmail">Email Address</label>
              <input id="loginEmail" name="email" type="email" class="input" required autocomplete="username" placeholder="you@parascoaching.in" />
            </div>
            <div class="field">
              <label for="loginPassword">Password</label>
              <input id="loginPassword" name="password" type="password" class="input" required autocomplete="current-password" placeholder="••••••••" />
            </div>
            <button type="submit" id="loginSubmit" class="btn btn-primary" style="width:100%;min-height:46px;margin-top:4px">
              Sign In Securely
            </button>
          </form>

          <div class="install-banner-inline">
            <span>Install ${esc(name)} on Mobile</span>
            <button type="button" id="installPwaLoginBtn" class="btn btn-primary btn-sm">
              ${icon('install')} Install App
            </button>
          </div>
        </div>
      </section>
    </main>
  `;

  document.getElementById('installPwaLoginBtn')?.addEventListener('click', () => triggerPwaInstall());

  document.getElementById('loginForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('authError');
    const btn = document.getElementById('loginSubmit');
    errEl.classList.remove('visible');
    btn.disabled = true;
    btn.textContent = 'Verifying...';

    const fd = new FormData(e.target);
    try {
      const data = await api('/api/auth/login', {
        method: 'POST',
        body: {
          email: fd.get('email'),
          password: fd.get('password'),
          website_url: fd.get('website_url'),
          _formRenderedAt: Number(fd.get('_formRenderedAt')),
        },
      });
      setCsrfToken(data.csrfToken);
      state.user = data.user;
      state.route = 'dashboard';
      state.routeParams = {};
      toast(`Welcome back, ${state.user.fullName}!`, 'ok');
      renderAppShell();
      navigate('dashboard');
    } catch (err) {
      errEl.textContent = err.message || 'Sign in failed.';
      errEl.classList.add('visible');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Sign In Securely';
    }
  });
}

function renderAppShell() {
  const user = state.user;
  const s = state.settings || {};
  const navItems = getNavItems(user.role);
  const mobileItems = navItems.slice(0, 5);
  const logo = s.logo_url || '/assets/paras-logo.webp';
  const roleLabel =
    user.role === 'student'
      ? `Class ${user.classGrade} Student`
      : user.role === 'staff'
      ? `Staff · ${user.subjectSpecialty || 'Faculty'}`
      : 'Administrator';

  const app = document.getElementById('app');
  app.innerHTML = `
    <div class="app-shell">
      <div class="sidebar-overlay" id="sidebarOverlay"></div>
      <aside class="sidebar" id="sidebar" aria-label="Primary Navigation">
        <div class="sidebar-brand">
          <img src="${esc(logo)}" alt="${esc(s.institute_name || 'Paras Coaching')}" width="40" height="40" />
          <div style="min-width:0">
            <div class="sidebar-brand-title" id="sidebarBrandName">${esc(s.institute_name || 'Paras Coaching')}</div>
            <div class="sidebar-brand-sub">${esc(s.academic_year || '2026–27')}</div>
          </div>
        </div>

        <nav class="nav-list" id="navList">
          ${navItems
            .map(
              (item) => `
            <button class="nav-item ${state.route === item.id ? 'active' : ''}" data-nav="${item.id}" id="nav-${item.id}">
              ${icon(item.icon)}
              <span>${esc(item.label)}</span>
            </button>`
            )
            .join('')}
        </nav>

        <div class="sidebar-footer">
          <button class="btn btn-outline btn-sm" id="installPwaBtn" style="width:100%">
            ${icon('install')} Install Mobile App
          </button>
          <div class="user-chip">
            <div class="user-avatar">${esc(getInitials(user.fullName))}</div>
            <div class="user-meta">
              <strong>${esc(user.fullName)}</strong>
              <span>${esc(roleLabel)}</span>
            </div>
            <button class="btn btn-ghost btn-icon" id="logoutBtn" title="Sign out" aria-label="Sign out">
              ${icon('logout')}
            </button>
          </div>
        </div>
      </aside>

      <div class="main-col">
        <header class="topbar">
          <div class="topbar-title-wrap">
            <button class="btn btn-ghost btn-icon menu-btn" id="menuToggleBtn" aria-label="Toggle Menu">${icon('menu')}</button>
            <h1 id="pageTitle">Overview</h1>
          </div>
          <div class="topbar-actions">
            <span class="badge badge-brand">${esc(roleLabel)}</span>
          </div>
        </header>

        <main class="page-content" id="pageContent"></main>
      </div>

      <nav class="mobile-bottom-nav" aria-label="Mobile Navigation">
        ${mobileItems
          .map(
            (item) => `
          <button class="mobile-nav-btn ${state.route === item.id ? 'active' : ''}" data-nav="${item.id}">
            ${icon(item.icon)}
            <span>${esc(item.label.split(' ')[0])}</span>
          </button>`
          )
          .join('')}
      </nav>
    </div>
  `;

  const closeDrawer = () => {
    document.getElementById('sidebar')?.classList.remove('open');
    document.getElementById('sidebarOverlay')?.classList.remove('open');
  };

  document.getElementById('menuToggleBtn')?.addEventListener('click', () => {
    document.getElementById('sidebar')?.classList.toggle('open');
    document.getElementById('sidebarOverlay')?.classList.toggle('open');
  });
  document.getElementById('sidebarOverlay')?.addEventListener('click', closeDrawer);

  app.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      closeDrawer();
      navigate(btn.dataset.nav);
    });
  });

  document.getElementById('installPwaBtn')?.addEventListener('click', () => triggerPwaInstall());

  document.getElementById('logoutBtn')?.addEventListener('click', async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    state.user = null;
    toast('Signed out securely.', 'info');
    renderLoginScreen();
  });
}

export async function navigate(route, params = {}) {
  const allowed = getNavItems(state.user.role).map((i) => i.id);
  const targetRoute = allowed.includes(route) ? route : 'dashboard';
  state.route = targetRoute;
  state.routeParams = params;
  window.location.hash = targetRoute;

  const navItem = getNavItems(state.user.role).find((i) => i.id === targetRoute);
  const titleEl = document.getElementById('pageTitle');
  if (titleEl && navItem) titleEl.textContent = navItem.label;

  document.querySelectorAll('[data-nav]').forEach((el) => {
    el.classList.toggle('active', el.dataset.nav === targetRoute);
  });

  const container = document.getElementById('pageContent');
  if (!container) return;

  // Instant exact-dimension skeleton loader (zero CLS!)
  container.innerHTML = renderSkeletonForRoute(targetRoute);

  try {
    const mod = await VIEW_LOADERS[targetRoute]();
    if (state.route !== targetRoute) return; // User switched tabs before chunk resolved
    await mod.render(container, {
      user: state.user,
      settings: state.settings,
      params: state.routeParams,
      navigate,
      updateSettings(next) {
        state.settings = { ...state.settings, ...next };
        applyBranding(state.settings);
        const brandEl = document.getElementById('sidebarBrandName');
        if (brandEl && state.settings.institute_name) {
          brandEl.textContent = state.settings.institute_name;
        }
      },
    });
  } catch (err) {
    container.innerHTML = `
      <div class="empty-state">
        <h4>Could not load this view</h4>
        <p>${esc(err.message)}</p>
        <button class="btn btn-primary btn-sm" id="retryViewBtn">Retry</button>
      </div>
    `;
    document.getElementById('retryViewBtn')?.addEventListener('click', () => navigate(targetRoute, params));
  }
}

async function bootstrap() {
  initPwaInstall();

  window.addEventListener('paras:unauthorized', () => {
    state.user = null;
    toast('Session expired. Please sign in again.', 'warn');
    renderLoginScreen();
  });

  try {
    const settings = await api('/api/settings/public', { onUnauthorized: false });
    state.settings = settings;
    applyBranding(settings);
  } catch {
    state.settings = { institute_name: 'Paras Coaching', academic_year: '2026–27' };
  }

  try {
    const me = await api('/api/auth/me', { onUnauthorized: false });
    state.user = me.user;
    setCsrfToken(me.csrfToken);
    const hashRoute = window.location.hash.replace('#', '') || 'dashboard';
    state.route = hashRoute;
    renderAppShell();
    navigate(hashRoute);
  } catch {
    renderLoginScreen();
  }
}

bootstrap();
