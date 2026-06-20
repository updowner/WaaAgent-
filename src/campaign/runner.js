/**
 * runner.js — Outbound Campaign Engine
 *
 * Orchestrates the full campaign lifecycle:
 *  1. Loads contacts
 *  2. Picks a random hook per contact (message rotation)
 *  3. Enforces human-like delays between messages (45–90s)
 *  4. Pauses 15 minutes after every 15 messages (batch cool-down)
 *  5. Skips numbers already registered on WhatsApp check failures gracefully
 */

import 'dotenv/config';
import { createWhatsAppClient } from '../whatsapp/whatsappClient.js';
import { loadContacts } from './contactLoader.js';
import { OPENING_HOOKS } from './hooks.js';
import { sleep, randomInt, randomPick, formatDuration, toWhatsAppId } from '../utils/helpers.js';
import logger from '../utils/logger.js';

// ── Config (from .env with sensible defaults) ──────────────────────────────────
const CONTACTS_FILE = process.env.CONTACTS_FILE || './data/contacts.txt';
const DELAY_MIN     = parseInt(process.env.DELAY_MIN_MS  || '45000',  10);
const DELAY_MAX     = parseInt(process.env.DELAY_MAX_MS  || '90000',  10);
const BATCH_SIZE    = parseInt(process.env.BATCH_SIZE    || '15',     10);
const BATCH_PAUSE   = parseInt(process.env.BATCH_PAUSE_MS|| '900000', 10);

async function runCampaign() {
  logger.info('═══════════════════════════════════════');
  logger.info('  🚀  WhatsApp Campaign Engine Starting');
  logger.info('═══════════════════════════════════════');

  const contacts = loadContacts(CONTACTS_FILE);

  if (contacts.length === 0) {
    logger.error('No contacts found. Aborting campaign.');
    process.exit(1);
  }

  const client = createWhatsAppClient();

  // Wait for client to be fully ready before sending anything
  await new Promise((resolve) => {
    client.on('ready', resolve);
    client.initialize();
  });

  logger.info(`📤  Starting campaign — ${contacts.length} contacts to process.`);
  logger.info(`⏱️   Delay: ${formatDuration(DELAY_MIN)}–${formatDuration(DELAY_MAX)} between messages`);
  logger.info(`🛑  Batch pause: ${formatDuration(BATCH_PAUSE)} after every ${BATCH_SIZE} messages`);

  let sentCount   = 0;
  let failedCount = 0;

  for (let i = 0; i < contacts.length; i++) {
    const number  = contacts[i];
    const chatId  = toWhatsAppId(number);
    const hook    = randomPick(OPENING_HOOKS);

    logger.info(`[${i + 1}/${contacts.length}] 📨  Sending to ${number}…`);

    try {
      // Verify the number exists on WhatsApp before sending
      const isRegistered = await client.isRegisteredUser(chatId);
      if (!isRegistered) {
        logger.warn(`   ⚠️  ${number} is NOT on WhatsApp — skipping.`);
        failedCount++;
        continue;
      }

      await client.sendMessage(chatId, hook);
      sentCount++;
      logger.info(`   ✅  Sent successfully. Total sent: ${sentCount}`);

    } catch (err) {
      logger.error(`   ❌  Failed to send to ${number}: ${err.message}`);
      failedCount++;
    }

    // ── Batch pause every N messages ────────────────────────────────────────
    if (sentCount > 0 && sentCount % BATCH_SIZE === 0 && i < contacts.length - 1) {
      logger.info(`\n🛑  BATCH PAUSE — Sent ${sentCount} messages. Cooling down for ${formatDuration(BATCH_PAUSE)}…\n`);
      await sleep(BATCH_PAUSE);
      logger.info('▶️  Resuming campaign.\n');
    } else if (i < contacts.length - 1) {
      // ── Human-like delay between messages ──────────────────────────────────
      const delay = randomInt(DELAY_MIN, DELAY_MAX);
      logger.info(`   ⏳  Next message in ${formatDuration(delay)}…`);
      await sleep(delay);
    }
  }

  // ── Campaign summary ───────────────────────────────────────────────────────
  logger.info('\n═══════════════════════════════════════');
  logger.info('  📊  Campaign Complete');
  logger.info(`  ✅  Sent:   ${sentCount}`);
  logger.info(`  ❌  Failed: ${failedCount}`);
  logger.info(`  📋  Total:  ${contacts.length}`);
  logger.info('═══════════════════════════════════════\n');

  await client.destroy();
  process.exit(0);
}

runCampaign().catch((err) => {
  logger.error('💥  Campaign engine crashed:', { err: err.message });
  process.exit(1);
});
