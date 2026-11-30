(() => {
  const TOKEN_KEY = 'tracksms_portal_token';
  let waPollTimer = null;

  const loginView = document.getElementById('login-view');
  const appView = document.getElementById('app-view');
  const pageTitles = {
    dashboard: 'Dashboard',
    whatsapp: 'WhatsApp',
    campaign: 'Campaign',
    templates: 'Templates',
    settings: 'Settings',
  };

  function token() {
    return localStorage.getItem(TOKEN_KEY) || '';
  }

  function hide(el) {
    el.classList.add('view-hidden');
    el.hidden = true;
  }
  function show(el) {
    el.classList.remove('view-hidden');
    el.hidden = false;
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
    document.body.classList.remove('is-app');
    show(loginView);
    hide(appView);
  }

  function showApp() {
    document.body.classList.add('is-app');
    hide(loginView);
    show(appView);
    showPage('dashboard');
  }

  function setDot(id, state) {
    const el = document.getElementById(id);
    if (!el) return;
    el.className = 'dot ' + (state || '');
  }

  function showPage(name) {
    document.querySelectorAll('.page').forEach((p) => {
      if (p.id === `page-${name}`) show(p);
      else hide(p);
    });
    document.querySelectorAll('.nav-item').forEach((t) => {
      t.classList.toggle('active', t.dataset.page === name);
    });
    document.getElementById('page-title').textContent = pageTitles[name] || name;

    stopWaPoll();
    if (name === 'whatsapp') {
      refreshWhatsApp().catch(alert);
      waPollTimer = setInterval(() => refreshWhatsApp().catch(() => {}), 3000);
    } else if (name === 'settings') {
      loadSettings().catch(alert);
    } else if (name === 'templates') {
      loadTemplates().catch(alert);
    } else if (name === 'campaign') {
      refreshSheet().catch(alert);
    } else {
      refreshDashboard().catch(alert);
    }
  }

  function stopWaPoll() {
    if (waPollTimer) {
      clearInterval(waPollTimer);
      waPollTimer = null;
    }
  }

  document.getElementById('nav-tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.nav-item');
    if (!btn) return;
    showPage(btn.dataset.page);
  });

  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = document.getElementById('login-error');
    hide(err);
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
      show(err);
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
      `${s.dayKey} · ${s.timezone} · send window ${s.sendingWindow.startHour}:00–${s.sendingWindow.endHour}:00` +
      (s.sendingWindow.openNow ? ' · open' : ' · closed');

    document.getElementById('stat-sent').textContent = s.quota.sent;
    document.getElementById('stat-quota').textContent =
      `of ${s.quota.limit} · warmup day ${s.quota.warmupDay}`;
    document.getElementById('stat-pending').textContent = s.queue.pending || 0;
    document.getElementById('stat-sheet').textContent = s.sheet.open || 0;
    document.getElementById('stat-worker').textContent = s.worker.paused
      ? 'Paused'
      : s.worker.running
        ? 'Running'
        : 'Stopped';

    const sendState = document.getElementById('send-state');
    if (sendState) {
      sendState.textContent = s.worker.paused
        ? `Sending STOPPED${s.worker.pause_reason ? ` (${s.worker.pause_reason})` : ''}. Queue will wait.`
        : 'Sending STARTED — worker will process queue in the send window.';
    }

    const appDb = s.databases?.app || {};
    const gpsDb = s.databases?.gps || {};
    document.getElementById('stat-app-db').textContent = appDb.ok ? 'Connected' : 'Down';
    document.getElementById('stat-app-db-meta').textContent =
      `${appDb.name || ''} @ ${appDb.host || ''} · ${appDb.latencyMs ?? '—'}ms`;
    document.getElementById('stat-gps-db').textContent = gpsDb.lastSyncAt
      ? 'Idle (cached)'
      : 'Not synced';
    document.getElementById('stat-gps-db-meta').textContent = gpsDb.lastSyncAt
      ? `${gpsDb.name || ''} @ ${gpsDb.host || ''} · last sync ${gpsDb.lastSyncAt}`
      : `${gpsDb.note || 'Press Sync to read gs DB'} · ${gpsDb.name || ''} @ ${gpsDb.host || ''}`;
    document.getElementById('stat-gps-objects').textContent =
      gpsDb.objects != null ? gpsDb.objects : '—';
    document.getElementById('stat-gps-offline').textContent =
      gpsDb.offlineApprox != null ? gpsDb.offlineApprox : '—';
    document.getElementById('stat-offline-hours').textContent =
      `≥ ${gpsDb.offlineHours || s.offlineHours || 48}h · from last sync`;
    const smsReady = document.getElementById('stat-gps-sms-ready');
    if (smsReady) {
      smsReady.textContent =
        gpsDb.offlineSmsReady != null ? gpsDb.offlineSmsReady : '—';
    }
    const invalidEl = document.getElementById('stat-gps-invalid');
    if (invalidEl) {
      invalidEl.textContent =
        gpsDb.invalidPhones != null
          ? `${gpsDb.invalidPhones} invalid phones skipped · Transport model`
          : 'valid phone in Transport model';
    }

    setDot('dot-app', appDb.ok ? 'ok' : 'bad');
    setDot('dot-gps', gpsDb.lastSyncAt ? 'ok' : 'warn');
    document.getElementById('lbl-app').textContent = appDb.ok ? 'App DB ok' : 'App DB down';
    document.getElementById('lbl-gps').textContent = gpsDb.lastSyncAt
      ? 'GPS cached'
      : 'GPS not synced';

    const quotaSub = document.getElementById('stat-quota');
    if (quotaSub && s.quota) {
      if (s.quota.mode === 'per_whatsapp') {
        quotaSub.textContent =
          `of ${s.quota.limit} total (${s.quota.perAccountLimit}/WA · ${s.quota.accounts?.length || 0} numbers)`;
      } else {
        quotaSub.textContent = `of ${s.quota.limit} · warmup day ${s.quota.warmupDay}`;
      }
    }

    const readyCount = s.whatsapp?.readyCount || 0;
    setDot('dot-wa', readyCount ? 'ok' : s.whatsapp?.hasQr ? 'warn' : 'bad');
    document.getElementById('lbl-wa').textContent = readyCount
      ? `${readyCount} WhatsApp ready`
      : 'WhatsApp offline';

    const dry = document.getElementById('dry-badge');
    dry.textContent = s.dryRun ? 'DRY RUN' : 'LIVE';
    dry.className = 'chip' + (s.dryRun ? '' : ' ok');

    const week = document.getElementById('week-label');
    if (week) week.textContent = s.weekKey || '';
    return s;
  }

  async function refreshSheet() {
    const data = await api('/api/campaign/sheet?limit=100');
    const body = document.getElementById('sheet-body');
    body.innerHTML = '';
    if (!(data.rows || []).length) {
      body.innerHTML = '<tr><td colspan="6" class="empty">No sheet rows yet. Sync from Dashboard.</td></tr>';
      return;
    }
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
    const data = await api('/api/messages?limit=40');
    const body = document.getElementById('msg-body');
    body.innerHTML = '';
    if (!(data.rows || []).length) {
      body.innerHTML = '<tr><td colspan="6" class="empty">No messages queued yet.</td></tr>';
      return;
    }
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
    await refreshMessages();
  }

  async function refreshWhatsApp() {
    const data = await api('/api/whatsapp/accounts');
    const box = document.getElementById('wa-accounts');
    const accounts = data.accounts || [];
    if (!accounts.length) {
      box.innerHTML =
        '<p class="empty">No WhatsApp linked yet. Enter a label and click Connect new, then scan the QR with your phone.</p>';
      return;
    }

    const cards = await Promise.all(
      accounts.map(async (a) => {
        let qrHtml = `<div class="qr">State: ${a.state}</div>`;
        if (!a.ready) {
          try {
            const q = await api(`/api/whatsapp/accounts/${a.id}/qr`);
            if (q.qr) qrHtml = `<div class="qr"><img alt="QR" src="${q.qr}" /></div>`;
          } catch (_) {
            qrHtml = `<div class="qr">Waiting for QR…<br/>(${a.state})</div>`;
          }
        } else {
          qrHtml = `<div class="qr">Connected<br/><strong>${a.pushName || ''}</strong><br/>${a.phoneMasked || a.phone || ''}</div>`;
        }
        return `
          <article class="wa-card" data-id="${a.id}">
            <h4>${a.label}${a.isDefault ? ' · default' : ''}</h4>
            <div class="meta">
              ${a.state} · ${a.ready ? 'ready' : 'not ready'}<br/>
              ${a.phoneMasked || 'number pending'}
            </div>
            ${qrHtml}
            <div class="btns">
              ${a.ready ? '' : `<button type="button" class="btn btn-secondary" data-act="reconnect" data-id="${a.id}">New QR</button>`}
              ${a.isDefault ? '' : `<button type="button" class="btn btn-ghost" data-act="default" data-id="${a.id}">Set default</button>`}
              <button type="button" class="btn btn-ghost" data-act="logout" data-id="${a.id}">Logout</button>
              <button type="button" class="btn btn-danger" data-act="delete" data-id="${a.id}">Remove</button>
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

  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  async function loadTemplates() {
    const data = await api('/api/templates');
    const box = document.getElementById('templates-list');
    const rows = data.templates || [];
    if (!rows.length) {
      box.innerHTML = '<p class="empty">No templates yet.</p>';
      return;
    }
    box.innerHTML = rows
      .map(
        (t) => `
      <article class="tpl-card" data-id="${t.id}">
        <div class="tpl-head">
          <input class="tpl-name" data-field="name" value="${esc(t.name)}" />
          <label class="tpl-active"><input type="checkbox" data-field="active" ${t.active ? 'checked' : ''}/> Active</label>
          <label class="tpl-weight">Weight <input type="number" min="1" max="100" data-field="weight" value="${Number(t.weight) || 1}"/></label>
        </div>
        <textarea data-field="body" rows="4">${esc(t.body)}</textarea>
        <pre class="tpl-preview" data-preview>Preview…</pre>
        <div class="btns">
          <button type="button" class="btn btn-ghost" data-act="preview">Preview</button>
          <button type="button" class="btn btn-primary" data-act="save">Save</button>
        </div>
      </article>`
      )
      .join('');

    for (const card of box.querySelectorAll('.tpl-card')) {
      previewCard(card).catch(() => {});
    }
  }

  async function previewCard(card) {
    const body = card.querySelector('[data-field="body"]').value;
    const prev = card.querySelector('[data-preview]');
    try {
      const r = await api('/api/templates/preview', {
        method: 'POST',
        body: JSON.stringify({ body }),
      });
      prev.textContent = r.preview;
    } catch (e) {
      prev.textContent = e.message;
    }
  }

  document.getElementById('templates-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const card = btn.closest('.tpl-card');
    if (!card) return;
    const id = card.dataset.id;
    if (btn.dataset.act === 'preview') {
      await previewCard(card);
      return;
    }
    if (btn.dataset.act === 'save') {
      try {
        await api(`/api/templates/${id}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: card.querySelector('[data-field="name"]').value.trim(),
            body: card.querySelector('[data-field="body"]').value,
            active: card.querySelector('[data-field="active"]').checked,
            weight: Number(card.querySelector('[data-field="weight"]').value) || 1,
          }),
        });
        alert('Template saved.');
        await previewCard(card);
      } catch (err) {
        alert(err.message);
      }
    }
  });

  document.getElementById('btn-tpl-refresh').onclick = () =>
    loadTemplates().catch(alert);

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
      msg.textContent = 'Settings saved.';
      msg.className = 'hint';
      show(msg);
      await refreshStatus();
    } catch (err) {
      msg.textContent = err.message;
      msg.className = 'form-error';
      show(msg);
    }
  };

  document.getElementById('btn-refresh').onclick = () => {
    const active = document.querySelector('.nav-item.active')?.dataset.page || 'dashboard';
    showPage(active);
  };
  async function syncSheet() {
    const r = await api('/api/campaign/sync', { method: 'POST', body: '{}' });
    alert(`Synced: ${r.customers} customers, +${r.inserted} new / ${r.updated} updated`);
    await refreshDashboard();
    await refreshSheet().catch(() => {});
  }

  document.getElementById('btn-sync').onclick = () => syncSheet().catch((e) => alert(e.message));
  const btnSyncCampaign = document.getElementById('btn-sync-campaign');
  if (btnSyncCampaign) {
    btnSyncCampaign.onclick = () => syncSheet().catch((e) => alert(e.message));
  }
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
    await api('/api/queue/pause', { method: 'POST', body: JSON.stringify({ reason: 'manual_stop' }) });
    await refreshStatus();
  };
  document.getElementById('btn-resume').onclick = async () => {
    if (!confirm('Start sending queued messages now (within send window / limits)?')) return;
    await api('/api/queue/resume', { method: 'POST', body: '{}' });
    await refreshStatus();
  };

  document.getElementById('test-send-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const out = document.getElementById('test-send-result');
    hide(out);
    try {
      const data = await api('/api/whatsapp/test-send', {
        method: 'POST',
        body: JSON.stringify({
          number: document.getElementById('test-number').value,
          text: document.getElementById('test-text').value,
          live: document.getElementById('test-live').checked,
        }),
      });
      out.textContent =
        data.mode === 'live'
          ? `Live WhatsApp sent to ${data.phone}`
          : `Simulated only (${data.phone}). Check “Send live WhatsApp” for a real test.`;
      out.className = 'hint';
      show(out);
    } catch (err) {
      out.textContent = err.message;
      out.className = 'form-error';
      show(out);
    }
  });
  document.getElementById('btn-preview').onclick = async () => {
    const box = document.getElementById('preview-box');
    box.textContent = 'Loading…';
    show(box);
    try {
      const data = await api('/api/campaign/preview');
      box.textContent = JSON.stringify(data, null, 2);
    } catch (e) {
      box.textContent = e.message;
    }
  };

  // Boot: never show both views
  hide(appView);
  if (token()) {
    api('/api/portal/me').then(showApp).catch(showLogin);
  } else {
    showLogin();
  }
})();
