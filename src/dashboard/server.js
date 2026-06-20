/**
 * server.js — Dashboard HTTP API Server
 *
 * Serves the static dashboard frontend and provides a secure REST API
 * for controlling all aspects of the WhatsApp AI Agent.
 *
 * Security measures implemented:
 * - Cookie-based JWT session (HttpOnly, Secure-when-HTTPS, SameSite=Lax)
 * - CSRF double-submit token for all state-changing endpoints
 * - Strict Content-Security-Policy header
 * - Rate limiting on login endpoint
 * - All DB queries use parameterized statements (no SQL injection)
 * - All user data escaped via textContent on frontend (no innerHTML with user data)
 * - X-Frame-Options: DENY anti-clickjacking
 * - X-Content-Type-Options: nosniff
 *
 * TODO(security): Add MFA support for the dashboard login.
 * TODO(security): Consider OAuth provider integration for stronger auth.
 * TODO(security): Store DASHBOARD_PASSWORD hash in DB rather than .env to
 *                 support password rotation without restart.
 */

import express from 'express';
import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import bcrypt from 'bcryptjs';
import db from '../utils/database.js';
import logger from '../utils/logger.js';
import {
  createCampaignJob,
  listCampaignJobs,
  getCampaignJob,
  pauseCampaign,
  resumeCampaign,
  stopCampaign,
  runCampaign,
} from './campaignManager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ── Secret resolution (env → random ephemeral) ───────────────────────────────
function resolveSecret(envKey) {
  if (process.env[envKey]) return process.env[envKey];
  const secret = crypto.randomBytes(32).toString('hex');
  logger.warn(`⚠️  ${envKey} not set. Using ephemeral secret — sessions will not survive restarts!`);
  return secret;
}

const JWT_SECRET      = resolveSecret('DASHBOARD_JWT_SECRET');
const DASHBOARD_PORT  = parseInt(process.env.DASHBOARD_PORT || '3001', 10);
const SESSION_TTL_MS  = 8 * 60 * 60 * 1000; // 8 hours

