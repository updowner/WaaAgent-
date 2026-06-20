/**
 * database.js — SQLite Database Connection and Schema Initialization
 *
 * Manages connections to whatsapp_agent.db and ensures all core schemas
 * (contacts, messages, memories, summaries, personas, product_info, campaign_jobs)
 * are defined on boot.
 */

import Database from 'better-sqlite3';
import path from 'path';
import logger from './logger.js';

const dbPath = path.resolve('./whatsapp_agent.db');
let db;

try {
  db = new Database(dbPath);

  // Enable WAL journal mode for concurrent read/write optimization
  db.pragma('journal_mode = WAL');
  logger.info(`🗄️  Connected to SQLite database at: ${dbPath}`);

  // ── Core tables ──────────────────────────────────────────────────────────────
  db.exec(`
    CREATE TABLE IF NOT EXISTS contacts (
      id TEXT PRIMARY KEY,
      name TEXT,
      is_paused INTEGER DEFAULT 1,
      mood TEXT,
      last_message_at INTEGER,
      proactive_enabled INTEGER DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contact_id TEXT,
      role TEXT,
      content TEXT,
      timestamp INTEGER,
      FOREIGN KEY(contact_id) REFERENCES contacts(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contact_id TEXT,
      fact TEXT,
      category TEXT,
      created_at INTEGER,
      FOREIGN KEY(contact_id) REFERENCES contacts(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS summaries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contact_id TEXT,
      summary TEXT,
      covers_up_to_message_id INTEGER,
      FOREIGN KEY(contact_id) REFERENCES contacts(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS personas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT,
      system_prompt TEXT NOT NULL DEFAULT '',
      icon TEXT DEFAULT '🤖',
      color TEXT DEFAULT '#6366f1',
      is_active INTEGER DEFAULT 0,
      created_at INTEGER,
      updated_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS product_info (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      content TEXT NOT NULL DEFAULT '',
      updated_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS campaign_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT,
      status TEXT DEFAULT 'idle',
      numbers TEXT,
      message TEXT,
      batch_size INTEGER DEFAULT 10,
      delay_min_ms INTEGER DEFAULT 45000,
      delay_max_ms INTEGER DEFAULT 90000,
      batch_pause_ms INTEGER DEFAULT 900000,
      sent_count INTEGER DEFAULT 0,
      failed_count INTEGER DEFAULT 0,
      total_count INTEGER DEFAULT 0,
      current_index INTEGER DEFAULT 0,
      created_at INTEGER,
      started_at INTEGER,
      completed_at INTEGER
    );
  `);

  // ── Migrations ───────────────────────────────────────────────────────────────
  try {
    const contactCols = db.prepare('PRAGMA table_info(contacts)').all();
    if (!contactCols.find(c => c.name === 'proactive_enabled')) {
      db.exec('ALTER TABLE contacts ADD COLUMN proactive_enabled INTEGER DEFAULT 1');
    }
    db.exec('UPDATE contacts SET proactive_enabled = 1 WHERE proactive_enabled IS NULL');
    logger.info('🗄️  Migrations applied successfully.');
  } catch (migErr) {
    logger.warn('⚠️  Migration warning:', migErr.message);
  }

  // ── Seed default persona if table is empty ──────────────────────────────────
  try {
    const personaCount = db.prepare('SELECT COUNT(*) as c FROM personas').get();
    if (personaCount.c === 0) {
      const now = Date.now();
      db.prepare(
        `INSERT INTO personas (name, description, system_prompt, icon, color, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
      ).run('Amjad', 'الشخصية الافتراضية — رجل سوري في دبي', 'DEFAULT_PERSONA', '👨', '#6366f1', now, now);
      logger.info('🗄️  Seeded default Amjad persona.');
    }
  } catch (seedErr) {
    logger.warn('⚠️  Could not seed default persona:', seedErr.message);
  }

  // ── Seed empty product_info if table is empty ────────────────────────────────
  try {
    const infoCount = db.prepare('SELECT COUNT(*) as c FROM product_info').get();
    if (infoCount.c === 0) {
      db.prepare('INSERT INTO product_info (content, updated_at) VALUES (?, ?)').run('', Date.now());
      logger.info('🗄️  Seeded empty product_info row.');
    }
  } catch (seedErr) {
    logger.warn('⚠️  Could not seed product_info:', seedErr.message);
  }

  logger.info('🗄️  Database schema initialized successfully.');
} catch (err) {
  logger.error('❌  Database initialization failed:', err);
  process.exit(1);
}

export default db;
