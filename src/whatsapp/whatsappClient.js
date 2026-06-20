/**
 * whatsappClient.js — WhatsApp client factory
 *
 * Initialises whatsapp-web.js with:
 *  - LocalAuth for persistent sessions across restarts
 *  - Puppeteer tuned for headless Linux/Docker (no sandbox, no dev/shm)
 *  - Headless "new" mode
 */

import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import pkg from 'whatsapp-web.js';
const { Client, LocalAuth } = pkg;
import qrcode from 'qrcode-terminal';
import logger from '../utils/logger.js';

/**
 * Resolves the best available Chromium/Chrome executable.
 * Priority: PUPPETEER_EXECUTABLE_PATH env → system chromium → Puppeteer's downloaded binary.
 */
function resolveChromiumPath() {
  // 1. Explicit override from environment
  if (process.env.PUPPETEER_EXECUTABLE_PATH) {
    logger.info(`🌐  Using Chromium from PUPPETEER_EXECUTABLE_PATH: ${process.env.PUPPETEER_EXECUTABLE_PATH}`);
    return process.env.PUPPETEER_EXECUTABLE_PATH;
  }

  // 2. Try common system chromium paths
  const candidates = [
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/snap/bin/chromium',
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        logger.info(`🌐  Using system Chromium at: ${p}`);
        return p;
      }
    } catch {}
  }

  // 3. Try `which chromium-browser` / `which chromium`
  for (const cmd of ['chromium-browser', 'chromium', 'google-chrome']) {
    try {
      const found = execSync(`which ${cmd} 2>/dev/null`, { stdio: ['pipe', 'pipe', 'ignore'] }).toString().trim();
      if (found) {
        logger.info(`🌐  Resolved Chromium via which: ${found}`);
        return found;
      }
    } catch {}
  }

  // 4. Fallback: let Puppeteer use its own downloaded binary
  logger.warn('⚠️  No system Chromium found. Using Puppeteer\'s downloaded binary.');
  logger.warn('   If it fails with missing libraries, run: apt-get install -y chromium-browser');
  return undefined;
}

/** @returns {Client} */
export function createWhatsAppClient() {
  // Clean up stale Chromium lock files if they exist (prevents Code 21 / profile in use errors)
  const authPath = process.env.WWEBJS_AUTH_PATH || '/app/.wwebjs_auth';
  const sessionDir = path.join(authPath, 'session');
  const locks = ['SingletonLock', 'SingletonCookie', 'SingletonSocket'];
  for (const lock of locks) {
    const lockPath = path.join(sessionDir, lock);
    try {
      fs.unlinkSync(lockPath);
      logger.info(`🧹  Removed stale Chromium ${lock} file/link.`);
    } catch (err) {
      if (err.code !== 'ENOENT') {
        logger.warn(`⚠️  Could not remove stale Chromium ${lock}:`, err.message);
      }
    }
  }

  const chromiumPath = resolveChromiumPath();

  const client = new Client({
    authStrategy: new LocalAuth({
      dataPath: process.env.WWEBJS_AUTH_PATH || '/app/.wwebjs_auth',
    }),

    puppeteer: {
      headless: true,
      executablePath: chromiumPath,
      args: [
        '--headless=new',
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-accelerated-2d-canvas',
        '--disable-gpu',
        '--no-first-run',
        '--no-zygote',
        '--single-process',
        '--disable-extensions',
      ],
    },
  });

  /* ── QR Code ─────────────────────────────────────────────── */
  client.on('qr', (qr) => {
    logger.info('📱  Scan the QR code below with WhatsApp:');
    qrcode.generate(qr, { small: true });
  });

  /* ── Auth events ─────────────────────────────────────────── */
  client.on('authenticated', () => {
    logger.info('✅  WhatsApp authenticated — session saved.');
  });

  client.on('auth_failure', (msg) => {
    logger.error(`❌  Auth failure: ${msg}`);
    process.exit(1);
  });

  client.on('ready', () => {
    logger.info('🚀  WhatsApp client is READY.');
  });

  client.on('disconnected', (reason) => {
    logger.warn(`⚠️  Client disconnected: ${reason}. Restarting…`);
    client.initialize().catch((err) => logger.error('Re-init failed:', err));
  });

  activeClient = client;
  return client;
}

export let activeClient = null;
