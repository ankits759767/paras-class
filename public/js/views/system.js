import { api } from '../api.js';
import { esc } from '../utils.js';
import { toast } from '../ui.js';

export async function render(container) {
  const data = await api('/api/system/telemetry');
  const { instance, cache, circuitBreakers, database, botGuard, auditLogs, securityPosture } = data;

  container.innerHTML = `
    <div class="anim-enter">
      <div class="kpi-grid anim-stagger">
        <div class="kpi-card">
          <div class="kpi-label"><span>Cache Hit Rate</span><span class="badge badge-brand">${cache.redisConnected ? 'Redis L2' : 'Memory L1'}</span></div>
          <div class="kpi-value">${cache.hitRatePct}%</div>
          <div class="kpi-sub">${cache.hits} hits · ${cache.misses} misses · ${cache.memoryEntries} keys</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Avg SQL / Request</span><span class="badge ${database.nPlusOneDetected ? 'badge-danger' : 'badge-ok'}">${database.nPlusOneDetected ? 'Check N+1' : 'No N+1'}</span></div>
          <div class="kpi-value">${database.avgQueriesPerRequest}</div>
          <div class="kpi-sub">${database.totalQueries} total batched queries</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Bot Requests Blocked</span></div>
          <div class="kpi-value">${botGuard.blockedRequests}</div>
          <div class="kpi-sub">RL: ${botGuard.rateLimited} · HP: ${botGuard.honeypotTrips} · UA: ${botGuard.badUserAgents}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label"><span>Scaling Instance</span></div>
          <div class="kpi-value" style="font-size:1.05rem">${esc(instance.id)}</div>
          <div class="kpi-sub">${instance.rssMb} MB RSS · up ${instance.uptimeSec}s</div>
        </div>
      </div>

      <div class="card" style="margin-bottom:20px">
        <div class="card-header">
          <div>
            <h3>Circuit Breakers (Fault Isolation)</h3>
            <p class="muted text-xs" style="margin:2px 0 0">Protects Redis Cache, Monthly Parent Notifier, and Payment Gateway. Test trip/reset live!</p>
          </div>
          <div style="display:flex;gap:8px">
            <button class="btn btn-outline btn-sm" id="flushCacheBtn">Flush Cache</button>
            <button class="btn btn-primary btn-sm" id="refreshTelemetryBtn">Refresh Telemetry</button>
          </div>
        </div>
        <div class="grid-3">
          ${circuitBreakers
            .map(
              (b) => `
            <div class="breaker-card">
              <div class="breaker-header">
                <strong class="mono text-sm">${esc(b.name)}</strong>
                <span class="badge ${b.state === 'CLOSED' ? 'badge-ok' : b.state === 'OPEN' ? 'badge-danger' : 'badge-warn'}">${esc(b.state)}</span>
              </div>
              <div class="muted text-xs" style="margin-bottom:10px">
                Calls: ${b.stats.totalCalls} · OK: ${b.stats.successes} · Fail: ${b.stats.failures} · Fallbacks: ${b.stats.fallbacks}
              </div>
              ${b.lastError ? `<div class="text-xs" style="color:var(--danger);margin-bottom:8px">${esc(b.lastError)}</div>` : ''}
              <div style="display:flex;gap:8px">
                ${
                  b.state === 'CLOSED'
                    ? `<button class="btn btn-danger btn-sm" data-breaker="${esc(b.name)}" data-action="trip">Simulate Trip</button>`
                    : `<button class="btn btn-primary btn-sm" data-breaker="${esc(b.name)}" data-action="reset">Reset Breaker</button>`
                }
              </div>
            </div>`
            )
            .join('')}
        </div>
      </div>

      <div class="grid-2" style="margin-bottom:20px">
        <div class="card">
          <div class="card-header"><h3>Active Production Safeguards</h3></div>
          <div style="display:flex;flex-wrap:wrap;gap:8px">
            ${Object.entries(securityPosture)
              .map(([k, v]) => `<span class="badge ${v ? 'badge-ok' : 'badge-warn'}">✓ ${esc(k)}</span>`)
              .join('')}
          </div>
          <p class="muted text-xs" style="margin:14px 0 0">
            Production scaling bundle included at project root: <code class="mono">nginx.conf</code> (least_conn Load Balancer + Brotli), <code class="mono">docker-compose.yml</code> (3 stateless replicas + Redis), <code class="mono">Dockerfile</code>, and <code class="mono">server/cluster.js</code>.
          </p>
        </div>

        <div class="card">
          <div class="card-header"><h3>SQL Query Monitor (Anti-N+1 Proof)</h3></div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Endpoint</th><th>Queries</th><th>Time</th></tr></thead>
              <tbody>
                ${database.recentRequests
                  .slice(0, 6)
                  .map(
                    (r) => `
                  <tr>
                    <td class="mono text-xs">${esc(r.method)} ${esc(r.path)}</td>
                    <td><span class="badge ${r.queryCount <= 6 ? 'badge-ok' : 'badge-warn'} mono">${r.queryCount} SQL</span></td>
                    <td class="mono text-xs">${r.durationMs}ms</td>
                  </tr>`
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h3>Security Audit Log</h3></div>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Action</th><th>Actor</th><th>Detail</th><th>IP</th><th>When</th></tr></thead>
            <tbody>
              ${auditLogs
                .slice(0, 10)
                .map(
                  (a) => `
                <tr>
                  <td class="mono text-xs" style="font-weight:700">${esc(a.action)}</td>
                  <td class="text-sm">${esc(a.actor || 'System')}</td>
                  <td class="text-xs secondary">${esc(a.detail)}</td>
                  <td class="mono text-xs muted">${esc(a.ip_address || '—')}</td>
                  <td class="mono text-xs muted">${esc(a.created_at)}</td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  container.querySelector('#refreshTelemetryBtn')?.addEventListener('click', () => render(container));
  container.querySelector('#flushCacheBtn')?.addEventListener('click', async () => {
    await api('/api/system/cache/flush', { method: 'POST' });
    toast('Cache flushed!', 'ok');
    render(container);
  });
  container.querySelectorAll('[data-breaker]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/system/breakers/${btn.dataset.breaker}/${btn.dataset.action}`, {
          method: 'POST',
        });
        toast(`${btn.dataset.breaker} → ${btn.dataset.action.toUpperCase()}`, 'ok');
        render(container);
      } catch (err) {
        toast(err.message, 'err');
      }
    });
  });
}
