/**
 * app.js — Dashboard SPA Logic
 *
 * Security notes:
 * - ALL user-provided data inserted into DOM uses textContent (never innerHTML).
 * - document.createElement + setAttribute used for building DOM nodes.
 * - CSRF token fetched from server on login and sent in X-CSRF-Token header for all state-changing requests.
 * - Session cookie is HttpOnly — never accessed by JS.
 * - No eval(), no dynamic script loading.
 */

'use strict';

// ── State ─────────────────────────────────────────────────────────────────────
let csrfToken = '';
let currentSection = 'overview';
let allContacts = [];
let contactModalId = null;
let campaignPollInterval = null;

// ── API Helper ────────────────────────────────────────────────────────────────
async function api(method, path, body) {
  const opts = {
    method,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
  };
  if (method !== 'GET' && csrfToken) {
    opts.headers['X-CSRF-Token'] = csrfToken;
  }
  if (body !== undefined) opts.body = JSON.stringify(body);
  const res = await fetch(path, opts);
  if (res.status === 401) { showLogin(); return null; }
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}

// ── Toast Notifications ────────────────────────────────────────────────────────
function toast(msg, type = 'success') {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  const icon = document.createElement('span');
  icon.textContent = type === 'success' ? '✅' : '❌';
  const text = document.createElement('span');
  text.textContent = msg;
  el.appendChild(icon);
  el.appendChild(text);
  container.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

// ── Modal Helpers ─────────────────────────────────────────────────────────────
function openModal(id) {
  document.getElementById(id).classList.add('open');
}
function closeModal(id) {
  document.getElementById(id).classList.remove('open');
}

// Close modals on overlay click
document.querySelectorAll('.modal-overlay').forEach(overlay => {
  overlay.addEventListener('click', e => {
    if (e.target === overlay) overlay.classList.remove('open');
  });
});

// ── Navigation ─────────────────────────────────────────────────────────────────
const sectionMeta = {
  overview: { title: 'Overview',        subtitle: 'Live system status' },
  campaign: { title: 'Bulk Campaign',   subtitle: 'Send messages to multiple contacts' },
  contacts: { title: 'Contacts',        subtitle: 'Manage all conversations' },
  personas: { title: 'AI Personas',     subtitle: 'Customize the bot\'s personality' },
  product:  { title: 'Product Info',    subtitle: 'Knowledge base for the AI' },
  settings: { title: 'Settings',        subtitle: 'System configuration' },
};

function navigate(section) {
  // Deactivate old
  document.getElementById(`section-${currentSection}`)?.classList.remove('active');
  document.getElementById(`nav-${currentSection}`)?.classList.remove('active');
  document.getElementById(`nav-${currentSection}`)?.removeAttribute('aria-current');

  // Activate new
  currentSection = section;
  document.getElementById(`section-${section}`)?.classList.add('active');
  const navBtn = document.getElementById(`nav-${section}`);
  if (navBtn) { navBtn.classList.add('active'); navBtn.setAttribute('aria-current', 'page'); }

  const meta = sectionMeta[section] || {};
  document.getElementById('topbar-title').textContent    = meta.title || section;
  document.getElementById('topbar-subtitle').textContent = meta.subtitle || '';

  // Load section data
  loadSection(section);
}

// Sidebar nav click
document.querySelectorAll('.nav-item[data-section]').forEach(btn => {
  btn.addEventListener('click', () => navigate(btn.dataset.section));
});

function loadSection(section) {
  if (section === 'overview')  loadStats();
  if (section === 'campaign')  loadCampaignJobs();
  if (section === 'contacts')  loadContacts();
  if (section === 'personas')  loadPersonas();
  if (section === 'product')   loadProductInfo();
  if (section === 'settings')  loadSettings();
}

// ── Login ──────────────────────────────────────────────────────────────────────
function showLogin() {
  document.getElementById('login-screen').classList.remove('hidden');
  document.getElementById('app').classList.add('hidden');
}
function showApp() {
  document.getElementById('login-screen').classList.add('hidden');
  document.getElementById('app').classList.remove('hidden');
}

document.getElementById('login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = document.getElementById('login-btn');
  const errEl = document.getElementById('login-error');
  const pw = document.getElementById('login-password').value;

  btn.disabled = true;
  btn.textContent = '...';
  errEl.style.display = 'none';

  const res = await api('POST', '/api/auth/login', { password: pw });
  if (res && res.ok && res.data?.csrfToken) {
    csrfToken = res.data.csrfToken;
    document.getElementById('login-password').value = '';
    showApp();
    initApp();
  } else {
    const msg = res?.data?.error || 'Invalid password. Try again.';
    errEl.textContent = msg;
    errEl.style.display = 'block';
  }

  btn.disabled = false;
  btn.textContent = 'دخول';
});

