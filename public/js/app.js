'use strict';

/**
 * Nevon Link Monitor — interface do painel administrativo.
 * Comunica apenas com a API local (/api). Sem bibliotecas externas.
 */
(() => {
  // ------------------------------------------------------------------
  // Estado
  // ------------------------------------------------------------------
  let csrf = null;
  let authenticated = false;
  let limits = null;
  let activeTab = 'painel';
  let pollTimer = null;
  let editingLinkId = null;
  let lastTestPhase = null;

  const cache = {
    links: [],
    status: null,
    test: null,
    defaults: null,
    settings: null,
    historyItems: [],
    historyStats: null,
  };

  // ------------------------------------------------------------------
  // Utilitários
  // ------------------------------------------------------------------
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function esc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtNum(n) {
    if (n === null || n === undefined || Number.isNaN(n)) return '—';
    return new Intl.NumberFormat('pt-PT').format(n);
  }

  function fmtMs(ms) {
    if (ms === null || ms === undefined) return '—';
    if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
    return `${Math.round(ms)} ms`;
  }

  function fmtPct(n) {
    if (n === null || n === undefined) return '—';
    return `${Number(n).toFixed(1)}%`;
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('pt-PT', { dateStyle: 'short', timeStyle: 'medium' });
  }

  function ago(iso) {
    if (!iso) return '—';
    const diff = Date.now() - Date.parse(iso);
    if (Number.isNaN(diff)) return '—';
    const s = Math.floor(diff / 1000);
    if (s < 5) return 'agora mesmo';
    if (s < 60) return `há ${s} s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `há ${m} min`;
    const h = Math.floor(m / 60);
    if (h < 24) return `há ${h} h`;
    return `há ${Math.floor(h / 24)} d`;
  }

  let toastTimer = null;
  function toast(message, isError = false) {
    const el = $('#toast');
    el.textContent = message;
    el.classList.toggle('toast-error', isError);
    el.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 4200);
  }

  function showFormError(sel, message) {
    const el = $(sel);
    if (!el) return;
    if (!message) {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    el.textContent = message;
    el.hidden = false;
  }

  // ------------------------------------------------------------------
  // API
  // ------------------------------------------------------------------
  async function api(path, { method = 'GET', body } = {}) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (csrf) headers['X-CSRF-Token'] = csrf;
    let res;
    try {
      res = await fetch(`/api${path}`, {
        method,
        headers,
        credentials: 'same-origin',
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new Error('Sem ligação ao servidor.');
    }
    if (res.status === 401) {
      authenticated = false;
      showLogin();
      throw new Error('Sessão expirada. Autentique-se novamente.');
    }
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json() : null;
    if (!res.ok) {
      const err = new Error((data && data.error) || `Erro ${res.status}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  // ------------------------------------------------------------------
  // Sessão
  // ------------------------------------------------------------------
  function showLogin() {
    $('#view-app').hidden = true;
    $('#view-login').hidden = false;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function showApp() {
    $('#view-login').hidden = true;
    $('#view-app').hidden = false;
  }

  async function tryRestoreSession() {
    try {
      const me = await api('/auth/me');
      if (me.authenticated) {
        authenticated = true;
        csrf = me.csrfToken;
        limits = me.limits;
        showApp();
        await bootstrapData();
        startPolling();
        return;
      }
    } catch {
      /* ignora — mostra login */
    }
    showLogin();
  }

  async function bootstrapData() {
    await Promise.all([refreshLinks(), refreshStatus(), refreshTest(), refreshSettings()]);
    if (activeTab === 'historico' || activeTab === 'painel') await refreshHistory();
    renderAll();
  }

  // ------------------------------------------------------------------
  // Carregamento de dados
  // ------------------------------------------------------------------
  async function refreshLinks() {
    const data = await api('/links');
    cache.links = data.links || [];
  }

  async function refreshStatus() {
    cache.status = await api('/status');
  }

  async function refreshTest() {
    const data = await api('/test');
    cache.test = data.test;
    cache.defaults = data.defaults;
  }

  async function refreshHistory() {
    const data = await api('/history');
    cache.historyItems = data.items || [];
    cache.historyStats = data.stats || null;
  }

  async function refreshSettings() {
    const data = await api('/settings');
    cache.settings = data.settings;
    if (data.limits) limits = data.limits;
  }

  // ------------------------------------------------------------------
  // Navegação
  // ------------------------------------------------------------------
  function switchTab(tab) {
    activeTab = tab;
    $$('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    $$('.tab-panel').forEach((p) => {
      p.hidden = p.id !== `tab-${tab}`;
    });
    if (tab === 'historico' || tab === 'painel') {
      refreshHistory().then(renderAll).catch(() => {});
    }
    if (tab === 'definicoes') {
      refreshSettings().then(renderSettings).catch(() => {});
    }
    if (tab === 'testes') {
      renderTestForm();
    }
  }

  // ------------------------------------------------------------------
  // Renderização — Painel
  // ------------------------------------------------------------------
  function renderStats() {
    const s = cache.historyStats;
    $('#stat-tests').textContent = s ? fmtNum(s.tests) : '—';
    $('#stat-completed').textContent = s ? fmtNum(s.completed) : '—';
    $('#stat-failed').textContent = s ? fmtNum(s.failed) : '—';
    $('#stat-latency').textContent = s && s.avgLatency !== null ? fmtMs(s.avgLatency) : '—';
    $('#stat-success').textContent = s && s.successRate !== null ? fmtPct(s.successRate) : '—';
    $('#stat-last').textContent = s && s.lastRunAt ? fmtDate(s.lastRunAt) : '—';
    $('#stat-last').title = s && s.lastRunAt ? ago(s.lastRunAt) : '';
  }

  const PHASE_LABEL = {
    idle: 'A aguardar',
    running: 'Em execução',
    paused: 'Pausado',
    cancelling: 'A cancelar…',
    completed: 'Concluído',
    cancelled: 'Cancelado',
    failed: 'Falhado',
    interrupted: 'Interrompido',
  };

  const PHASE_BADGE = {
    idle: '',
    running: 'badge-run',
    paused: 'badge-warn',
    cancelling: 'badge-warn',
    completed: 'badge-ok',
    cancelled: 'badge-bad',
    failed: 'badge-bad',
    interrupted: 'badge-warn',
  };

  function renderStatusList() {
    const wrap = $('#status-list');
    const st = cache.status;
    if (!st || !st.links || st.links.length === 0) {
      wrap.innerHTML =
        '<div class="empty-state">Sem links configurados. Adicione links no separador «Links».</div>';
      $('#monitor-info').textContent = '';
      return;
    }
    wrap.innerHTML = st.links
      .map((l) => {
        const s = l.status;
        let badge = '<span class="badge">Sem dados</span>';
        let meta = 'Ainda não verificado';
        if (s) {
          if (s.ok) {
            badge = '<span class="badge badge-ok">Online</span>';
            meta = `${fmtMs(s.latencyMs)} · HTTP ${s.httpStatus} · ${ago(s.lastCheckedAt)}`;
          } else {
            badge = '<span class="badge badge-bad">Offline</span>';
            meta = `${s.error ? esc(s.error) : `HTTP ${s.httpStatus}`} · ${ago(s.lastCheckedAt)}`;
          }
        }
        const dim = l.enabled ? '' : ' dimmed';
        return `
          <div class="status-item${dim}">
            <div class="who">
              <div class="name">${esc(l.name)} ${l.enabled ? '' : '<span class="muted small">(desactivado)</span>'}</div>
              <div class="url" title="${esc(l.url)}">${esc(l.url)}</div>
            </div>
            <div class="status-meta">
              ${badge}
              <div>${meta}</div>
            </div>
          </div>`;
      })
      .join('');

    const m = st.monitor;
    $('#monitor-info').textContent = m.enabled
      ? `Monitorização activa · intervalo de ${m.intervalMin} min · última execução: ${m.lastRunAt ? ago(m.lastRunAt) : 'ainda não executada'}`
      : 'Monitorização desactivada nas definições.';
  }

  function renderTestLive() {
    const t = cache.test;
    const phase = t ? t.phase : 'idle';
    const badge = $('#test-phase-badge');
    badge.textContent = PHASE_LABEL[phase] || phase;
    badge.className = `badge ${PHASE_BADGE[phase] || ''}`;

    const wrap = $('#test-live');
    if (!t || (!t.startedAt && phase === 'idle')) {
      wrap.innerHTML = `
        <div class="empty-state">
          Nenhum teste em execução. Configure e inicie um teste no separador «Motor de Testes».
        </div>`;
    } else {
      const p = t.progress;
      const pctPlanned = p.planned > 0 ? Math.min(100, (p.executed / p.planned) * 100) : 0;
      wrap.innerHTML = `
        <div class="progress-wrap">
          <div class="progress-label">
            <span>${fmtNum(p.executed)} / ${fmtNum(p.planned)} pedidos</span>
            <span>${pctPlanned.toFixed(0)}%</span>
          </div>
          <progress max="100" value="${pctPlanned}"></progress>
        </div>
        <div class="mini-stats">
          <div class="mini-stat"><div class="k">Concluídos</div><div class="v">${fmtNum(p.executed - p.failed)}</div></div>
          <div class="mini-stat"><div class="k">Falhados</div><div class="v">${fmtNum(p.failed)}</div></div>
          <div class="mini-stat"><div class="k">Sucesso</div><div class="v">${fmtPct(p.successRate)}</div></div>
          <div class="mini-stat"><div class="k">Latência média</div><div class="v">${fmtMs(p.avgLatency)}</div></div>
        </div>
        <p class="muted small">
          ${t.id ? `Teste <code>${esc(t.id)}</code> · ` : ''}
          ${t.startedAt ? `iniciado ${ago(t.startedAt)}` : ''}
          ${t.endedAt ? ` · terminado ${ago(t.endedAt)}` : ''}
          ${t.error ? ` · <span class="error-inline">${esc(t.error)}</span>` : ''}
        </p>`;
    }
    renderControls();
  }

  function controlButtons(containerSel) {
    const t = cache.test;
    const phase = t ? t.phase : 'idle';
    const active = phase === 'running' || phase === 'paused' || phase === 'cancelling';
    const btns = [];
    if (!active) {
      btns.push(`<button class="btn btn-primary" data-action="start">Iniciar</button>`);
      btns.push(`<button class="btn btn-ghost" data-action="repeat">Repetir teste</button>`);
    }
    if (phase === 'running') {
      btns.push(`<button class="btn btn-ghost" data-action="pause">Pausar</button>`);
    }
    if (phase === 'paused') {
      btns.push(`<button class="btn btn-primary" data-action="resume">Retomar</button>`);
    }
    if (active) {
      btns.push(`<button class="btn btn-danger" data-action="cancel" ${phase === 'cancelling' ? 'disabled' : ''}>Cancelar</button>`);
    }
    const el = $(containerSel);
    el.innerHTML = btns.join('');
    el.querySelectorAll('button').forEach((b) => {
      b.addEventListener('click', () => handleTestAction(b.dataset.action));
    });
  }

  function renderControls() {
    controlButtons('#panel-controls');
    controlButtons('#run-controls');
    const runBadge = $('#run-phase-badge');
    const phase = cache.test ? cache.test.phase : 'idle';
    runBadge.textContent = PHASE_LABEL[phase] || phase;
    runBadge.className = `badge ${PHASE_BADGE[phase] || ''}`;
    renderRunView();
    renderRecentTable();
  }

  // ------------------------------------------------------------------
  // Renderização — Motor de testes (execução)
  // ------------------------------------------------------------------
  function renderRunView() {
    const t = cache.test;
    const wrap = $('#run-view');
    if (!t || (!t.startedAt && t.phase === 'idle')) {
      wrap.innerHTML = '<div class="empty-state">Sem execução actual.</div>';
      return;
    }
    const p = t.progress;
    const pct = p.planned > 0 ? Math.min(100, (p.executed / p.planned) * 100) : 0;
    const targetsHtml = (t.targets || [])
      .map((tg) => {
        const done = tg.executed || 0;
        const planned = tg.planned || 0;
        const pctT = planned > 0 ? Math.min(100, (done / planned) * 100) : 0;
        return `
          <div class="mini-stat span2">
            <div class="k">${esc(tg.name)}</div>
            <div class="v sm">${fmtNum(done)} / ${fmtNum(planned)} · ${fmtNum(tg.failed || 0)} falhas</div>
            <progress max="100" value="${pctT}"></progress>
          </div>`;
      })
      .join('');
    wrap.innerHTML = `
      <div class="progress-wrap">
        <div class="progress-label">
          <span>${fmtNum(p.executed)} / ${fmtNum(p.planned)} pedidos</span>
          <span>${pct.toFixed(0)}%</span>
        </div>
        <progress max="100" value="${pct}"></progress>
      </div>
      <div class="mini-stats">
        <div class="mini-stat"><div class="k">Concluídos</div><div class="v">${fmtNum(p.executed - p.failed)}</div></div>
        <div class="mini-stat"><div class="k">Falhados</div><div class="v">${fmtNum(p.failed)}</div></div>
        <div class="mini-stat"><div class="k">Sucesso</div><div class="v">${fmtPct(p.successRate)}</div></div>
        <div class="mini-stat"><div class="k">Latência média</div><div class="v">${fmtMs(p.avgLatency)}</div></div>
      </div>
      <div class="mini-stats two">${targetsHtml}</div>
      ${t.config ? `
      <p class="muted small">
        Configuração: ${fmtNum(t.config.totalRequests)} pedidos · ${fmtNum(t.config.concurrency)} em concorrência ·
        ${fmtNum(t.config.intervalMs)} ms de intervalo · timeout ${fmtNum(t.config.timeoutMs)} ms ·
        duração máx. ${fmtNum(t.config.durationSec)} s
      </p>` : ''}`;
  }

  function renderRecentTable() {
    const tbody = $('#recent-table tbody');
    const t = cache.test;
    const recent = (t && t.live && t.live.recent) || [];
    if (recent.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="muted">Sem pedidos registados nesta execução.</td></tr>';
      return;
    }
    const targetNames = {};
    for (const tg of (t && t.targets) || []) targetNames[tg.id] = tg.name;
    tbody.innerHTML = recent
      .slice()
      .reverse()
      .map((r) => {
        const state = r.ok
          ? '<span class="badge badge-ok">Sucesso</span>'
          : `<span class="badge badge-bad">${esc(r.error || 'Falha')}</span>`;
        return `<tr>
          <td class="num">${r.i}</td>
          <td>${esc(targetNames[r.target] || r.target)}</td>
          <td class="num">${r.status || '—'}</td>
          <td class="num">${fmtMs(r.latency)}</td>
          <td>${state}</td>
        </tr>`;
      })
      .join('');
  }

  // ------------------------------------------------------------------
  // Renderização — Links
  // ------------------------------------------------------------------
  function renderLinks() {
    const wrap = $('#links-list');
    $('#links-count').textContent = `(${cache.links.length} / ${limits ? limits.maxLinks : 3})`;
    if (cache.links.length === 0) {
      wrap.innerHTML = '<div class="empty-state">Sem links configurados. Utilize o formulário ao lado para adicionar.</div>';
      return;
    }
    wrap.innerHTML = cache.links
      .map((l) => {
        const flags = [
          l.enabled ? '<span class="badge badge-ok">Activo</span>' : '<span class="badge badge-bad">Inactivo</span>',
          l.monitor ? '<span class="badge badge-run">Monitorizado</span>' : '',
          l.target ? '<span class="badge badge-warn">Destino de teste</span>' : '',
        ]
          .filter(Boolean)
          .join(' ');
        return `
          <div class="status-item link-card">
            <div class="link-row">
              <div class="who grow">
                <div class="name">${esc(l.name)}</div>
                <div class="url" title="${esc(l.url)}">${esc(l.url)}</div>
              </div>
              <div class="row-actions">
                <button class="btn btn-ghost btn-sm" data-edit="${esc(l.id)}">Editar</button>
                <button class="btn btn-danger btn-sm" data-remove="${esc(l.id)}">Remover</button>
              </div>
            </div>
            <div>${flags}</div>
          </div>`;
      })
      .join('');

    wrap.querySelectorAll('[data-edit]').forEach((b) =>
      b.addEventListener('click', () => startEditLink(b.dataset.edit))
    );
    wrap.querySelectorAll('[data-remove]').forEach((b) =>
      b.addEventListener('click', () => removeLink(b.dataset.remove))
    );
  }

  function startEditLink(id) {
    const l = cache.links.find((x) => x.id === id);
    if (!l) return;
    editingLinkId = id;
    $('#link-form-title').textContent = 'Editar link';
    $('#link-id').value = l.id;
    $('#link-name').value = l.name;
    $('#link-url').value = l.url;
    $('#link-enabled').checked = l.enabled;
    $('#link-monitor').checked = l.monitor;
    $('#link-target').checked = l.target;
    $('#link-cancel-btn').hidden = false;
    $('#link-save-btn').textContent = 'Guardar alterações';
    showFormError('#link-error', '');
  }

  function resetLinkForm() {
    editingLinkId = null;
    $('#link-form-title').textContent = 'Adicionar link';
    $('#link-form').reset();
    $('#link-id').value = '';
    $('#link-enabled').checked = true;
    $('#link-monitor').checked = true;
    $('#link-target').checked = true;
    $('#link-cancel-btn').hidden = true;
    $('#link-save-btn').textContent = 'Guardar';
    showFormError('#link-error', '');
  }

  async function removeLink(id) {
    const l = cache.links.find((x) => x.id === id);
    if (!confirm(`Remover o link "${l ? l.name : id}"?`)) return;
    try {
      await api(`/links/${encodeURIComponent(id)}`, { method: 'DELETE' });
      toast('Link removido.');
      if (editingLinkId === id) resetLinkForm();
      await refreshLinks();
      await refreshStatus();
      renderAll();
    } catch (e) {
      toast(e.message, true);
    }
  }

  // ------------------------------------------------------------------
  // Renderização — Histórico
  // ------------------------------------------------------------------
  const STATUS_LABEL = {
    completed: 'Concluído',
    cancelled: 'Cancelado',
    interrupted: 'Interrompido',
    failed: 'Falhado',
  };
  const TRIGGER_LABEL = {
    manual: 'Manual',
    repeat: 'Repetição',
    schedule: 'Agendado',
  };

  function renderHistory() {
    const tbody = $('#history-table tbody');
    const empty = $('#history-empty');
    const items = cache.historyItems || [];
    if (items.length === 0) {
      tbody.innerHTML = '';
      empty.hidden = false;
      return;
    }
    empty.hidden = true;
    tbody.innerHTML = items
      .map((e) => {
        const s = e.summary || {};
        return `<tr>
          <td><code>${esc(e.id)}</code></td>
          <td title="${esc(e.startedAt)}">${fmtDate(e.startedAt)}</td>
          <td><span class="badge ${PHASE_BADGE[e.status] || ''}">${STATUS_LABEL[e.status] || esc(e.status)}</span></td>
          <td>${TRIGGER_LABEL[e.trigger] || esc(e.trigger || '—')}</td>
          <td class="num">${fmtNum(s.executed)} / ${fmtNum(s.planned)}</td>
          <td class="num">${fmtPct(s.successRate)}</td>
          <td class="num">${s.latency ? fmtMs(s.latency.avg) : '—'}</td>
          <td>
            <div class="row-actions">
              <button class="btn btn-ghost btn-sm" data-report="${esc(e.id)}">Relatório</button>
              <a class="btn btn-ghost btn-sm" href="/api/history/${encodeURIComponent(e.id)}/export.csv">CSV</a>
              <button class="btn btn-danger btn-sm" data-del="${esc(e.id)}">Apagar</button>
            </div>
          </td>
        </tr>`;
      })
      .join('');

    tbody.querySelectorAll('[data-report]').forEach((b) =>
      b.addEventListener('click', () => openReport(b.dataset.report))
    );
    tbody.querySelectorAll('[data-del]').forEach((b) =>
      b.addEventListener('click', () => deleteHistoryItem(b.dataset.del))
    );
  }

  async function openReport(id) {
    try {
      const data = await api(`/history/${encodeURIComponent(id)}`);
      const e = data.entry;
      const s = e.summary || {};
      const lat = s.latency || {};
      const codes = Object.entries(s.statusCodes || {})
        .map(([k, v]) => `<span class="tag">HTTP ${esc(k)}: ${fmtNum(v)}</span>`)
        .join('');
      const errs = Object.entries(s.errors || {})
        .map(([k, v]) => `<span class="tag">${esc(k)}: ${fmtNum(v)}</span>`)
        .join('');
      const targets = (e.targets || [])
        .map(
          (t) => `
          <tr>
            <td>${esc(t.name)}</td>
            <td>${esc(t.url)}</td>
            <td class="num">${fmtNum(t.planned)}</td>
            <td class="num">${fmtNum(t.executed)}</td>
            <td class="num">${fmtNum(t.failed)}</td>
          </tr>`
        )
        .join('');
      const rows = (e.requests || [])
        .slice(0, 200)
        .map(
          (r) => `
          <tr>
            <td class="num">${r.i}</td>
            <td class="num">${(r.off / 1000).toFixed(1)}s</td>
            <td>${esc((e.targets || []).find((t) => t.id === r.target)?.name || r.target)}</td>
            <td class="num">${r.status || '—'}</td>
            <td class="num">${fmtMs(r.latency)}</td>
            <td>${r.ok ? 'Sucesso' : esc(r.error || 'Falha')}</td>
          </tr>`
        )
        .join('');

      $('#modal-title').textContent = `Relatório — ${e.id}`;
      $('#modal-body').innerHTML = `
        <p class="muted">
          Estado: <strong>${STATUS_LABEL[e.status] || esc(e.status)}</strong> ·
          Origem: ${TRIGGER_LABEL[e.trigger] || esc(e.trigger || '—')} ·
          Início: ${fmtDate(e.startedAt)} · Fim: ${fmtDate(e.endedAt)} ·
          Duração: ${e.durationMs !== null ? fmtMs(e.durationMs) : '—'}
        </p>
        ${e.error ? `<p class="error-msg">${esc(e.error)}</p>` : ''}
        <div class="report-grid">
          <div class="mini-stat"><div class="k">Executados</div><div class="v">${fmtNum(s.executed)}</div></div>
          <div class="mini-stat"><div class="k">Falhados</div><div class="v">${fmtNum(s.failed)}</div></div>
          <div class="mini-stat"><div class="k">Sucesso</div><div class="v">${fmtPct(s.successRate)}</div></div>
          <div class="mini-stat"><div class="k">Latência média</div><div class="v">${fmtMs(lat.avg)}</div></div>
          <div class="mini-stat"><div class="k">Mínima</div><div class="v">${fmtMs(lat.min)}</div></div>
          <div class="mini-stat"><div class="k">Máxima</div><div class="v">${fmtMs(lat.max)}</div></div>
          <div class="mini-stat"><div class="k">p50</div><div class="v">${fmtMs(lat.p50)}</div></div>
          <div class="mini-stat"><div class="k">p95</div><div class="v">${fmtMs(lat.p95)}</div></div>
        </div>
        <h4>Destinos</h4>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Nome</th><th>URL</th><th class="num">Planeados</th><th class="num">Executados</th><th class="num">Falhas</th></tr></thead>
            <tbody>${targets}</tbody>
          </table>
        </div>
        <h4 class="sub-head">Códigos de estado</h4>
        <div class="tag-list">${codes || '<span class="muted">Sem dados.</span>'}</div>
        ${errs ? `<h4 class="sub-head">Erros</h4><div class="tag-list">${errs}</div>` : ''}
        <h4 class="sub-head">Pedidos${(e.requests || []).length > 200 ? ' (primeiros 200)' : ''}</h4>
        <div class="table-wrap scroll-box">
          <table class="data-table">
            <thead><tr><th>#</th><th>T</th><th>Destino</th><th class="num">HTTP</th><th class="num">Latência</th><th>Estado</th></tr></thead>
            <tbody>${rows || '<tr><td colspan="6" class="muted">Sem pedidos registados.</td></tr>'}</tbody>
          </table>
        </div>
        <div class="btn-row">
          <a class="btn btn-ghost" href="/api/history/${encodeURIComponent(e.id)}/export.csv">Exportar CSV deste teste</a>
        </div>`;
      $('#modal-backdrop').hidden = false;
    } catch (e2) {
      toast(e2.message, true);
    }
  }

  async function deleteHistoryItem(id) {
    if (!confirm('Apagar este registo do histórico?')) return;
    try {
      await api(`/history/${encodeURIComponent(id)}`, { method: 'DELETE' });
      toast('Registo apagado.');
      await refreshHistory();
      renderAll();
    } catch (e) {
      toast(e.message, true);
    }
  }

  // ------------------------------------------------------------------
  // Renderização — Definições
  // ------------------------------------------------------------------
  function renderSettings() {
    const s = cache.settings;
    if (!s) return;
    $('#mon-enabled').checked = s.monitor.enabled;
    $('#mon-interval').value = s.monitor.intervalMin;
    $('#mon-timeout').value = s.monitor.timeoutMs;
    $('#sch-enabled').checked = s.schedule.enabled;
    $('#sch-authorized').checked = s.schedule.authorized;
    $('#sch-interval').value = s.schedule.intervalMin;
    $('#def-requests').value = s.test.totalRequests;
    $('#def-duration').value = s.test.durationSec;
    $('#def-concurrency').value = s.test.concurrency;
    $('#def-interval').value = s.test.intervalMs;
    $('#def-timeout').value = s.test.timeoutMs;

    const L = limits || {};
    const rows = [
      ['Links configurados', `máx. ${L.maxLinks ?? 3}`],
      ['Pedidos por teste', `máx. ${fmtNum(L.maxRequestsPerTest ?? 1000)}`],
      ['Concorrência', `máx. ${L.maxConcurrency ?? 50}`],
      ['Duração do teste', `máx. ${L.maxDurationSec ?? 600} s`],
      ['Intervalo entre pedidos', `máx. ${fmtNum(L.maxIntervalMs ?? 10000)} ms`],
      ['Timeout de resposta', `até ${fmtNum(L.maxTimeoutMs ?? 30000)} ms`],
      ['Testes por hora', `máx. ${L.maxTestsPerHour ?? 12}`],
      ['Intervalo entre testes', `${Math.round((L.cooldownBetweenTestsMs ?? 15000) / 1000)} s de segurança`],
      ['Entradas de histórico', `máx. ${L.maxHistoryEntries ?? 100}`],
    ];
    $('#limits-table tbody').innerHTML = rows
      .map(([k, v]) => `<tr><td>${esc(k)}</td><td class="num">${esc(v)}</td></tr>`)
      .join('');
  }

  function renderTestForm() {
    const wrap = $('#test-targets');
    const candidates = cache.links.filter((l) => l.enabled && l.target);
    if (candidates.length === 0) {
      wrap.innerHTML =
        '<div class="empty-state">Configure pelo menos 2 links activos marcados como «Destino de testes» no separador Links.</div>';
      return;
    }
    const previous = new Set(
      $$('#test-targets input[type="checkbox"]').filter((c) => c.checked).map((c) => c.value)
    );
    wrap.innerHTML = candidates
      .map((l) => {
        const checked = previous.size === 0 || previous.has(l.id) ? 'checked' : '';
        return `<label class="check">
          <input type="checkbox" value="${esc(l.id)}" ${checked}>
          ${esc(l.name)} <span class="muted small">— ${esc(l.url)}</span>
        </label>`;
      })
      .join('');

    // Preenche com os valores por omissão, se ainda não foram editados
    const d = cache.defaults;
    if (d && !$('#test-form').dataset.filled) {
      $('#test-requests').value = d.totalRequests;
      $('#test-duration').value = d.durationSec;
      $('#test-concurrency').value = d.concurrency;
      $('#test-interval').value = d.intervalMs;
      $('#test-timeout').value = d.timeoutMs;
      $('#test-form').dataset.filled = '1';
    }
  }

  // ------------------------------------------------------------------
  // Acções do motor de testes
  // ------------------------------------------------------------------
  async function handleTestAction(action) {
    try {
      if (action === 'start') {
        switchTab('testes');
        startTestFromForm();
        return;
      }
      const paths = { pause: '/test/pause', resume: '/test/resume', cancel: '/test/cancel', repeat: '/test/repeat' };
      const data = await api(paths[action], { method: 'POST' });
      if (data.state) cache.test = data.state;
      if (action === 'repeat') toast('Teste repetido iniciado.');
      renderAll();
      await refreshHistory();
      renderAll();
    } catch (e) {
      toast(e.message, true);
    }
  }

  async function startTestFromForm() {
    showFormError('#test-error', '');
    const targetIds = $$('#test-targets input[type="checkbox"]')
      .filter((c) => c.checked)
      .map((c) => c.value);
    if (targetIds.length < 2 || targetIds.length > 3) {
      showFormError('#test-error', 'Seleccione entre 2 e 3 destinos.');
      return;
    }
    if (!$('#test-authorized').checked) {
      showFormError('#test-error', 'É obrigatório confirmar que possui autorização dos proprietários dos destinos.');
      return;
    }
    const body = {
      targetIds,
      totalRequests: Number($('#test-requests').value),
      durationSec: Number($('#test-duration').value),
      concurrency: Number($('#test-concurrency').value),
      intervalMs: Number($('#test-interval').value),
      timeoutMs: Number($('#test-timeout').value),
      authorized: true,
    };
    try {
      const data = await api('/test/start', { method: 'POST', body });
      cache.test = data.state;
      toast('Teste iniciado.');
      renderAll();
    } catch (e) {
      showFormError('#test-error', e.message);
    }
  }

  // ------------------------------------------------------------------
  // Renderização global
  // ------------------------------------------------------------------
  function renderAll() {
    renderStats();
    renderStatusList();
    renderTestLive();
    renderLinks();
    renderHistory();
    renderSettings();
    renderTestForm();
  }

  // ------------------------------------------------------------------
  // Polling
  // ------------------------------------------------------------------
  function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(async () => {
      if (!authenticated) return;
      try {
        await Promise.all([refreshStatus(), refreshTest()]);
        if (activeTab === 'painel' || activeTab === 'historico' || activeTab === 'testes') {
          // Estatísticas do painel acompanham o fim dos testes
          const phase = cache.test ? cache.test.phase : 'idle';
          if (phase !== lastTestPhase) {
            lastTestPhase = phase;
            refreshHistory().catch(() => {});
            refreshLinks().catch(() => {});
          }
        }
        renderStats();
        renderStatusList();
        renderTestLive();
        if (activeTab === 'testes') {
          renderControls();
        }
        if (activeTab === 'historico') renderHistory();
      } catch {
        /* silencioso */
      }
    }, 2500);
  }

  // ------------------------------------------------------------------
  // Eventos
  // ------------------------------------------------------------------
  function bindEvents() {
    // Login
    $('#login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('#login-submit');
      btn.disabled = true;
      showFormError('#login-error', '');
      try {
        const data = await api('/auth/login', {
          method: 'POST',
          body: { password: $('#login-password').value },
        });
        csrf = data.csrfToken;
        authenticated = true;
        $('#login-password').value = '';
        showApp();
        await bootstrapData();
        startPolling();
      } catch (err) {
        showFormError('#login-error', err.message);
      } finally {
        btn.disabled = false;
      }
    });

    // Logout
    $('#logout-btn').addEventListener('click', async () => {
      try {
        await api('/auth/logout', { method: 'POST' });
      } catch {
        /* ignora */
      }
      authenticated = false;
      csrf = null;
      showLogin();
    });

    // Navegação
    $$('.nav-btn').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));

    // Modal
    $('#modal-close').addEventListener('click', () => {
      $('#modal-backdrop').hidden = true;
    });
    $('#modal-backdrop').addEventListener('click', (e) => {
      if (e.target === $('#modal-backdrop')) $('#modal-backdrop').hidden = true;
    });

    // Links
    $('#link-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      showFormError('#link-error', '');
      const body = {
        name: $('#link-name').value,
        url: $('#link-url').value,
        enabled: $('#link-enabled').checked,
        monitor: $('#link-monitor').checked,
        target: $('#link-target').checked,
      };
      try {
        if (editingLinkId) {
          await api(`/links/${encodeURIComponent(editingLinkId)}`, { method: 'PUT', body });
          toast('Link actualizado.');
        } else {
          await api('/links', { method: 'POST', body });
          toast('Link adicionado.');
        }
        resetLinkForm();
        await refreshLinks();
        await refreshStatus();
        renderAll();
      } catch (err) {
        showFormError('#link-error', err.message);
      }
    });
    $('#link-cancel-btn').addEventListener('click', resetLinkForm);

    // Motor de testes
    $('#test-form').addEventListener('submit', (e) => {
      e.preventDefault();
      startTestFromForm();
    });
    $('#test-repeat-btn').addEventListener('click', () => handleTestAction('repeat'));

    // Monitorização
    $('#force-check-btn').addEventListener('click', async () => {
      const btn = $('#force-check-btn');
      btn.disabled = true;
      try {
        await api('/status/check', { method: 'POST' });
        await refreshStatus();
        renderStatusList();
        toast('Verificação concluída.');
      } catch (e) {
        toast(e.message, true);
      } finally {
        btn.disabled = false;
      }
    });

    // Histórico
    $('#clear-history-btn').addEventListener('click', async () => {
      if (!confirm('Apagar todo o histórico de testes? Esta acção não pode ser desfeita.')) return;
      try {
        const data = await api('/history', { method: 'DELETE' });
        toast(`Histórico apagado (${data.removed} entradas).`);
        await refreshHistory();
        renderAll();
      } catch (e) {
        toast(e.message, true);
      }
    });

    // Definições — monitorização
    $('#monitor-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/settings', {
          method: 'PUT',
          body: {
            monitor: {
              enabled: $('#mon-enabled').checked,
              intervalMin: Number($('#mon-interval').value),
              timeoutMs: Number($('#mon-timeout').value),
            },
          },
        });
        await refreshSettings();
        renderSettings();
        toast('Definições de monitorização guardadas.');
      } catch (err) {
        toast(err.message, true);
      }
    });

    // Definições — agendamento
    $('#schedule-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/settings', {
          method: 'PUT',
          body: {
            schedule: {
              enabled: $('#sch-enabled').checked,
              authorized: $('#sch-authorized').checked,
              intervalMin: Number($('#sch-interval').value),
            },
          },
        });
        await refreshSettings();
        renderSettings();
        toast('Agendamento guardado.');
      } catch (err) {
        toast(err.message, true);
      }
    });

    // Definições — configuração do motor
    $('#defaults-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/settings', {
          method: 'PUT',
          body: {
            test: {
              totalRequests: Number($('#def-requests').value),
              durationSec: Number($('#def-duration').value),
              concurrency: Number($('#def-concurrency').value),
              intervalMs: Number($('#def-interval').value),
              timeoutMs: Number($('#def-timeout').value),
            },
          },
        });
        await refreshSettings();
        renderSettings();
        toast('Configuração do motor guardada.');
      } catch (err) {
        toast(err.message, true);
      }
    });
  }

  // ------------------------------------------------------------------
  // Arranque
  // ------------------------------------------------------------------
  document.addEventListener('DOMContentLoaded', () => {
    bindEvents();
    tryRestoreSession();
  });
})();
