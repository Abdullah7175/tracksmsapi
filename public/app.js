(() => {
  const TOKEN_KEY = 'tracksms_portal_token';

  const loginView = document.getElementById('login-view');
  const appView = document.getElementById('app-view');

  function token() {
    return localStorage.getItem(TOKEN_KEY) || '';
  }

  async function api(path, options = {}) {
    const headers = Object.assign(
      { 'Content-Type': 'application/json' },
      options.headers || {}
    );
    if (token()) headers['X-Portal-Token'] = token();
    const res = await fetch(path, { ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      localStorage.removeItem(TOKEN_KEY);
      showLogin();
      throw new Error('unauthorized');
    }
    if (!res.ok) throw new Error(data.error || 'request_failed');
    return data;
  }

  function showLogin() {
    loginView.hidden = false;
    appView.hidden = true;
  }

  function showApp() {
    loginView.hidden = true;
    appView.hidden = false;
    refreshAll();
  }

  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = document.getElementById('login-error');
    err.hidden = true;
    try {
      const data = await fetch('/api/portal/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: document.getElementById('username').value,
          password: document.getElementById('password').value,
        }),
      }).then((r) => r.json().then((j) => ({ ok: r.ok, j })));
      if (!data.ok) throw new Error(data.j.error || 'login_failed');
      localStorage.setItem(TOKEN_KEY, data.j.token);
      showApp();
    } catch (ex) {
      err.textContent = ex.message || 'Login failed';
      err.hidden = false;
    }
  });

  document.getElementById('btn-logout').addEventListener('click', async () => {
    try {
      await api('/api/portal/logout', { method: 'POST', body: '{}' });
    } catch (_) {}
    localStorage.removeItem(TOKEN_KEY);
    showLogin();
  });

  function setBadge(el, text, cls) {
    el.textContent = text;
    el.className = 'badge ' + (cls || '');
  }

  async function refreshStatus() {
    const s = await api('/api/status');
    document.getElementById('header-meta').textContent =
      `${s.dayKey} · ${s.timezone} · window ${s.sendingWindow.startHour}-${s.sendingWindow.endHour}` +
      (s.sendingWindow.openNow ? ' (open)' : ' (closed)');

    document.getElementById('stat-sent').textContent = s.quota.sent;
    document.getElementById('stat-quota').textContent = `of ${s.quota.limit} (warm day ${s.quota.warmupDay})`;
    document.getElementById('stat-pending').textContent = s.queue.pending || 0;
    document.getElementById('stat-sheet').textContent = s.sheet.open || 0;
    document.getElementById('stat-worker').textContent = s.worker.paused
      ? `PAUSED (${s.worker.pause_reason || ''})`
      : s.worker.running
        ? 'RUNNING'
        : 'STOPPED';

    const wa = s.whatsapp || {};
    setBadge(
      document.getElementById('wa-badge'),
      `WA: ${wa.state}`,
      wa.ready ? 'ok' : wa.state === 'qr' ? 'warn' : 'bad'
    );
    setBadge(
      document.getElementById('dry-badge'),
      s.dryRun ? 'DRY RUN' : 'LIVE',
      s.dryRun ? 'warn' : 'ok'
    );
    document.getElementById('week-label').textContent = s.weekKey;
    return s;
  }

  async function refreshSheet() {
    const data = await api('/api/campaign/sheet?limit=100');
    const body = document.getElementById('sheet-body');
    body.innerHTML = '';
    for (const r of data.rows || []) {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${r.phone_masked || ''}</td>
        <td>${(r.object_names || '').split('|').slice(0, 3).join(', ')}</td>
        <td>${r.object_count}</td>
        <td>${r.status}</td>
        <td>${r.skip_reason || ''}</td>
        <td>${r.oldest_offline_at || ''}</td>`;
      body.appendChild(tr);
    }
  }

  async function refreshMessages() {
    const data = await api('/api/messages?limit=50');
    const body = document.getElementById('msg-body');
    body.innerHTML = '';
    for (const r of data.rows || []) {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${r.id}</td>
        <td>${r.phone}</td>
        <td>${r.status}</td>
        <td>${(r.object_names || '').toString().split('|').slice(0, 2).join(', ')}</td>
        <td>${r.error_reason || ''}</td>
        <td>${r.created_at || ''}</td>`;
      body.appendChild(tr);
    }
  }

  async function refreshAll() {
    await refreshStatus();
    await Promise.all([refreshSheet(), refreshMessages()]);
  }

  document.getElementById('btn-refresh').onclick = () => refreshAll().catch(alert);
  document.getElementById('btn-sync').onclick = async () => {
    try {
      const r = await api('/api/campaign/sync', { method: 'POST', body: '{}' });
      alert(`Synced: ${r.customers} customers, +${r.inserted} new`);
      await refreshAll();
    } catch (e) {
      alert(e.message);
    }
  };
  document.getElementById('btn-queue').onclick = async () => {
    if (!confirm('Queue eligible sheet rows for sending?')) return;
    try {
      const r = await api('/api/campaign/queue', { method: 'POST', body: '{}' });
      alert(`Queued ${r.queued}, skipped ${r.skipped}`);
      await refreshAll();
    } catch (e) {
      alert(e.message);
    }
  };
  document.getElementById('btn-pause').onclick = async () => {
    await api('/api/queue/pause', { method: 'POST', body: JSON.stringify({ reason: 'manual_ui' }) });
    await refreshStatus();
  };
  document.getElementById('btn-resume').onclick = async () => {
    await api('/api/queue/resume', { method: 'POST', body: '{}' });
    await refreshStatus();
  };
  document.getElementById('btn-qr').onclick = async () => {
    const box = document.getElementById('qr-box');
    try {
      const data = await api('/api/qr');
      box.innerHTML = `<img alt="WhatsApp QR" src="${data.qr}" />`;
    } catch (e) {
      box.textContent = e.message || 'No QR available';
    }
  };
  document.getElementById('btn-preview').onclick = async () => {
    const box = document.getElementById('preview-box');
    box.textContent = 'Loading…';
    try {
      const data = await api('/api/campaign/preview');
      box.textContent = JSON.stringify(data, null, 2);
    } catch (e) {
      box.textContent = e.message;
    }
  };

  // Boot
  if (token()) {
    api('/api/portal/me')
      .then(showApp)
      .catch(showLogin);
  } else {
    showLogin();
  }
})();
