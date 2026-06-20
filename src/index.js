/**
 * index.js — Application Entry Point
 *
 * Boots the WhatsApp AI Agent:
 *  1. Validates environment variables
 *  2. Creates the WhatsApp client
 *  3. Registers the inbound message handler
 *  4. Initialises the client (triggers QR code on first run)
 *  5. Attaches graceful shutdown hooks
 */

import 'dotenv/config';
import { createWhatsAppClient } from './whatsapp/whatsappClient.js';
import { registerMessageHandler } from './whatsapp/messageHandler.js';
import { initProactiveScheduler } from './whatsapp/proactiveScheduler.js';
import { startDashboardServer, setWhatsAppClient } from './dashboard/server.js';
import logger from './utils/logger.js';

// ── Environment validation ─────────────────────────────────────────────────────
function validateEnv() {
  const hasAPIKey = !!(process.env.DEEPSEEK_API_KEY || process.env.GEMINI_API_KEY || process.env.OPENROUTER_API_KEY);

  if (!hasAPIKey) {
    logger.error('❌  Missing required environment variables. Please set at least one API key in .env: DEEPSEEK_API_KEY, GEMINI_API_KEY, or OPENROUTER_API_KEY.');
    logger.error('    Copy .env.example to .env and fill in the values.');
    process.exit(1);
  }
}

// ── Bootstrap ──────────────────────────────────────────────────────────────────
async function main() {
  logger.info('╔══════════════════════════════════════════╗');
  logger.info('║   WhatsApp AI Agent Engine  v1.0.0       ║');
  logger.info('╚══════════════════════════════════════════╝');

  validateEnv();

  const client = createWhatsAppClient();

  // Register all event-driven handlers before initializing
  registerMessageHandler(client);

  // Pass the live WhatsApp client to the dashboard server
  setWhatsAppClient(client);

  // Start the dashboard HTTP server FIRST (works even if WhatsApp client fails)
  startDashboardServer();

  // Start the proactive re-engagement background scheduler
  initProactiveScheduler(client);

  // Start the WhatsApp session (non-blocking — dashboard stays up even if this fails)
  client.initialize().catch((err) => {
    logger.error('❌  WhatsApp client initialization failed:', err.message);
    logger.warn('⚠️  Dashboard is still running. Fix the Chromium issue and restart.');
  });

  // ── Graceful shutdown ────────────────────────────────────────────────────────
  const shutdown = async (signal) => {
    logger.info(`\n⚙️  Received ${signal}. Shutting down gracefully…`);
    try {
      await client.destroy();
      logger.info('✅  WhatsApp client destroyed. Goodbye!');
    } catch (err) {
      logger.error('Error during shutdown:', err);
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT',  () => shutdown('SIGINT'));

  process.on('unhandledRejection', (reason) => {
    logger.error('🔥  Unhandled Promise Rejection:', reason);
  });

  process.on('uncaughtException', (err) => {
    logger.error('🔥  Uncaught Exception:', err);
    process.exit(1);
  });
}

main().catch((err) => {
  logger.error('💥  Fatal startup error:', err);
  process.exit(1);
});
