(() => {
  const TOKEN_KEY = 'tracksms_portal_token';
  let waPollTimer = null;

  const loginView = document.getElementById('login-view');
  const appView = document.getElementById('app-view');
  const pageTitles = {
    dashboard: 'Dashboard',
    whatsapp: 'WhatsApp',
    sms: 'SMS Gateway',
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
    } else if (name === 'sms') {
      refreshSmsGateways().catch(alert);
    } else if (name === 'settings') {
      loadSettings().catch(alert);
    } else if (name === 'templates') {
      loadTemplates().catch(alert);
    } else if (name === 'campaign') {
      refreshCampaign().catch(alert);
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

    const modeEl = document.getElementById('stat-channel-mode');
    if (modeEl) modeEl.textContent = s.sendChannelMode || 'whatsapp';
    const smsQ = document.getElementById('stat-sms-quota');
    if (smsQ && s.sms?.quota) {
      smsQ.textContent = `SMS today ${s.sms.quota.sent}/${s.sms.quota.limit} (rem ${s.sms.quota.remaining})`;
    } else if (smsQ) {
      smsQ.textContent = 'SMS today —';
    }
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

  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  let campaignTab = 'ready';
  let objOffset = 0;
  const OBJ_PAGE = 100;
  let campaignSearchTimer = null;

  function setCampaignTab(tab) {
    campaignTab = tab || 'ready';
    objOffset = 0;
    document.querySelectorAll('#campaign-tabs .seg').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === campaignTab);
    });
    const objPanel = document.getElementById('objects-panel');
    const custPanel = document.getElementById('customers-panel');
    if (campaignTab === 'customers' || campaignTab === 'sent') {
      hide(objPanel);
      show(custPanel);
    } else {
      show(objPanel);
      hide(custPanel);
    }
  }

  function copyText(text) {
    const v = String(text || '');
    if (!v) return;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(v).catch(() => {});
    } else {
      const ta = document.createElement('textarea');
      ta.value = v;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
  }

  function sheetStatusBadge(status) {
    if (status === 'open') return '<span class="badge-soft ok">open</span>';
    if (status === 'queued') return '<span class="badge-soft warn">queued</span>';
    if (status === 'sent') return '<span class="badge-soft ok">sent</span>';
    if (status === 'blocked') return '<span class="badge-soft bad">blocked</span>';
    return `<span class="badge-soft">${esc(status || '')}</span>`;
  }

  function matchesSearch(parts, q) {
    if (!q) return true;
    return parts.some((p) => String(p || '').toLowerCase().includes(q));
  }

  async function refreshSheet() {
    const q = (document.getElementById('campaign-search').value || '').trim();
    const statusParam =
      campaignTab === 'sent' ? '&status=sent' : '';
    const data = await api(
      `/api/campaign/sheet?limit=200&offset=0&q=${encodeURIComponent(q)}${statusParam}`
    );
    const body = document.getElementById('sheet-body');
    body.innerHTML = '';
    const rows = data.rows || [];
    if (!rows.length) {
      body.innerHTML =
        '<tr><td colspan="7" class="empty">No customer rows. Sync first, or clear search.</td></tr>';
      return;
    }
    for (const r of rows) {
      const phone = r.phone || r.phone_masked || '';
      const names = (r.object_names || '').split('|').filter(Boolean);
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td class="mono">${esc(phone)}</td>
        <td title="${esc(names.join(', '))}">${esc(names.slice(0, 3).join(', '))}${names.length > 3 ? ` +${names.length - 3}` : ''}</td>
        <td>${r.object_count}</td>
        <td>${sheetStatusBadge(r.status)}</td>
        <td>${esc(r.skip_reason || '—')}</td>
        <td>${esc(r.oldest_offline_at || '—')}</td>
        <td><div class="row-acts">
          <button type="button" class="btn btn-ghost btn-mini" data-copy="${esc(phone)}">Copy</button>
          <button type="button" class="btn btn-secondary btn-mini" data-manual-sheet="${r.id}" data-manual-phone="${esc(phone)}">Send</button>
        </div></td>`;
      body.appendChild(tr);
    }
    document.getElementById('campaign-tab-meta').textContent = q
      ? `${data.total || 0} customers match “${q}”`
      : `${data.total || rows.length} customers · one WhatsApp per phone when you Queue eligible`;
  }

  function statusBadge(status) {
    if (status === 'ready') return '<span class="badge-soft ok">ready</span>';
    if (status === 'invalid_phone') return '<span class="badge-soft bad">invalid phone</span>';
    if (status === 'no_phone') return '<span class="badge-soft warn">no phone</span>';
    return `<span class="badge-soft">${esc(status || '')}</span>`;
  }

  async function refreshObjects() {
    const filter =
      campaignTab === 'invalid'
        ? 'invalid'
        : campaignTab === 'all'
          ? 'all'
          : 'ready';
    const q = (document.getElementById('campaign-search').value || '').trim();
    const data = await api(
      `/api/campaign/objects?filter=${filter}&limit=${OBJ_PAGE}&offset=${objOffset}&q=${encodeURIComponent(q)}`
    );
    const body = document.getElementById('objects-body');
    const meta = document.getElementById('campaign-tab-meta');
    const by = data.byStatus || {};
    meta.textContent =
      `Ready ${by.ready || 0} · Invalid ${by.invalid_phone || 0} · No phone ${by.no_phone || 0}` +
      (q ? ` · ${data.total || 0} match “${q}”` : ` · ${data.total || 0} in this tab`);

    const rows = data.rows || [];

    body.innerHTML = '';
    if (!rows.length && !q) {
      body.innerHTML =
        '<tr><td colspan="8" class="empty">Object list empty. Press <strong>Sync now</strong> to load IMEI rows into TrackSMS DB.</td></tr>';
    } else if (!rows.length) {
      body.innerHTML =
        '<tr><td colspan="8" class="empty">No matches in full list for this search.</td></tr>';
    } else {
      for (const r of rows) {
        const phone = r.phone || '';
        const copyVal = phone || r.phone_raw || r.imei || '';
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td class="mono">${esc(r.imei || '')}</td>
          <td>${esc(r.name || '')}${r.plate && !(r.name || '').includes(r.plate) ? ` <span class="soft">(${esc(r.plate)})</span>` : ''}</td>
          <td class="mono">${esc(r.phone_raw || '(empty)')}</td>
          <td class="mono">${esc(phone || '—')}</td>
          <td>${esc(r.dt_server || '—')}</td>
          <td>${r.offline_hours != null ? r.offline_hours : '—'}</td>
          <td>${statusBadge(r.phone_status)}${r.skip_reason && r.phone_status !== 'ready' ? `<div class="soft">${esc(r.skip_reason)}</div>` : ''}</td>
          <td><div class="row-acts"><button type="button" class="btn btn-ghost btn-mini" data-copy="${esc(copyVal)}">Copy</button></div></td>`;
        body.appendChild(tr);
      }
    }

    const label = document.getElementById('obj-page-label');
    const from = data.total ? objOffset + 1 : 0;
    const to = Math.min(objOffset + OBJ_PAGE, data.total || 0);
    label.textContent = `${from}–${to} of ${data.total || 0}`;
    document.getElementById('btn-obj-prev').disabled = objOffset <= 0;
    document.getElementById('btn-obj-next').disabled = objOffset + OBJ_PAGE >= (data.total || 0);
  }

  async function refreshCampaign() {
    if (campaignTab === 'customers' || campaignTab === 'sent') {
      show(document.getElementById('customers-panel'));
      hide(document.getElementById('objects-panel'));
      await refreshSheet();
      document.getElementById('campaign-tab-meta').textContent =
        campaignTab === 'sent'
          ? 'Customers already marked sent this week (auto or manual).'
          : 'All customer sheet rows for this week.';
    } else {
      await refreshObjects();
    }
  }

  document.getElementById('campaign-tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg');
    if (!btn) return;
    setCampaignTab(btn.dataset.tab);
    refreshCampaign().catch(alert);
  });

  document.getElementById('campaign-search').addEventListener('input', () => {
    clearTimeout(campaignSearchTimer);
    campaignSearchTimer = setTimeout(() => {
      objOffset = 0;
      refreshCampaign().catch(() => {});
    }, 300);
  });

  document.getElementById('page-campaign').addEventListener('click', (e) => {
    const copyBtn = e.target.closest('[data-copy]');
    if (copyBtn) {
      copyText(copyBtn.getAttribute('data-copy'));
      copyBtn.textContent = 'Copied';
      setTimeout(() => {
        copyBtn.textContent = 'Copy';
      }, 900);
      return;
    }
    const sendBtn = e.target.closest('[data-manual-sheet]');
    if (sendBtn) {
      const phone = sendBtn.getAttribute('data-manual-phone') || '';
      document.getElementById('manual-phone').value = phone;
      document.getElementById('manual-live').checked = true;
      if (!confirm(`Send live WhatsApp to ${phone} now?\n(Works even if already sent this week.)`)) return;
      runManualSend({
        sheetId: Number(sendBtn.getAttribute('data-manual-sheet')),
        live: true,
      }).catch(alert);
    }
  });

  async function runManualSend({ sheetId, phone, live }) {
    const out = document.getElementById('manual-result');
    out.classList.remove('view-hidden');
    out.hidden = false;
    out.textContent = live ? 'Sending…' : 'Building preview…';
    try {
      const body = { live: Boolean(live) };
      if (sheetId) body.sheetId = sheetId;
      if (phone) body.phone = phone;
      const data = await api('/api/campaign/manual-send', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      out.dir = data.lang === 'ur' ? 'rtl' : 'ltr';
      out.textContent =
        (data.mode === 'live' ? `SENT (${data.template})\n\n` : `PREVIEW (${data.template})\n\n`) +
        (data.text || '');
      if (data.mode === 'live') await refreshCampaign().catch(() => {});
      return data;
    } catch (err) {
      out.dir = 'ltr';
      out.textContent = err.message;
      throw err;
    }
  }

  document.getElementById('btn-manual-preview').onclick = () => {
    const phone = document.getElementById('manual-phone').value.trim();
    if (!phone) return alert('Enter phone number');
    runManualSend({ phone, live: false }).catch(() => {});
  };
  document.getElementById('btn-manual-send').onclick = () => {
    const phone = document.getElementById('manual-phone').value.trim();
    if (!phone) return alert('Enter phone number');
    if (!document.getElementById('manual-live').checked) {
      return alert('Check “Live WhatsApp” to send for real, or use Preview first.');
    }
    if (!confirm(`Send live WhatsApp to ${phone} now? (Allowed even if already sent this week.)`)) return;
    runManualSend({ phone, live: true }).catch(alert);
  };

  document.getElementById('btn-obj-prev').onclick = () => {
    objOffset = Math.max(0, objOffset - OBJ_PAGE);
    refreshObjects().catch(alert);
  };
  document.getElementById('btn-obj-next').onclick = () => {
    objOffset += OBJ_PAGE;
    refreshObjects().catch(alert);
  };

  function openCampaign(tab) {
    setCampaignTab(tab || 'ready');
    showPage('campaign');
  }

  document.getElementById('goto-sms-ready').onclick = () => openCampaign('ready');
  document.getElementById('goto-offline-all').onclick = () => openCampaign('all');

  let msgStatusFilter = '';
  let msgChannelFilter = '';

  async function refreshMessages() {
    const q =
      (msgStatusFilter ? `&status=${encodeURIComponent(msgStatusFilter)}` : '') +
      (msgChannelFilter ? `&channel=${encodeURIComponent(msgChannelFilter)}` : '');
    const data = await api(`/api/messages?limit=100${q}`);
    const body = document.getElementById('msg-body');
    const meta = document.getElementById('msg-list-meta');
    body.innerHTML = '';
    if (meta) {
      meta.textContent = `${data.total || 0} messages` +
        (msgStatusFilter ? ` · status ${msgStatusFilter}` : '') +
        (msgChannelFilter ? ` · channel ${msgChannelFilter}` : '');
    }
    if (!(data.rows || []).length) {
      body.innerHTML = '<tr><td colspan="7" class="empty">No messages for this filter.</td></tr>';
      return;
    }
    for (const r of data.rows || []) {
      const tr = document.createElement('tr');
      const when = r.status === 'sent' ? r.sent_at || r.created_at : r.created_at;
      const ch =
        (r.channel || '—') +
        (r.fallback_from ? ` <span class="badge-soft">via ${esc(r.fallback_from)}</span>` : '');
      tr.innerHTML = `
        <td>${r.id}</td>
        <td class="mono">${esc(r.phone || '')}</td>
        <td>${sheetStatusBadge(r.status)}${r.dry_run ? ' <span class="badge-soft warn">dry</span>' : ''}</td>
        <td>${ch}</td>
        <td>${esc((r.object_names || '').toString().split('|').slice(0, 2).join(', '))}</td>
        <td>${esc(r.error_reason || r.channel_error || '—')}</td>
        <td>${esc(when || '')}</td>`;
      body.appendChild(tr);
    }
  }

  document.getElementById('msg-status-tabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-msg-status]');
    if (!btn) return;
    msgStatusFilter = btn.getAttribute('data-msg-status') || '';
    document.querySelectorAll('#msg-status-tabs .seg').forEach((b) => {
      b.classList.toggle('active', b === btn);
    });
    refreshMessages().catch(alert);
  });

  document.getElementById('msg-channel-tabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-msg-channel]');
    if (!btn) return;
    msgChannelFilter = btn.getAttribute('data-msg-channel') || '';
    document.querySelectorAll('#msg-channel-tabs .seg').forEach((b) => {
      b.classList.toggle('active', b === btn);
    });
    refreshMessages().catch(alert);
  });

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
        let qrHtml = `<div class="qr">State: ${esc(a.state)}</div>`;
        if (a.ready) {
          qrHtml = `<div class="qr ok-box">Connected<br/><strong>${esc(a.pushName || '')}</strong><br/>${esc(a.phone || a.phoneMasked || '')}</div>`;
        } else if (a.restoring || (a.hasStoredSession && !a.hasQr)) {
          qrHtml = `<div class="qr restore-box">Restoring saved session…<br/><span class="soft">Usually 30–90 seconds after restart.<br/>No new QR needed if link is still valid.</span><br/><em>${esc(a.state)}</em></div>`;
        } else if (!a.ready) {
          try {
            const q = await api(`/api/whatsapp/accounts/${a.id}/qr`);
            if (q.qr) qrHtml = `<div class="qr"><img alt="QR" src="${q.qr}" /></div>`;
            else qrHtml = `<div class="qr">Waiting for QR…<br/>(${esc(a.state)})</div>`;
          } catch (_) {
            qrHtml = `<div class="qr">Waiting for QR…<br/>(${esc(a.state)})</div>`;
          }
        }
        return `
          <article class="wa-card" data-id="${a.id}">
            <h4>${esc(a.label)}${a.isDefault ? ' · default' : ''}</h4>
            <div class="meta">
              ${esc(a.state)} · ${a.ready ? 'ready' : a.restoring ? 'restoring' : 'not ready'}<br/>
              ${esc(a.phone || a.phoneMasked || 'number pending')}
              ${a.hasStoredSession ? '<br/><span class="soft">Saved session on disk</span>' : ''}
            </div>
            ${qrHtml}
            <div class="btns">
              ${a.ready ? '' : `<button type="button" class="btn btn-secondary" data-act="reconnect" data-id="${a.id}">${a.hasStoredSession ? 'Retry restore' : 'New QR'}</button>`}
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

  async function refreshSmsGateways() {
    const data = await api('/api/sms/gateways');
    const box = document.getElementById('sms-gateway-list');
    const circuit = document.getElementById('sms-circuit-msg');
    if (circuit) {
      circuit.textContent = data.circuit?.paused
        ? `SMS circuit OPEN (${data.circuit.reason || 'paused'}) — reset from API or fix gateways.`
        : `Global SMS today: ${data.globalQuota?.sent ?? 0}/${data.globalQuota?.limit ?? '—'}`;
    }
    const rows = data.gateways || [];
    if (!rows.length) {
      box.innerHTML = '<p class="empty">No gateways yet. Add one below (Android SMS Gateway local server).</p>';
      return;
    }
    box.innerHTML = rows
      .map(
        (g) => `<article class="wa-card">
        <strong>${esc(g.name)}</strong>
        <p class="mono">${esc(g.base_url)}</p>
        <p class="hint">Sent today ${g.sentToday}/${g.daily_limit} · rem ${g.remainingToday}
          · health ${g.last_health_ok ? 'ok' : '—'} ${g.last_error ? '· ' + esc(g.last_error) : ''}</p>
        <div class="btns">
          <button type="button" class="btn btn-ghost" data-sms-act="test" data-id="${g.id}">Test connection</button>
          <button type="button" class="btn btn-secondary" data-sms-act="edit" data-id="${g.id}">Edit</button>
          <button type="button" class="btn btn-danger" data-sms-act="delete" data-id="${g.id}">Remove</button>
        </div>
      </article>`
      )
      .join('');
  }

  document.getElementById('sms-gateway-list')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-sms-act]');
    if (!btn) return;
    const id = btn.dataset.id;
    try {
      if (btn.dataset.smsAct === 'test') {
        const r = await api(`/api/sms/gateways/${id}/test`, { method: 'POST', body: '{}' });
        alert(r.ok ? 'Connection OK' : `Failed: ${r.health?.errorText || 'error'}`);
        await refreshSmsGateways();
      } else if (btn.dataset.smsAct === 'edit') {
        const data = await api('/api/sms/gateways');
        const g = (data.gateways || []).find((x) => String(x.id) === String(id));
        if (!g) return;
        document.getElementById('sms-gw-id').value = g.id;
        document.getElementById('sms-gw-name').value = g.name || '';
        document.getElementById('sms-gw-url').value = g.base_url || '';
        document.getElementById('sms-gw-user').value = g.username || '';
        document.getElementById('sms-gw-pass').value = '';
        document.getElementById('sms-gw-sim').value = g.sim_slot || '';
        document.getElementById('sms-gw-limit').value = g.daily_limit || 300;
        document.getElementById('sms-gw-format').value = g.payload_format || 'textMessage';
        document.getElementById('sms-gw-enabled').checked = Boolean(g.enabled);
        document.getElementById('sms-test-gw').value = g.id;
      } else if (btn.dataset.smsAct === 'delete') {
        if (!confirm('Remove this SMS gateway?')) return;
        await api(`/api/sms/gateways/${id}`, { method: 'DELETE' });
        await refreshSmsGateways();
      }
    } catch (err) {
      alert(err.message);
    }
  });

  document.getElementById('sms-gw-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('sms-gw-id').value;
    const body = {
      name: document.getElementById('sms-gw-name').value.trim(),
      base_url: document.getElementById('sms-gw-url').value.trim(),
      username: document.getElementById('sms-gw-user').value,
      password: document.getElementById('sms-gw-pass').value,
      sim_slot: document.getElementById('sms-gw-sim').value
        ? Number(document.getElementById('sms-gw-sim').value)
        : null,
      daily_limit: Number(document.getElementById('sms-gw-limit').value) || 300,
      payload_format: document.getElementById('sms-gw-format').value,
      enabled: document.getElementById('sms-gw-enabled').checked,
    };
    try {
      if (id) {
        await api(`/api/sms/gateways/${id}`, { method: 'PUT', body: JSON.stringify(body) });
      } else {
        await api('/api/sms/gateways', { method: 'POST', body: JSON.stringify(body) });
      }
      document.getElementById('btn-sms-gw-reset').click();
      await refreshSmsGateways();
    } catch (err) {
      alert(err.message);
    }
  });

  document.getElementById('btn-sms-gw-reset')?.addEventListener('click', () => {
    document.getElementById('sms-gw-id').value = '';
    document.getElementById('sms-gw-form').reset();
    document.getElementById('sms-gw-enabled').checked = true;
  });

  document.getElementById('btn-sms-refresh')?.addEventListener('click', () =>
    refreshSmsGateways().catch(alert)
  );

  document.getElementById('sms-test-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('sms-test-gw').value;
    try {
      const r = await api(`/api/sms/gateways/${id}/test-sms`, {
        method: 'POST',
        body: JSON.stringify({
          phone: document.getElementById('sms-test-phone').value,
          text: document.getElementById('sms-test-text').value,
        }),
      });
      alert(r.ok ? `OK ${r.dryRun ? '(dry-run)' : ''}` : JSON.stringify(r.result || r));
    } catch (err) {
      alert(err.message);
    }
  });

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
    await loadPresets().catch(() => {});
  }

  async function loadPresets() {
    const box = document.getElementById('preset-list');
    if (!box) return;
    const data = await api('/api/settings/presets');
    const rows = data.presets || [];
    box.innerHTML = rows
      .map((p) => {
        const w = p.settings || {};
        return `<article class="preset-card" data-id="${esc(p.id)}">
          <strong>${esc(p.label)}</strong>
          <p class="hint">${esc(p.note || '')}</p>
          <p class="preset-meta mono">
            day1–4: ${w.warmup_day1}/${w.warmup_day2}/${w.warmup_day3}/${w.warmup_day4}
            · delay ${w.min_delay_sec}–${w.max_delay_sec}s
            · hard ${w.daily_limit}/WA
          </p>
          <button type="button" class="btn btn-secondary" data-act="apply-preset">Apply</button>
        </article>`;
      })
      .join('');
  }

  document.getElementById('preset-list')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act="apply-preset"]');
    if (!btn) return;
    const card = btn.closest('.preset-card');
    const id = card?.dataset.id;
    if (!id) return;
    if (!confirm(`Apply preset “${id}”? This overwrites delay/warmup/daily limit fields.`)) return;
    const msg = document.getElementById('preset-msg');
    try {
      const r = await api(`/api/settings/presets/${encodeURIComponent(id)}`, {
        method: 'POST',
        body: '{}',
      });
      msg.className = 'hint';
      msg.textContent = `Applied ${r.label || id}. Review Messaging rules, then Save is not needed (already stored).`;
      show(msg);
      await loadSettings();
    } catch (err) {
      msg.className = 'form-error';
      msg.textContent = err.message;
      show(msg);
    }
  });

  let templateLang = 'ur';
  let templateChannel = 'whatsapp';

  document.getElementById('tpl-channel-tabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tpl-channel]');
    if (!btn) return;
    templateChannel = btn.dataset.tplChannel || 'whatsapp';
    document.querySelectorAll('#tpl-channel-tabs .seg').forEach((b) => {
      b.classList.toggle('active', b === btn);
    });
    loadTemplates().catch(alert);
  });

  async function loadTemplates() {
    const q = templateChannel === 'sms' ? '?channel=sms' : '';
    const data = await api(`/api/templates${q}`);
    const box = document.getElementById('templates-list');
    const modeHint = document.getElementById('tpl-mode-hint');
    templateLang = data.lang || 'ur';
    document.querySelectorAll('#lang-switch .seg').forEach((b) => {
      b.classList.toggle('active', b.dataset.lang === templateLang);
    });
    const rows =
      templateChannel === 'sms'
        ? data.templates || []
        : (data.templates || []).filter((t) => t.lang === templateLang);
    if (modeHint) {
      modeHint.className = 'tpl-mode' + (data.mode === 'rotate' ? ' warn' : '');
      modeHint.textContent = data.hint || '';
    }
    if (!rows.length) {
      box.innerHTML = '<p class="empty">No templates for this language yet.</p>';
      return;
    }
    const activeIds = rows.filter((t) => t.active).map((t) => t.id);
    const rtl = templateLang === 'ur';
    box.innerHTML = rows
      .map((t) => {
        const only = t.active && activeIds.length === 1;
        const used =
          t.usedCount > 0
            ? `Used ${t.usedCount}× · last ${t.lastUsedAt || '—'}`
            : 'Not used in queue yet';
        return `
      <article class="tpl-card${only ? ' is-only-active' : ''}" data-id="${t.id}">
        <div class="tpl-head">
          <input class="tpl-name" data-field="name" value="${esc(t.name)}" />
          <label class="tpl-active"><input type="checkbox" data-field="active" ${t.active ? 'checked' : ''}/> Active</label>
          <label class="tpl-weight">Weight <input type="number" min="1" max="100" data-field="weight" value="${Number(t.weight) || 1}"/></label>
          ${only ? '<span class="badge-soft ok">only active</span>' : t.active ? '<span class="badge-soft">in rotate</span>' : ''}
        </div>
        <p class="tpl-meta">${esc(used)}</p>
        <textarea data-field="body" rows="10" dir="${rtl ? 'rtl' : 'ltr'}">${esc(t.body)}</textarea>
        <pre class="tpl-preview" data-preview dir="${rtl ? 'rtl' : 'ltr'}">Preview…</pre>
        <div class="btns">
          <button type="button" class="btn btn-ghost" data-act="preview">Preview</button>
          <button type="button" class="btn btn-primary" data-act="save">Save</button>
          <button type="button" class="btn btn-secondary" data-act="exclusive">Use only this</button>
        </div>
      </article>`;
      })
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
        body: JSON.stringify({ body, lang: templateLang }),
      });
      prev.dir = r.lang === 'ur' ? 'rtl' : 'ltr';
      prev.textContent = r.preview;
    } catch (e) {
      prev.textContent = e.message;
    }
  }

  document.getElementById('lang-switch').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-lang]');
    if (!btn) return;
    try {
      await api('/api/templates/lang', {
        method: 'POST',
        body: JSON.stringify({ lang: btn.dataset.lang }),
      });
      await loadTemplates();
    } catch (err) {
      alert(err.message);
    }
  });

  document.getElementById('btn-tpl-rotate').onclick = async () => {
    try {
      await api('/api/templates/rotate-all', { method: 'POST', body: '{}' });
      await loadTemplates();
    } catch (err) {
      alert(err.message);
    }
  };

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
    if (btn.dataset.act === 'exclusive') {
      if (!confirm('Make this the only active template? Others will be turned off.')) return;
      try {
        await api(`/api/templates/${id}/exclusive`, { method: 'POST', body: '{}' });
        await loadTemplates();
      } catch (err) {
        alert(err.message);
      }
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
        await previewCard(card);
        const note = document.createElement('span');
        note.className = 'badge-soft ok';
        note.textContent = 'Saved';
        btn.replaceWith(note);
        setTimeout(() => loadTemplates().catch(alert), 600);
      } catch (err) {
        alert(err.message || 'Save failed');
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

  document.getElementById('btn-flash-synced').onclick = async () => {
    const ok1 = confirm(
      'Flash synced campaign data?\n\n' +
        'WILL DELETE:\n' +
        '• Offline / SMS-ready sync snapshot\n' +
        '• Customer sheet for this week\n' +
        '• Pending / failed / cancelled queue messages\n\n' +
        'WILL KEEP:\n' +
        '• Sent SMS logs\n' +
        '• Who was messaged (no re-SMS this week)\n' +
        '• Settings, templates, WhatsApp, opt-outs\n\n' +
        'Worker will stay Stopped. Then use Sync now for fresh data.'
    );
    if (!ok1) return;
    const typed = prompt('Type RESET to confirm flash:');
    if (String(typed || '').trim().toUpperCase() !== 'RESET') {
      alert('Cancelled — you must type RESET.');
      return;
    }
    const msg = document.getElementById('flash-msg');
    try {
      const r = await api('/api/settings/clear-synced-data', {
        method: 'POST',
        body: JSON.stringify({ confirm: 'RESET' }),
      });
      msg.className = 'hint';
      msg.textContent =
        `Flashed: ${r.deleted?.offlineObjects || 0} objects, ${r.deleted?.sheetRows || 0} sheet rows, ` +
        `${r.deleted?.queueMessages || 0} unfinished messages. Kept ${r.kept?.sentMessages || 0} sent logs. ` +
        'Worker paused — click Sync now when ready.';
      show(msg);
      await refreshStatus();
      await refreshDashboard().catch(() => {});
    } catch (err) {
      msg.className = 'form-error';
      msg.textContent = err.message;
      show(msg);
    }
  };

  document.getElementById('btn-refresh').onclick = () => {
    const active = document.querySelector('.nav-item.active')?.dataset.page || 'dashboard';
    showPage(active);
  };
  async function syncSheet() {
    const r = await api('/api/campaign/sync', { method: 'POST', body: '{}' });
    alert(
      `Synced: ${r.objects} SMS-ready · ${r.customers} customers · ` +
        `+${r.inserted} new / ${r.updated} updated / ${r.unchanged || 0} unchanged` +
        (r.invalidPhones ? ` · ${r.invalidPhones} invalid phones` : '')
    );
    await refreshDashboard();
    if (document.querySelector('.nav-item.active')?.dataset.page === 'campaign') {
      await refreshCampaign().catch(() => {});
    }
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
    const r = await api('/api/queue/resume', { method: 'POST', body: '{}' });
    if (r.clearedDryRun) {
      alert(`Started. Cleared dry-run on ${r.clearedDryRun} pending messages for LIVE send.`);
    }
    await refreshStatus();
  };

  document.getElementById('btn-prepare-live')?.addEventListener('click', async () => {
    try {
      const r = await api('/api/queue/prepare-live', { method: 'POST', body: '{}' });
      alert(`Prepared LIVE: cleared dry-run on ${r.clearedDryRun || 0} pending rows. Keep worker Stopped until you are ready, then Start sending.`);
      await refreshDashboard();
    } catch (e) {
      alert(e.message);
    }
  });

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
  // Boot: never show both views
  hide(appView);
  if (token()) {
    api('/api/portal/me').then(showApp).catch(showLogin);
  } else {
    showLogin();
  }
})();
