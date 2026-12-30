# Paras Coaching — Full-Stack PWA Portal (Classes 6 to 12)

A production-ready, animated, fully customizable, installable mobile-first PWA for **Paras Coaching** featuring separate role portals for **Admin**, **Staff**, and **Students (Classes 6–12)**.

## Demo Login Accounts
| Role | Email | Password |
| :--- | :--- | :--- |
| **Admin** | `admin@parascoaching.in` | `Admin@123` |
| **Staff (Teacher)** | `teacher@parascoaching.in` | `Staff@123` |
| **Student (Class 10)** | `aarav.10@parascoaching.in` | `Student@123` |

## Key Features Implemented
- **Classes 6 to 12 Separation** — Separate batch cards, filters, student lists, and class-restricted notes access.
- **Role-Based Views (Strict RBAC)** — Admin sees everything; Staff sees only assigned classes & own check-in; Students see only their own class notes, attendance, and fee status.
- **Daily Attendance + Holiday Management** — Optimistic UI instant toggling (with rollback on failure), bulk mark present, holiday banners synced across all roles.
- **Notes Upload + Role Visibility** — Upload PDF/DOC/TXT/Images with visibility (`all`, `staff_only`, `admin_only`). Uploaded images are auto-converted to optimized **WebP** via `sharp`.
- **Payments & Start-of-Month Parent Reminders** — Tracks `paid_until` month per student, generates receipts, runs an automated cron job on the **1st of every month at 9:00 AM IST** (plus one-click manual trigger & WhatsApp deep links `wa.me`).
- **Live Theme & Branding Customizer** — Admin can customize institute name, tagline, colors, logo (auto-WebP), animation toggle, default class fees (6–12), and reminder message template.
- **Installable Mobile App (PWA)** — `manifest.webmanifest`, `sw.js` Service Worker, offline fallback, and install button/instructions.

## Performance, Security & Scaling Stack
- **Redis Caching (`server/services/cache.js`)** — Real `ioredis` client with Circuit Breaker and automatic L1 in-memory TTL/LRU fallback. Returns `X-Cache` & `X-Cache-Backend` headers.
- **Brotli Compression (`server/middleware/compression.js`)** — Native Node.js `br` compression with `gzip` fallback.
- **Circuit Breaker (`server/utils/circuitBreaker.js`)** — Full `CLOSED` → `OPEN` → `HALF_OPEN` state machine protecting Redis, parent notifier, and payment gateway (live trip/reset in Admin panel).
- **Anti-N+1 SQL Queries (`server/db.js`)** — Batched `JOIN`/`GROUP BY` and `IN (...)` queries with live per-request `X-Query-Count` telemetry.
- **Bot Protection (`server/middleware/botGuard.js`)** — Honeypot fields, form submission timing check, scanner UA blocker, Redis-backed sliding-window rate limiting, and Turnstile verification hook.
- **Zero-Loophole Security** — bcrypt password hashing (optional Firebase Authentication), HMAC-SHA256 signed `HttpOnly`/`SameSite=Lax`/`Secure` cookies, double-submit CSRF tokens, Zod validation, parameterized SQL, Helmet CSP, and safe path-traversal-proof file downloads.
- **UX Performance** — Debounced search (`AbortController`), dynamic ES-module lazy loading, WebP `<picture>` assets with `loading="lazy"`, exact-height skeleton loaders (zero CLS), Optimistic UI, and friendly Empty States.
- **Horizontal Scaling & Load Balancing** — Multi-worker `npm run cluster` (`server/cluster.js`), `Dockerfile`, `nginx.conf` (`least_conn` load balancer + edge bot/rate protection), and `docker-compose.yml` (3 app replicas + Redis + Nginx).

## Running Locally
```bash
npm install
npm start
# Open http://localhost:3000
```

## Horizontal Scaling with Docker & Nginx
```bash
SESSION_SECRET=$(openssl rand -hex 32) docker compose up --build -d
```

## Online Payment, Firebase aur Passwords (setup)
1. `npm install`, phir `.env.example` ki copy `.env` naam se banayein.
2. **Payment:** Razorpay Dashboard se test keys aur webhook secret `.env` mein daalein. Keys na hon to "Pay Online" button nahi dikhta.
3. **Passwords:** demo accounts ka password badlein: `npm run set-password -- admin@parascoaching.in`
   (`NODE_ENV=production` mein demo passwords se login band hai.)
4. **Firebase:** Console mein Authentication > Email/Password enable karein. Web API key aur service account JSON ka path `.env` mein daalein, phir `npm run firebase:migrate`. Uske baad server start karein.
5. Server: `npm start`

## Backup, Queue aur Load Balancer
- Backup roz raat 2 baje (aur server start hone par, din mein ek). Haath se: `npm run backup`
- Restore (server band karke): `npm run restore -- backups/backup-... --yes`
- Backup folder mein students ka data hai, ise private rakhein.
- Queue: image optimize, fee reminders aur backup background mein chalte hain.
- Load balancer: `docker compose up --build -d` (Nginx + 3 replicas + worker + Redis). Live domain par HTTPS zaroori hai.

## UPI QR Payment
Admin > Customize Theme > UPI Payment mein apni UPI ID daalein. Student "My Fees" mein QR scan karke
UTR bhejta hai; Admin > Fees mein bank se milakar Approve karta hai. Gateway keys ki zaroorat nahi.