// ── Simple JWT-like signed session token (HMAC-SHA256) ───────────────────────
function signToken(payload) {
  const header  = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body    = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig     = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

function verifyToken(token) {
  if (!token) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  // Constant-time comparison to prevent timing attacks
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (payload.exp && Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

// ── CSRF token store (in-memory, tied to session) ─────────────────────────────
// A simple Map from sessionId → csrfToken
const csrfStore = new Map();

function generateCsrfToken(sessionId) {
  const token = crypto.randomBytes(32).toString('hex');
  csrfStore.set(sessionId, token);
  return token;
}

function validateCsrfToken(sessionId, token) {
  const stored = csrfStore.get(sessionId);
  if (!stored || !token) return false;
  return crypto.timingSafeEqual(Buffer.from(stored), Buffer.from(token));
}

// ── Rate limiter (login only) ────────────────────────────────────────────────
const loginAttempts = new Map(); // ip → { count, resetAt }
const LOGIN_MAX_ATTEMPTS = 10;
const LOGIN_WINDOW_MS    = 15 * 60 * 1000; // 15 minutes

function checkRateLimit(ip) {
  const now   = Date.now();
  const entry = loginAttempts.get(ip) || { count: 0, resetAt: now + LOGIN_WINDOW_MS };
  if (now > entry.resetAt) { entry.count = 0; entry.resetAt = now + LOGIN_WINDOW_MS; }
  entry.count++;
  loginAttempts.set(ip, entry);
  return entry.count <= LOGIN_MAX_ATTEMPTS;
}

// ── Auth middleware ───────────────────────────────────────────────────────────
function requireAuth(req, res, next) {
  const token = req.cookies?.['__Host-session'];
  const payload = verifyToken(token);
  if (!payload) return res.status(401).json({ error: 'Unauthorized' });
  req.sessionId = payload.sid;
  next();
}

// ── CSRF middleware (for state-changing requests) ─────────────────────────────
function requireCsrf(req, res, next) {
  const csrfToken = req.headers['x-csrf-token'];
  if (!validateCsrfToken(req.sessionId, csrfToken)) {
    return res.status(403).json({ error: 'Invalid CSRF token' });
  }
  next();
}

// ── Express app setup ─────────────────────────────────────────────────────────
const app = express();

// Parse JSON bodies
app.use(express.json({ limit: '512kb' }));

// Parse cookies manually (no external cookie-parser to minimize deps)
app.use((req, _res, next) => {
  req.cookies = {};
  const cookieHeader = req.headers.cookie || '';
  for (const pair of cookieHeader.split(';')) {
    const idx = pair.indexOf('=');
    if (idx < 0) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    req.cookies[key] = decodeURIComponent(val);
  }
  next();
});

// ── Security headers ──────────────────────────────────────────────────────────
app.use((_req, res, next) => {
  // Strict CSP: only self-origin scripts, styles, and fonts from Google Fonts
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      "img-src 'self' data:",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "object-src 'none'",
      "base-uri 'self'",
    ].join('; ')
  );
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cache-Control', 'no-store');
  next();
});

// ── Static files (dashboard frontend) ─────────────────────────────────────────
app.use('/dashboard', express.static(path.join(__dirname, 'public'), {
  index: 'index.html',
  etag: false,
  setHeaders(res) {
    res.setHeader('Cache-Control', 'no-store');
  }
}));

// ── Auth routes ───────────────────────────────────────────────────────────────
app.post('/api/auth/login', async (req, res) => {
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '';
  if (!checkRateLimit(ip)) {
    return res.status(429).json({ error: 'Too many login attempts. Try again later.' });
  }

  const { password } = req.body;
  if (!password || typeof password !== 'string') {
    return res.status(400).json({ error: 'Password required.' });
  }

  const storedHash = process.env.DASHBOARD_PASSWORD_HASH;
  const plainPw    = process.env.DASHBOARD_PASSWORD;

  let valid = false;
  if (storedHash) {
    // Compare against bcrypt hash
    valid = await bcrypt.compare(password, storedHash).catch(() => false);
  } else if (plainPw) {
    // Plain-text fallback (development only)
    logger.warn('⚠️  DASHBOARD_PASSWORD_HASH not set. Using plain DASHBOARD_PASSWORD — not recommended for production.');
    valid = (password === plainPw);
  } else {
    logger.error('❌  No dashboard password configured. Set DASHBOARD_PASSWORD or DASHBOARD_PASSWORD_HASH in .env');
    return res.status(503).json({ error: 'Dashboard not configured.' });
  }

  if (!valid) {
    // Do NOT log the attempted password
    logger.warn(`🔐  Failed dashboard login attempt from ${ip}`);
    return res.status(401).json({ error: 'Invalid password.' });
  }

  const sessionId = crypto.randomBytes(16).toString('hex');
  const token = signToken({ sid: sessionId, exp: Date.now() + SESSION_TTL_MS });
  const csrfToken = generateCsrfToken(sessionId);

  const isProd = process.env.NODE_ENV === 'production';
  const cookieAttr = [
    `__Host-session=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${SESSION_TTL_MS / 1000}`,
    'HttpOnly',
    'SameSite=Lax',
    isProd ? 'Secure' : '',
  ].filter(Boolean).join('; ');

  res.setHeader('Set-Cookie', cookieAttr);
  logger.info(`🔐  Dashboard login successful from ${ip}`);
  return res.json({ ok: true, csrfToken });
});

app.post('/api/auth/logout', requireAuth, (req, res) => {
  csrfStore.delete(req.sessionId);
  res.setHeader('Set-Cookie', '__Host-session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax');
  return res.json({ ok: true });
});

// Returns a fresh CSRF token for the current session
app.get('/api/auth/csrf', requireAuth, (req, res) => {
  const token = generateCsrfToken(req.sessionId);
  return res.json({ csrfToken: token });
});

// ── Stats ─────────────────────────────────────────────────────────────────────
app.get('/api/stats', requireAuth, (_req, res) => {
  try {
    const totalContacts  = db.prepare('SELECT COUNT(*) as c FROM contacts').get().c;
    const activeContacts = db.prepare("SELECT COUNT(*) as c FROM contacts WHERE is_paused = 0").get().c;
    const totalMessages  = db.prepare('SELECT COUNT(*) as c FROM messages').get().c;
    const todayStart     = new Date(); todayStart.setHours(0, 0, 0, 0);
    const todayMessages  = db.prepare('SELECT COUNT(*) as c FROM messages WHERE timestamp >= ?').get(todayStart.getTime()).c;
    const activeSessions = db.prepare('SELECT COUNT(DISTINCT contact_id) as c FROM messages').get().c;
    const activeCampaigns = db.prepare("SELECT COUNT(*) as c FROM campaign_jobs WHERE status = 'running' OR status = 'batch_pause'").get().c;
    return res.json({
      totalContacts, activeContacts, totalMessages, todayMessages, activeSessions, activeCampaigns
    });
  } catch (err) {
    logger.error('❌  Stats error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

// ── Contacts ──────────────────────────────────────────────────────────────────
app.get('/api/contacts', requireAuth, (req, res) => {
  try {
    const contacts = db.prepare(`
      SELECT c.id, c.name, c.is_paused, c.mood, c.last_message_at, c.proactive_enabled,
             COUNT(m.id) as message_count
      FROM contacts c
      LEFT JOIN messages m ON m.contact_id = c.id
      GROUP BY c.id
      ORDER BY c.last_message_at DESC
    `).all();
    return res.json(contacts);
  } catch (err) {
    logger.error('❌  Contacts list error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

app.post('/api/contacts/:id/mode', requireAuth, requireCsrf, (req, res) => {
  const id = String(req.params.id).replace(/[^0-9]/g, '');
  if (!id) return res.status(400).json({ error: 'Invalid contact id' });

  const { mode } = req.body;
  if (mode !== 'automated' && mode !== 'manual') {
    return res.status(400).json({ error: 'mode must be "automated" or "manual"' });
  }
  const isPaused = mode === 'manual' ? 1 : 0;
  try {
    db.prepare('UPDATE contacts SET is_paused = ? WHERE id = ?').run(isPaused, id);
    return res.json({ ok: true, id, mode });
  } catch (err) {
    logger.error('❌  Set contact mode error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

app.get('/api/contacts/:id/messages', requireAuth, (req, res) => {
  const id = String(req.params.id).replace(/[^0-9]/g, '');
  if (!id) return res.status(400).json({ error: 'Invalid contact id' });
  const limit = Math.min(parseInt(req.query.limit || '50', 10), 200);
  try {
    const messages = db.prepare(
      'SELECT role, content, timestamp FROM messages WHERE contact_id = ? ORDER BY id DESC LIMIT ?'
    ).all(id, limit).reverse();
    return res.json(messages);
  } catch (err) {
    logger.error('❌  Messages fetch error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

app.delete('/api/contacts/:id/history', requireAuth, requireCsrf, (req, res) => {
  const id = String(req.params.id).replace(/[^0-9]/g, '');
  if (!id) return res.status(400).json({ error: 'Invalid contact id' });
  try {
    db.prepare('DELETE FROM messages WHERE contact_id = ?').run(id);
    db.prepare('DELETE FROM memories WHERE contact_id = ?').run(id);
    return res.json({ ok: true });
  } catch (err) {
    logger.error('❌  Clear history error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

app.get('/api/contacts/:id/memories', requireAuth, (req, res) => {
  const id = String(req.params.id).replace(/[^0-9]/g, '');
  if (!id) return res.status(400).json({ error: 'Invalid contact id' });
  try {
    const memories = db.prepare('SELECT fact, category, created_at FROM memories WHERE contact_id = ? ORDER BY id ASC').all(id);
    return res.json(memories);
  } catch (err) {
    logger.error('❌  Memories fetch error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

// ── Personas ──────────────────────────────────────────────────────────────────
app.get('/api/personas', requireAuth, (_req, res) => {
  try {
    const personas = db.prepare('SELECT id, name, description, icon, color, is_active, created_at, updated_at FROM personas ORDER BY id ASC').all();
    return res.json(personas);
  } catch (err) {
    logger.error('❌  Personas list error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

app.get('/api/personas/:id', requireAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  try {
    const persona = db.prepare('SELECT * FROM personas WHERE id = ?').get(id);
    if (!persona) return res.status(404).json({ error: 'Not found' });
    return res.json(persona);
  } catch (err) {
    logger.error('❌  Persona fetch error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

app.post('/api/personas', requireAuth, requireCsrf, (req, res) => {
  const { name, description, system_prompt, icon, color } = req.body;
  if (!name || typeof name !== 'string' || name.trim().length === 0) {
    return res.status(400).json({ error: 'name is required' });
  }
  if (!system_prompt || typeof system_prompt !== 'string') {
    return res.status(400).json({ error: 'system_prompt is required' });
  }
  const now = Date.now();
  try {
    const result = db.prepare(`
      INSERT INTO personas (name, description, system_prompt, icon, color, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 0, ?, ?)
    `).run(
      name.trim().slice(0, 100),
      typeof description === 'string' ? description.trim().slice(0, 500) : '',
      system_prompt,
      typeof icon === 'string' ? icon.trim().slice(0, 10) : '🤖',
      typeof color === 'string' ? color.trim().slice(0, 20) : '#6366f1',
      now,
      now
    );
    return res.status(201).json({ ok: true, id: result.lastInsertRowid });
  } catch (err) {
    logger.error('❌  Create persona error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

app.put('/api/personas/:id', requireAuth, requireCsrf, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  const { name, description, system_prompt, icon, color } = req.body;
  const now = Date.now();
  try {
    db.prepare(`
      UPDATE personas SET name = ?, description = ?, system_prompt = ?, icon = ?, color = ?, updated_at = ?
      WHERE id = ?
    `).run(
      typeof name === 'string' ? name.trim().slice(0, 100) : undefined,
      typeof description === 'string' ? description.trim().slice(0, 500) : '',
      system_prompt,
      typeof icon === 'string' ? icon.trim().slice(0, 10) : '🤖',
      typeof color === 'string' ? color.trim().slice(0, 20) : '#6366f1',
      now,
      id
    );
    return res.json({ ok: true });
  } catch (err) {
    logger.error('❌  Update persona error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

app.post('/api/personas/:id/activate', requireAuth, requireCsrf, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  try {
    db.prepare('UPDATE personas SET is_active = 0').run();
    db.prepare('UPDATE personas SET is_active = 1 WHERE id = ?').run(id);
    return res.json({ ok: true });
  } catch (err) {
    logger.error('❌  Activate persona error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

app.delete('/api/personas/:id', requireAuth, requireCsrf, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  try {
    // Don't allow deleting the only persona
    const count = db.prepare('SELECT COUNT(*) as c FROM personas').get().c;
    if (count <= 1) return res.status(400).json({ error: 'Cannot delete the only persona.' });
    db.prepare('DELETE FROM personas WHERE id = ?').run(id);
    return res.json({ ok: true });
  } catch (err) {
    logger.error('❌  Delete persona error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

// ── Product Info ──────────────────────────────────────────────────────────────
app.get('/api/product-info', requireAuth, (_req, res) => {
  try {
    const info = db.prepare('SELECT content, updated_at FROM product_info ORDER BY id DESC LIMIT 1').get();
    return res.json(info || { content: '', updated_at: null });
  } catch (err) {
    logger.error('❌  Product info fetch error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

app.put('/api/product-info', requireAuth, requireCsrf, (req, res) => {
  const { content } = req.body;
  if (typeof content !== 'string') return res.status(400).json({ error: 'content must be a string' });
  const now = Date.now();
  try {
    const existing = db.prepare('SELECT id FROM product_info LIMIT 1').get();
    if (existing) {
      db.prepare('UPDATE product_info SET content = ?, updated_at = ? WHERE id = ?').run(content, now, existing.id);
    } else {
      db.prepare('INSERT INTO product_info (content, updated_at) VALUES (?, ?)').run(content, now);
    }
    return res.json({ ok: true });
  } catch (err) {
    logger.error('❌  Product info update error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

// ── Campaign ──────────────────────────────────────────────────────────────────
let _whatsappClientRef = null;

/** Called by index.js to pass the live WhatsApp client reference. */
export function setWhatsAppClient(client) {
  _whatsappClientRef = client;
}

app.get('/api/campaigns', requireAuth, (_req, res) => {
  try {
    return res.json(listCampaignJobs());
  } catch (err) {
    logger.error('❌  Campaign list error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

app.get('/api/campaigns/:id', requireAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  try {
    const job = getCampaignJob(id);
    if (!job) return res.status(404).json({ error: 'Not found' });
    return res.json(job);
  } catch (err) {
    logger.error('❌  Campaign get error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

app.post('/api/campaigns', requireAuth, requireCsrf, async (req, res) => {
  const { name, numbers, message, batchSize, delayMinMs, delayMaxMs, batchPauseMs } = req.body;

  if (!Array.isArray(numbers) || numbers.length === 0) {
    return res.status(400).json({ error: 'numbers must be a non-empty array' });
  }
  if (numbers.length > 10000) {
    return res.status(400).json({ error: 'Maximum 10,000 numbers per campaign' });
  }
  if (!message || typeof message !== 'string' || message.trim().length === 0) {
    return res.status(400).json({ error: 'message is required' });
  }
  if (message.length > 4096) {
    return res.status(400).json({ error: 'Message too long (max 4096 chars)' });
  }

  try {
    const jobId = createCampaignJob({
      name: typeof name === 'string' ? name.trim().slice(0, 200) : undefined,
      numbers: numbers.map(n => String(n).replace(/[^0-9]/g, '')).filter(Boolean),
      message: message.trim(),
      batchSize:    batchSize    ? Math.min(Math.max(parseInt(batchSize, 10), 1), 100) : 10,
      delayMinMs:   delayMinMs   ? Math.max(parseInt(delayMinMs, 10), 5000)   : 45000,
      delayMaxMs:   delayMaxMs   ? Math.max(parseInt(delayMaxMs, 10), 10000)  : 90000,
      batchPauseMs: batchPauseMs ? Math.max(parseInt(batchPauseMs, 10), 60000): 900000,
    });

    // Start the campaign asynchronously
    if (_whatsappClientRef) {
      runCampaign(jobId, _whatsappClientRef).catch(err => {
        logger.error(`❌  Campaign ${jobId} crashed:`, err.message);
        db.prepare("UPDATE campaign_jobs SET status = 'failed' WHERE id = ?").run(jobId);
      });
    } else {
      db.prepare("UPDATE campaign_jobs SET status = 'failed' WHERE id = ?").run(jobId);
      return res.status(503).json({ error: 'WhatsApp client not ready.' });
    }

    return res.status(201).json({ ok: true, jobId });
  } catch (err) {
    logger.error('❌  Campaign create error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

app.post('/api/campaigns/:id/pause', requireAuth, requireCsrf, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  try {
    pauseCampaign(id);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: 'Internal error' });
  }
});

app.post('/api/campaigns/:id/resume', requireAuth, requireCsrf, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  try {
    resumeCampaign(id);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: 'Internal error' });
  }
});

app.post('/api/campaigns/:id/stop', requireAuth, requireCsrf, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });
  try {
    stopCampaign(id);
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: 'Internal error' });
  }
});

// ── Settings ──────────────────────────────────────────────────────────────────
app.get('/api/settings', requireAuth, (_req, res) => {
  return res.json({
    batchSize:    parseInt(process.env.BATCH_SIZE    || '10',    10),
    delayMinMs:   parseInt(process.env.DELAY_MIN_MS  || '45000', 10),
    delayMaxMs:   parseInt(process.env.DELAY_MAX_MS  || '90000', 10),
    batchPauseMs: parseInt(process.env.BATCH_PAUSE_MS|| '900000',10),
    adminNumber:  process.env.ADMIN_NUMBER || '',
    logLevel:     process.env.LOG_LEVEL || 'info',
    nodeEnv:      process.env.NODE_ENV  || 'production',
    deepseekModel:     process.env.DEEPSEEK_MODEL  || 'deepseek-chat',
    hasDeepseekKey:    !!process.env.DEEPSEEK_API_KEY,
    hasGeminiKey:      !!process.env.GEMINI_API_KEY,
    hasOpenRouterKey:  !!process.env.OPENROUTER_API_KEY,
  });
});

// ── Redirect root to dashboard ────────────────────────────────────────────────
app.get('/', (_req, res) => res.redirect('/dashboard'));

// ── 404 fallback ──────────────────────────────────────────────────────────────
app.use((_req, res) => res.status(404).json({ error: 'Not found' }));

// ── Start listening ───────────────────────────────────────────────────────────
export function startDashboardServer() {
  app.listen(DASHBOARD_PORT, '127.0.0.1', () => {
    logger.info(`🖥️  Dashboard server running at http://127.0.0.1:${DASHBOARD_PORT}/dashboard`);
  });
}

export default app;
