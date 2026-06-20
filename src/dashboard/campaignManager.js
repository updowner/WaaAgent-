/**
 * campaignManager.js — Campaign State Machine
 *
 * Manages the lifecycle of bulk WhatsApp campaigns from the dashboard.
 * Stores job state in SQLite and provides start/pause/stop control.
 */

import db from '../utils/database.js';
import logger from '../utils/logger.js';

/** @type {Map<number, { running: boolean, paused: boolean, aborted: boolean }>} */
const activeJobs = new Map();

/**
 * Creates a new campaign job in the database.
 * @param {{ name: string, numbers: string[], message: string, batchSize?: number, delayMinMs?: number, delayMaxMs?: number, batchPauseMs?: number }} opts
 * @returns {number} job id
 */
export function createCampaignJob(opts) {
  const now = Date.now();
  const stmt = db.prepare(`
    INSERT INTO campaign_jobs
      (name, status, numbers, message, batch_size, delay_min_ms, delay_max_ms, batch_pause_ms, total_count, created_at)
    VALUES (?, 'idle', ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const result = stmt.run(
    opts.name || `Campaign ${new Date(now).toLocaleString()}`,
    JSON.stringify(opts.numbers),
    opts.message,
    opts.batchSize    ?? 10,
    opts.delayMinMs   ?? 45000,
    opts.delayMaxMs   ?? 90000,
    opts.batchPauseMs ?? 900000,
    opts.numbers.length,
    now
  );
  return result.lastInsertRowid;
}

/**
 * Returns all campaign jobs ordered by created_at descending.
 */
export function listCampaignJobs() {
  return db.prepare('SELECT * FROM campaign_jobs ORDER BY created_at DESC').all();
}

/**
 * Returns a single campaign job by id.
 * @param {number} id
 */
export function getCampaignJob(id) {
  return db.prepare('SELECT * FROM campaign_jobs WHERE id = ?').get(id);
}

/**
 * Pauses a running campaign.
 * @param {number} jobId
 */
export function pauseCampaign(jobId) {
  const ctrl = activeJobs.get(jobId);
  if (ctrl) ctrl.paused = true;
  db.prepare("UPDATE campaign_jobs SET status = 'paused' WHERE id = ?").run(jobId);
  logger.info(`⏸️  Campaign ${jobId} paused.`);
}

/**
 * Resumes a paused campaign.
 * @param {number} jobId
 */
export function resumeCampaign(jobId) {
  const ctrl = activeJobs.get(jobId);
  if (ctrl) ctrl.paused = false;
  db.prepare("UPDATE campaign_jobs SET status = 'running' WHERE id = ?").run(jobId);
  logger.info(`▶️  Campaign ${jobId} resumed.`);
}

/**
 * Stops and aborts a campaign.
 * @param {number} jobId
 */
export function stopCampaign(jobId) {
  const ctrl = activeJobs.get(jobId);
  if (ctrl) { ctrl.aborted = true; ctrl.running = false; }
  db.prepare("UPDATE campaign_jobs SET status = 'stopped', completed_at = ? WHERE id = ?").run(Date.now(), jobId);
  activeJobs.delete(jobId);
  logger.info(`🛑  Campaign ${jobId} stopped.`);
}

/**
 * Runs a campaign job: sends messages with human-like delays, batching, and pause/stop support.
 * @param {number} jobId
 * @param {import('whatsapp-web.js').Client} whatsappClient
 */
export async function runCampaign(jobId, whatsappClient) {
  const job = getCampaignJob(jobId);
  if (!job) throw new Error(`Campaign job ${jobId} not found.`);

  if (activeJobs.has(jobId)) {
    throw new Error(`Campaign ${jobId} is already running.`);
  }

  const ctrl = { running: true, paused: false, aborted: false };
  activeJobs.set(jobId, ctrl);

  const numbers = JSON.parse(job.numbers || '[]');
  const startIndex = job.current_index || 0;

  db.prepare("UPDATE campaign_jobs SET status = 'running', started_at = ? WHERE id = ?").run(Date.now(), jobId);
  logger.info(`🚀  Campaign ${jobId} started — ${numbers.length} contacts, starting at index ${startIndex}.`);

  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  const randomInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;

  let sentCount  = job.sent_count  || 0;
  let failedCount = job.failed_count || 0;

  try {
    for (let i = startIndex; i < numbers.length; i++) {
      if (!ctrl.running || ctrl.aborted) break;

      // Wait while paused
      while (ctrl.paused && !ctrl.aborted) {
        await sleep(1000);
      }
      if (ctrl.aborted) break;

      const number = String(numbers[i]).replace(/[^0-9]/g, '');
      if (!number) { failedCount++; continue; }

      // Build WhatsApp JID
      const chatId = number.includes('@') ? number : `${number}@c.us`;

      logger.info(`[${i + 1}/${numbers.length}] 📨  Sending to ${number}…`);

      try {
        const isRegistered = await whatsappClient.isRegisteredUser(chatId).catch(() => false);
        if (!isRegistered) {
          logger.warn(`   ⚠️  ${number} is NOT on WhatsApp — skipping.`);
          failedCount++;
        } else {
          await whatsappClient.sendMessage(chatId, job.message);
          sentCount++;
          logger.info(`   ✅  Sent successfully. Total sent: ${sentCount}`);
        }
      } catch (err) {
        logger.error(`   ❌  Failed to send to ${number}: ${err.message}`);
        failedCount++;
      }

      // Persist progress after every message
      db.prepare(`
        UPDATE campaign_jobs SET sent_count = ?, failed_count = ?, current_index = ? WHERE id = ?
      `).run(sentCount, failedCount, i + 1, jobId);

      if (ctrl.aborted) break;

      // Batch pause every N messages
      if (sentCount > 0 && sentCount % job.batch_size === 0 && i < numbers.length - 1) {
        logger.info(`🛑  BATCH PAUSE — Sent ${sentCount} messages. Cooling down for ${job.batch_pause_ms}ms…`);
        db.prepare("UPDATE campaign_jobs SET status = 'batch_pause' WHERE id = ?").run(jobId);
        await sleep(job.batch_pause_ms);
        if (!ctrl.aborted) {
          db.prepare("UPDATE campaign_jobs SET status = 'running' WHERE id = ?").run(jobId);
          logger.info('▶️  Resuming campaign.');
        }
      } else if (i < numbers.length - 1) {
        const delay = randomInt(job.delay_min_ms, job.delay_max_ms);
        logger.info(`   ⏳  Next message in ${Math.round(delay / 1000)}s…`);
        await sleep(delay);
      }
    }
  } finally {
    if (!ctrl.aborted) {
      db.prepare("UPDATE campaign_jobs SET status = 'completed', completed_at = ? WHERE id = ?").run(Date.now(), jobId);
      logger.info(`✅  Campaign ${jobId} completed. Sent: ${sentCount}, Failed: ${failedCount}`);
    }
    activeJobs.delete(jobId);
  }
}
