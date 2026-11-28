(() => {
  const TOKEN_KEY = 'tracksms_portal_token';
  let waPollTimer = null;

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
    if (!res.ok) throw new Error(data.error || data.hint || 'request_failed');
    return data;
  }

  function showLogin() {
    stopWaPoll();
    loginView.hidden = false;
    appView.hidden = true;
  }

  function showApp() {
    loginView.hidden = true;
    appView.hidden = false;
    showPage('dashboard');
    refreshDashboard();
  }

  function setBadge(el, text, cls) {
    el.textContent = text;
    el.className = 'badge ' + (cls || '');
  }

  function showPage(name) {
    document.querySelectorAll('.page').forEach((p) => {
      p.hidden = p.id !== `page-${name}`;
    });
    document.querySelectorAll('.tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.page === name);
    });
    stopWaPoll();
    if (name === 'whatsapp') {
      refreshWhatsApp();
      waPollTimer = setInterval(refreshWhatsApp, 3000);
    } else if (name === 'settings') {
      loadSettings();
    } else {
      refreshDashboard();
    }
  }

  function stopWaPoll() {
    if (waPollTimer) {
      clearInterval(waPollTimer);
      waPollTimer = null;
    }
  }

  document.getElementById('nav-tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab');
    if (!btn) return;
    showPage(btn.dataset.page);
  });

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
      ? `PAUSED`
      : s.worker.running
        ? 'RUNNING'
        : 'STOPPED';

    const appDb = s.databases?.app || {};
    const gpsDb = s.databases?.gps || {};
    document.getElementById('stat-app-db').textContent = appDb.ok ? 'Connected' : 'Down';
    document.getElementById('stat-app-db-meta').textContent =
      `${appDb.name || ''} @ ${appDb.host || ''} · ${appDb.latencyMs ?? '—'}ms`;
    document.getElementById('stat-gps-db').textContent = gpsDb.ok ? 'Connected' : 'Down';
    document.getElementById('stat-gps-db-meta').textContent =
      `${gpsDb.name || ''} @ ${gpsDb.host || ''} · ${gpsDb.latencyMs ?? '—'}ms`;
    document.getElementById('stat-gps-objects').textContent =
      gpsDb.objects != null ? gpsDb.objects : '—';
    document.getElementById('stat-gps-offline').textContent =
      gpsDb.offlineApprox != null ? gpsDb.offlineApprox : '—';
    document.getElementById('stat-offline-hours').textContent =
      `≥ ${gpsDb.offlineHours || s.offlineHours || 48}h silent`;

    setBadge(
      document.getElementById('app-db-badge'),
      `App DB: ${appDb.ok ? 'OK' : 'DOWN'}`,
      appDb.ok ? 'ok' : 'bad'
    );
    setBadge(
      document.getElementById('gps-db-badge'),
      `GPS DB: ${gpsDb.ok ? 'OK' : 'DOWN'}`,
      gpsDb.ok ? 'ok' : 'bad'
    );

    const wa = s.whatsapp || {};
    const readyCount = wa.readyCount || 0;
    setBadge(
      document.getElementById('wa-badge'),
      `WA: ${readyCount} ready`,
      readyCount ? 'ok' : wa.hasQr ? 'warn' : 'bad'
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

  async function refreshDashboard() {
    await refreshStatus();
    await Promise.all([refreshSheet(), refreshMessages()]);
  }

  async function refreshWhatsApp() {
    const data = await api('/api/whatsapp/accounts');
    const box = document.getElementById('wa-accounts');
    const accounts = data.accounts || [];
    if (!accounts.length) {
      box.innerHTML =
        '<p class="muted">No WhatsApp linked yet. Enter a label and click <b>Connect new</b>, then scan the QR with your phone.</p>';
      return;
    }

    const cards = await Promise.all(
      accounts.map(async (a) => {
        let qrHtml = `<div class="qr muted">State: ${a.state}${a.ready ? ' (connected)' : ''}</div>`;
        if (!a.ready) {
          try {
            const q = await api(`/api/whatsapp/accounts/${a.id}/qr`);
            if (q.qr) qrHtml = `<div class="qr"><img alt="QR" src="${q.qr}" /></div>`;
          } catch (_) {
            qrHtml = `<div class="qr muted">Waiting for QR… (${a.state})</div>`;
          }
        } else {
          qrHtml = `<div class="qr muted">Connected<br/>${a.pushName || ''}<br/>${a.phoneMasked || a.phone || ''}</div>`;
        }
        return `
          <article class="wa-card" data-id="${a.id}">
            <h3>${a.label}${a.isDefault ? ' ★' : ''}</h3>
            <div class="meta">
              state=${a.state} · ready=${a.ready ? 'yes' : 'no'}<br/>
              ${a.phoneMasked || 'no number yet'}
            </div>
            ${qrHtml}
            <div class="btns">
              ${a.ready ? '' : `<button type="button" data-act="reconnect" data-id="${a.id}">Reconnect / new QR</button>`}
              ${a.isDefault ? '' : `<button type="button" class="ghost" data-act="default" data-id="${a.id}">Set default</button>`}
              <button type="button" class="ghost" data-act="logout" data-id="${a.id}">Logout</button>
              <button type="button" class="danger" data-act="delete" data-id="${a.id}">Remove</button>
            </div>
          </article>`;
      })
    );
    box.innerHTML = cards.join('');
  }

  document.getElementById('wa-accounts').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const id = btn.dataset.id;
    const act = btn.dataset.act;
    try {
      if (act === 'reconnect') {
        await api(`/api/whatsapp/accounts/${id}/reconnect`, { method: 'POST', body: '{}' });
      } else if (act === 'default') {
        await api(`/api/whatsapp/accounts/${id}/default`, { method: 'POST', body: '{}' });
      } else if (act === 'logout') {
        if (!confirm('Logout this WhatsApp? You will need to scan QR again.')) return;
        await api(`/api/whatsapp/accounts/${id}/logout`, { method: 'POST', body: '{}' });
      } else if (act === 'delete') {
        if (!confirm('Remove this WhatsApp account completely?')) return;
        await api(`/api/whatsapp/accounts/${id}`, { method: 'DELETE' });
      }
      await refreshWhatsApp();
      await refreshStatus();
    } catch (err) {
      alert(err.message);
    }
  });

  document.getElementById('btn-wa-add').onclick = async () => {
    const label = document.getElementById('wa-label').value.trim() || 'WhatsApp';
    try {
      await api('/api/whatsapp/accounts', {
        method: 'POST',
        body: JSON.stringify({ label, setDefault: true }),
      });
      document.getElementById('wa-label').value = '';
      await refreshWhatsApp();
    } catch (err) {
      alert(err.message);
    }
  };
  document.getElementById('btn-wa-refresh').onclick = () => refreshWhatsApp().catch(alert);

  async function loadSettings() {
    const data = await api('/api/settings');
    const form = document.getElementById('settings-form');
    form.innerHTML = '';
    for (const s of data.settings || []) {
      const label = document.createElement('label');
      const title = document.createElement('strong');
      title.textContent = s.label || s.key;
      label.appendChild(title);
      if (s.description) {
        const d = document.createElement('span');
        d.className = 'desc';
        d.textContent = s.description;
        label.appendChild(d);
      }
      if (s.type === 'boolean') {
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = Boolean(s.value);
        input.dataset.key = s.key;
        input.dataset.type = 'boolean';
        label.appendChild(input);
      } else {
        const input = document.createElement('input');
        input.type = s.type === 'number' ? 'number' : 'text';
        input.value = s.value ?? '';
        input.dataset.key = s.key;
        input.dataset.type = s.type;
        label.appendChild(input);
      }
      form.appendChild(label);
    }
  }

  document.getElementById('btn-settings-save').onclick = async () => {
    const updates = {};
    document.querySelectorAll('#settings-form [data-key]').forEach((el) => {
      const key = el.dataset.key;
      if (el.type === 'checkbox') updates[key] = el.checked;
      else if (el.dataset.type === 'number') updates[key] = Number(el.value);
      else updates[key] = el.value;
    });
    const msg = document.getElementById('settings-msg');
    try {
      await api('/api/settings', { method: 'PUT', body: JSON.stringify(updates) });
      msg.hidden = false;
      msg.textContent = 'Settings saved.';
      msg.className = 'muted';
      await refreshStatus();
    } catch (err) {
      msg.hidden = false;
      msg.textContent = err.message;
      msg.className = 'error';
    }
  };

  document.getElementById('btn-refresh').onclick = () => refreshDashboard().catch(alert);
  document.getElementById('btn-sync').onclick = async () => {
    try {
      const r = await api('/api/campaign/sync', { method: 'POST', body: '{}' });
      alert(`Synced: ${r.customers} customers, +${r.inserted} new`);
      await refreshDashboard();
    } catch (e) {
      alert(e.message);
    }
  };
  document.getElementById('btn-queue').onclick = async () => {
    if (!confirm('Queue eligible sheet rows for sending?')) return;
    try {
      const r = await api('/api/campaign/queue', { method: 'POST', body: '{}' });
      alert(`Queued ${r.queued}, skipped ${r.skipped}`);
      await refreshDashboard();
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

  if (token()) {
    api('/api/portal/me').then(showApp).catch(showLogin);
  } else {
    showLogin();
  }
})();