document.getElementById('logout-btn').addEventListener('click', async () => {
  await api('POST', '/api/auth/logout');
  csrfToken = '';
  showLogin();
});

// ── App Init ───────────────────────────────────────────────────────────────────
function initApp() {
  loadStats();
  checkBotStatus();
  startStatsPoll();
}

// ── Stats ──────────────────────────────────────────────────────────────────────
async function loadStats() {
  const res = await api('GET', '/api/stats');
  if (!res?.ok) return;
  const d = res.data;
  document.getElementById('stat-contacts').textContent   = d.totalContacts  ?? '—';
  document.getElementById('stat-active').textContent     = d.activeContacts  ?? '—';
  document.getElementById('stat-today').textContent      = d.todayMessages   ?? '—';
  document.getElementById('stat-total-msgs').textContent = d.totalMessages   ?? '—';
  document.getElementById('stat-campaigns').textContent  = d.activeCampaigns ?? '—';
  document.getElementById('stat-sessions').textContent   = d.activeSessions  ?? '—';

  // Update campaign badge
  const badge = document.getElementById('campaign-badge');
  if (d.activeCampaigns > 0) {
    badge.textContent = d.activeCampaigns;
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}

function startStatsPoll() {
  setInterval(() => { if (currentSection === 'overview') loadStats(); }, 15000);
}

// ── Bot Status ─────────────────────────────────────────────────────────────────
async function checkBotStatus() {
  const dot  = document.getElementById('bot-status-dot');
  const text = document.getElementById('bot-status-text');
  try {
    const res = await api('GET', '/api/stats');
    if (res?.ok) {
      dot.className  = 'status-dot online';
      text.textContent = 'Online';
    } else {
      dot.className  = 'status-dot offline';
      text.textContent = 'Offline';
    }
  } catch {
    dot.className  = 'status-dot offline';
    text.textContent = 'Offline';
  }
  setTimeout(checkBotStatus, 30000);
}

// ── Refresh Button ──────────────────────────────────────────────────────────────
document.getElementById('refresh-btn').addEventListener('click', () => loadSection(currentSection));

// ── Contacts ───────────────────────────────────────────────────────────────────
async function loadContacts() {
  const res = await api('GET', '/api/contacts');
  if (!res?.ok) return;
  allContacts = res.data;
  renderContacts();
}

function renderContacts() {
  const searchVal  = document.getElementById('contacts-search').value.toLowerCase().trim();
  const filterVal  = document.getElementById('contacts-filter').value;
  const tbody      = document.getElementById('contacts-table-body');
  tbody.replaceChildren();

  let filtered = allContacts.filter(c => {
    const modeStr = c.is_paused === 0 ? 'automated' : 'manual';
    const matchSearch = !searchVal || c.id.includes(searchVal);
    const matchFilter = !filterVal || modeStr === filterVal;
    return matchSearch && matchFilter;
  });

  if (filtered.length === 0) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 5;
    td.textContent = 'No contacts found.';
    td.style.cssText = 'text-align:center;color:var(--text-2);padding:32px;';
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  for (const c of filtered) {
    const isActive = c.is_paused === 0;
    const tr = document.createElement('tr');

    // Number
    const tdNum = document.createElement('td');
    const code = document.createElement('code');
    code.style.cssText = 'font-size:0.82rem;color:var(--text-1);';
    code.textContent = c.id;
    tdNum.appendChild(code);

    // Messages
    const tdMsgs = document.createElement('td');
    tdMsgs.textContent = c.message_count ?? 0;

    // Last Active
    const tdLast = document.createElement('td');
    tdLast.textContent = c.last_message_at ? formatRelativeTime(c.last_message_at) : 'Never';
    tdLast.style.color = 'var(--text-2)';

    // Status Badge
    const tdStatus = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = isActive ? 'badge badge-green' : 'badge badge-red';
    badge.textContent = isActive ? '● Bot Active' : '● Paused';
    tdStatus.appendChild(badge);

    // Actions
    const tdActions = document.createElement('td');
    tdActions.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;';

    const toggleBtn = document.createElement('button');
    toggleBtn.className = isActive ? 'btn btn-danger btn-xs' : 'btn btn-primary btn-xs';
    toggleBtn.textContent = isActive ? '⏸ Pause' : '▶ Resume';
    toggleBtn.addEventListener('click', () => toggleContactMode(c.id, isActive ? 'manual' : 'automated'));

    const histBtn = document.createElement('button');
    histBtn.className = 'btn btn-ghost btn-xs';
    histBtn.textContent = '💬 Chat';
    histBtn.addEventListener('click', () => openContactModal(c.id));

    tdActions.appendChild(toggleBtn);
    tdActions.appendChild(histBtn);

    tr.appendChild(tdNum);
    tr.appendChild(tdMsgs);
    tr.appendChild(tdLast);
    tr.appendChild(tdStatus);
    tr.appendChild(tdActions);
    tbody.appendChild(tr);
  }
}

document.getElementById('contacts-search').addEventListener('input', renderContacts);
document.getElementById('contacts-filter').addEventListener('change', renderContacts);

async function toggleContactMode(id, mode) {
  const res = await api('POST', `/api/contacts/${encodeURIComponent(id)}/mode`, { mode });
  if (res?.ok) {
    toast(`Contact ${id} set to ${mode}.`);
    loadContacts();
  } else {
    toast(res?.data?.error || 'Failed to update contact.', 'error');
  }
}

async function openContactModal(id) {
  contactModalId = id;
  document.getElementById('contact-modal-number').textContent = id;
  document.getElementById('contact-chat-log').replaceChildren();

  // Load memories
  const memRes = await api('GET', `/api/contacts/${encodeURIComponent(id)}/memories`);
  const memDiv = document.getElementById('contact-modal-memories');
  memDiv.replaceChildren();
  if (memRes?.ok && memRes.data.length > 0) {
    const label = document.createElement('div');
    label.className = 'text-sm text-muted mb-8';
    label.textContent = '🧠 Memories:';
    memDiv.appendChild(label);
    const list = document.createElement('div');
    list.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px;';
    for (const m of memRes.data) {
      const chip = document.createElement('span');
      chip.className = 'badge badge-purple';
      chip.textContent = m.fact;
      list.appendChild(chip);
    }
    memDiv.appendChild(list);
  }

  // Load messages
  const msgsRes = await api('GET', `/api/contacts/${encodeURIComponent(id)}/messages?limit=50`);
  const log = document.getElementById('contact-chat-log');
  if (msgsRes?.ok && msgsRes.data.length > 0) {
    for (const msg of msgsRes.data) {
      const bubble = document.createElement('div');
      bubble.className = `chat-bubble ${msg.role === 'user' ? 'bubble-user' : 'bubble-assistant'}`;
      const text = document.createElement('span');
      text.textContent = msg.content;
      const time = document.createElement('span');
      time.className = 'bubble-time';
      time.textContent = msg.timestamp ? formatRelativeTime(msg.timestamp) : '';
      bubble.appendChild(text);
      bubble.appendChild(time);
      log.appendChild(bubble);
    }
    log.scrollTop = log.scrollHeight;
  } else {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'No messages yet.';
    log.appendChild(empty);
  }

  openModal('contact-modal');
}

document.getElementById('contact-clear-btn').addEventListener('click', async () => {
  if (!contactModalId) return;
  const res = await api('DELETE', `/api/contacts/${encodeURIComponent(contactModalId)}/history`);
  if (res?.ok) {
    toast('History cleared.');
    closeModal('contact-modal');
    loadContacts();
  } else {
    toast('Failed to clear history.', 'error');
  }
});

// ── Campaign ───────────────────────────────────────────────────────────────────
const campNumbers = document.getElementById('camp-numbers');
const campMessage = document.getElementById('camp-message');

campNumbers.addEventListener('input', () => {
  const nums = parseNumbers(campNumbers.value);
  document.getElementById('camp-count').textContent = `${nums.length} numbers detected`;
});

campMessage.addEventListener('input', () => {
  document.getElementById('camp-msg-count').textContent = `${campMessage.value.length} / 4096 chars`;
});

function parseNumbers(raw) {
  return raw.split(/[\n,;]+/)
    .map(n => n.replace(/[^0-9]/g, '').trim())
    .filter(n => n.length >= 8 && n.length <= 15);
}

document.getElementById('camp-start-btn').addEventListener('click', async () => {
  const numbers = parseNumbers(campNumbers.value);
  const message = campMessage.value.trim();
  const name    = document.getElementById('camp-name').value.trim();

  if (numbers.length === 0) { toast('Please enter at least one number.', 'error'); return; }
  if (!message)             { toast('Please enter a message.', 'error'); return; }

  const batchSize    = parseInt(document.getElementById('camp-batch-size').value, 10) || 10;
  const batchPauseM  = parseInt(document.getElementById('camp-batch-pause').value, 10) || 15;
  const delayMin     = parseInt(document.getElementById('camp-delay-min').value, 10) || 45;
  const delayMax     = parseInt(document.getElementById('camp-delay-max').value, 10) || 90;

  const btn = document.getElementById('camp-start-btn');
  btn.disabled = true;
  btn.textContent = '⏳ Starting…';

  const res = await api('POST', '/api/campaigns', {
    name: name || undefined,
    numbers,
    message,
    batchSize,
    batchPauseMs: batchPauseM * 60 * 1000,
    delayMinMs:   delayMin * 1000,
    delayMaxMs:   delayMax * 1000,
  });

  btn.disabled = false;
  btn.textContent = '🚀 Start Campaign';

  if (res?.ok) {
    toast(`Campaign started! Job #${res.data.jobId}`);
    campNumbers.value = '';
    campMessage.value = '';
    document.getElementById('camp-count').textContent = '0 numbers detected';
    loadCampaignJobs();
  } else {
    toast(res?.data?.error || 'Failed to start campaign.', 'error');
  }
});

async function loadCampaignJobs() {
  const res = await api('GET', '/api/campaigns');
  if (!res?.ok) return;
  renderCampaignJobs(res.data);
}

function renderCampaignJobs(jobs) {
  const container = document.getElementById('campaign-jobs-list');
  container.replaceChildren();

  if (!jobs || jobs.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const emoji = document.createElement('span');
    emoji.className = 'emoji';
    emoji.textContent = '📭';
    const p = document.createElement('p');
    p.textContent = 'No campaigns yet';
    empty.appendChild(emoji);
    empty.appendChild(p);
    container.appendChild(empty);
    return;
  }

  for (const job of jobs) {
    const numbers = JSON.parse(job.numbers || '[]');
    const progress = job.total_count > 0
      ? Math.round((job.current_index / job.total_count) * 100)
      : 0;

    const card = document.createElement('div');
    card.className = 'campaign-job-card';

    const header = document.createElement('div');
    header.className = 'job-header';

    const nameDiv = document.createElement('div');
    nameDiv.className = 'job-name';
    nameDiv.textContent = job.name || `Campaign #${job.id}`;

    const badgeEl = document.createElement('span');
    badgeEl.className = `badge ${getStatusBadgeClass(job.status)}`;
    badgeEl.textContent = job.status;

    header.appendChild(nameDiv);
    header.appendChild(badgeEl);

    const meta = document.createElement('div');
    meta.className = 'job-meta';

    const parts = [
      `📋 ${job.total_count} contacts`,
      `✅ ${job.sent_count} sent`,
      `❌ ${job.failed_count} failed`,
    ];
    if (job.created_at) parts.push(`🕐 ${formatRelativeTime(job.created_at)}`);

    for (const p of parts) {
      const span = document.createElement('span');
      span.textContent = p;
      meta.appendChild(span);
    }

    const progressWrap = document.createElement('div');
    progressWrap.className = 'progress-wrap';
    const progressBar = document.createElement('div');
    progressBar.className = 'progress-bar';
    progressBar.style.width = `${progress}%`;
    progressWrap.appendChild(progressBar);

    const progressLabel = document.createElement('div');
    progressLabel.className = 'text-sm text-muted';
    progressLabel.style.marginTop = '6px';
    progressLabel.textContent = `${progress}% (${job.current_index}/${job.total_count})`;

    const actions = document.createElement('div');
    actions.className = 'job-actions';

    if (job.status === 'running' || job.status === 'batch_pause') {
      const pauseBtn = document.createElement('button');
      pauseBtn.className = 'btn btn-warning btn-xs';
      pauseBtn.textContent = '⏸ Pause';
      pauseBtn.addEventListener('click', () => campaignAction(job.id, 'pause'));
      actions.appendChild(pauseBtn);

      const stopBtn = document.createElement('button');
      stopBtn.className = 'btn btn-danger btn-xs';
      stopBtn.textContent = '🛑 Stop';
      stopBtn.addEventListener('click', () => campaignAction(job.id, 'stop'));
      actions.appendChild(stopBtn);
    } else if (job.status === 'paused') {
      const resumeBtn = document.createElement('button');
      resumeBtn.className = 'btn btn-primary btn-xs';
      resumeBtn.textContent = '▶ Resume';
      resumeBtn.addEventListener('click', () => campaignAction(job.id, 'resume'));
      actions.appendChild(resumeBtn);

      const stopBtn = document.createElement('button');
      stopBtn.className = 'btn btn-danger btn-xs';
      stopBtn.textContent = '🛑 Stop';
      stopBtn.addEventListener('click', () => campaignAction(job.id, 'stop'));
      actions.appendChild(stopBtn);
    }

    card.appendChild(header);
    card.appendChild(meta);
    card.appendChild(progressWrap);
    card.appendChild(progressLabel);
    if (actions.children.length > 0) card.appendChild(actions);

    container.appendChild(card);
  }
}

async function campaignAction(jobId, action) {
  const res = await api('POST', `/api/campaigns/${jobId}/${action}`);
  if (res?.ok) {
    toast(`Campaign ${action} successful.`);
    loadCampaignJobs();
  } else {
    toast(res?.data?.error || `Failed to ${action} campaign.`, 'error');
  }
}

function getStatusBadgeClass(status) {
  const map = {
    running: 'badge-green',
    completed: 'badge-purple',
    paused: 'badge-yellow',
    idle: 'badge-gray',
    stopped: 'badge-red',
    failed: 'badge-red',
    batch_pause: 'badge-yellow',
  };
  return map[status] || 'badge-gray';
}

// Auto-poll active campaigns every 5 sec when on campaign section
setInterval(() => {
  if (currentSection === 'campaign') loadCampaignJobs();
}, 5000);

// ── Personas ───────────────────────────────────────────────────────────────────
async function loadPersonas() {
  const res = await api('GET', '/api/personas');
  if (!res?.ok) return;
  renderPersonas(res.data);
}

function renderPersonas(personas) {
  const grid = document.getElementById('personas-grid');
  grid.replaceChildren();

  if (!personas || personas.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const emoji = document.createElement('span');
    emoji.className = 'emoji';
    emoji.textContent = '🤖';
    const p = document.createElement('p');
    p.textContent = 'No personas yet. Create one!';
    empty.appendChild(emoji);
    empty.appendChild(p);
    grid.appendChild(empty);
    return;
  }

  for (const p of personas) {
    const card = document.createElement('div');
    card.className = `persona-card${p.is_active ? ' active' : ''}`;
    card.style.setProperty('--card-color', p.color || '#6366f1');

    if (p.is_active) {
      const activeBadge = document.createElement('div');
      activeBadge.className = 'persona-active-badge';
      activeBadge.textContent = '✓ Active';
      card.appendChild(activeBadge);
    }

    const icon = document.createElement('span');
    icon.className = 'persona-icon';
    icon.textContent = p.icon || '🤖';

    const name = document.createElement('div');
    name.className = 'persona-name';
    name.textContent = p.name;

    const desc = document.createElement('div');
    desc.className = 'persona-desc';
    desc.textContent = p.description || 'No description';

    const actions = document.createElement('div');
    actions.className = 'flex gap-8 mt-16';
    actions.style.flexWrap = 'wrap';

    if (!p.is_active) {
      const activateBtn = document.createElement('button');
      activateBtn.className = 'btn btn-primary btn-xs';
      activateBtn.textContent = '⚡ Activate';
      activateBtn.addEventListener('click', e => { e.stopPropagation(); activatePersona(p.id); });
      actions.appendChild(activateBtn);
    }

    const editBtn = document.createElement('button');
    editBtn.className = 'btn btn-ghost btn-xs';
    editBtn.textContent = '✏️ Edit';
    editBtn.addEventListener('click', e => { e.stopPropagation(); openPersonaModal(p); });
    actions.appendChild(editBtn);

    card.appendChild(icon);
    card.appendChild(name);
    card.appendChild(desc);
    card.appendChild(actions);
    grid.appendChild(card);
  }
}

function openPersonaModal(persona) {
  const isEdit = !!persona;
  document.getElementById('persona-modal-title').textContent = isEdit ? 'Edit Persona' : 'New Persona';
  document.getElementById('persona-edit-id').value    = persona?.id ?? '';
  document.getElementById('persona-name').value       = persona?.name ?? '';
  document.getElementById('persona-icon').value       = persona?.icon ?? '🤖';
  document.getElementById('persona-desc').value       = persona?.description ?? '';
  document.getElementById('persona-color').value      = persona?.color ?? '#6366f1';
  document.getElementById('persona-prompt').value     = (persona?.system_prompt === 'DEFAULT_PERSONA' ? '' : persona?.system_prompt) ?? '';

  const deleteBtn = document.getElementById('persona-delete-btn');
  if (isEdit && persona.id) {
    deleteBtn.classList.remove('hidden');
    deleteBtn.dataset.id = persona.id;
  } else {
    deleteBtn.classList.add('hidden');
  }

  openModal('persona-modal');
}

document.getElementById('new-persona-btn').addEventListener('click', () => openPersonaModal(null));

document.getElementById('persona-save-btn').addEventListener('click', async () => {
  const id     = document.getElementById('persona-edit-id').value;
  const name   = document.getElementById('persona-name').value.trim();
  const icon   = document.getElementById('persona-icon').value.trim();
  const desc   = document.getElementById('persona-desc').value.trim();
  const color  = document.getElementById('persona-color').value;
  const prompt = document.getElementById('persona-prompt').value.trim();

  if (!name)   { toast('Name is required.', 'error'); return; }
  if (!prompt) { toast('System prompt is required.', 'error'); return; }

  const body = { name, icon, description: desc, color, system_prompt: prompt };
  const res  = id
    ? await api('PUT',  `/api/personas/${id}`, body)
    : await api('POST', '/api/personas', body);

  if (res?.ok) {
    toast(id ? 'Persona updated!' : 'Persona created!');
    closeModal('persona-modal');
    loadPersonas();
  } else {
    toast(res?.data?.error || 'Failed to save persona.', 'error');
  }
});

document.getElementById('persona-delete-btn').addEventListener('click', async () => {
  const id = document.getElementById('persona-delete-btn').dataset.id;
  if (!id) return;
  const res = await api('DELETE', `/api/personas/${id}`);
  if (res?.ok) {
    toast('Persona deleted.');
    closeModal('persona-modal');
    loadPersonas();
  } else {
    toast(res?.data?.error || 'Failed to delete persona.', 'error');
  }
});

async function activatePersona(id) {
  const res = await api('POST', `/api/personas/${id}/activate`);
  if (res?.ok) {
    toast('Persona activated!');
    loadPersonas();
  } else {
    toast('Failed to activate persona.', 'error');
  }
}

// ── Product Info ───────────────────────────────────────────────────────────────
async function loadProductInfo() {
  const res = await api('GET', '/api/product-info');
  if (!res?.ok) return;
  document.getElementById('product-content').value = res.data.content || '';
  if (res.data.updated_at) {
    document.getElementById('product-updated').textContent =
      `Last updated: ${formatRelativeTime(res.data.updated_at)}`;
  }
}

document.getElementById('save-product-btn').addEventListener('click', async () => {
  const content = document.getElementById('product-content').value;
  const btn = document.getElementById('save-product-btn');
  btn.disabled = true;
  btn.textContent = '⏳ Saving…';

  const res = await api('PUT', '/api/product-info', { content });
  if (res?.ok) {
    toast('Product info saved!');
    document.getElementById('product-updated').textContent = 'Last updated: just now';
  } else {
    toast('Failed to save product info.', 'error');
  }

  btn.disabled = false;
  btn.textContent = '💾 Save';
});

// ── Settings ───────────────────────────────────────────────────────────────────
async function loadSettings() {
  const res = await api('GET', '/api/settings');
  if (!res?.ok) return;
  const d = res.data;
  const container = document.getElementById('settings-content');
  container.replaceChildren();

  const rows = [
    ['Batch Size',     d.batchSize,    'messages per batch'],
    ['Min Delay',      Math.round(d.delayMinMs   / 1000), 'seconds between messages'],
    ['Max Delay',      Math.round(d.delayMaxMs   / 1000), 'seconds between messages'],
    ['Batch Pause',    Math.round(d.batchPauseMs / 60000), 'minutes between batches'],
    ['Admin Number',   d.adminNumber || '(not set)', ''],
    ['Log Level',      d.logLevel, ''],
    ['Environment',    d.nodeEnv, ''],
    ['DeepSeek Model', d.deepseekModel, ''],
    ['DeepSeek Key',   d.hasDeepseekKey   ? '✅ Configured' : '❌ Not set', ''],
    ['Gemini Key',     d.hasGeminiKey     ? '✅ Configured' : '❌ Not set', ''],
    ['OpenRouter Key', d.hasOpenRouterKey ? '✅ Configured' : '❌ Not set', ''],
  ];

  const table = document.createElement('table');
  const thead = document.createElement('thead');
  const hrow = document.createElement('tr');
  for (const h of ['Setting', 'Value', 'Note']) {
    const th = document.createElement('th');
    th.textContent = h;
    hrow.appendChild(th);
  }
  thead.appendChild(hrow);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  for (const [key, val, note] of rows) {
    const tr = document.createElement('tr');
    const tdKey  = document.createElement('td'); tdKey.textContent  = key;
    const tdVal  = document.createElement('td'); tdVal.textContent  = val;
    const tdNote = document.createElement('td'); tdNote.textContent = note;
    tdNote.style.color = 'var(--text-3)';
    tr.appendChild(tdKey); tr.appendChild(tdVal); tr.appendChild(tdNote);
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);

  const note = document.createElement('p');
  note.style.cssText = 'margin-top:20px;font-size:0.78rem;color:var(--text-3);';
  note.textContent = 'ℹ️ To change settings, edit the .env file and restart the bot.';

  container.appendChild(table);
  container.appendChild(note);
}

// ── Helpers ────────────────────────────────────────────────────────────────────
function formatRelativeTime(ts) {
  const diff = Date.now() - ts;
  if (diff < 60000)         return 'just now';
  if (diff < 3600000)       return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000)      return `${Math.floor(diff / 3600000)}h ago`;
  if (diff < 86400000 * 7)  return `${Math.floor(diff / 86400000)}d ago`;
  return new Date(ts).toLocaleDateString();
}

// ── Bootstrap ──────────────────────────────────────────────────────────────────
// Check if already logged in by trying to get stats
(async () => {
  // Try fetching CSRF token silently to check session
  const res = await fetch('/api/auth/csrf', { credentials: 'same-origin' }).catch(() => null);
  if (res && res.ok) {
    const data = await res.json().catch(() => null);
    if (data?.csrfToken) {
      csrfToken = data.csrfToken;
      showApp();
      initApp();
      return;
    }
  }
  // Not logged in
  document.getElementById('login-screen').classList.remove('hidden');
})();
