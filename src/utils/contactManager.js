/**
 * contactManager.js — Database access wrapper for contacts and messages
 * 
 * Interacts with the SQLite database to store and fetch contact modes,
 * profile metadata, and stateful conversation message histories.
 */

import db from './database.js';
import logger from './logger.js';

/**
 * Normalizes contact IDs to digit-only strings (stripping @c.us, @lid, etc.).
 * @param {string} contactId 
 * @returns {string}
 */
function normalizeId(contactId) {
  return contactId.trim().replace(/[^0-9]/g, '');
}

/**
 * Finds a contact by ID. If they don't exist, creates a new entry with defaults (is_paused = 1).
 * @param {string} contactId 
 * @returns {object} The contact record
 */
export function getOrCreateContact(contactId) {
  const cleanId = normalizeId(contactId);
  try {
    const selectStmt = db.prepare('SELECT * FROM contacts WHERE id = ?');
    let contact = selectStmt.get(cleanId);
    
    if (!contact) {
      const insertStmt = db.prepare('INSERT INTO contacts (id, is_paused) VALUES (?, 1)');
      insertStmt.run(cleanId);
      contact = selectStmt.get(cleanId);
      logger.debug(`👤  Created new contact record in database for ID: ${cleanId}`);
    }
    return contact;
  } catch (err) {
    logger.error(`❌  Failed to get/create contact for ${cleanId}:`, err);
    throw err;
  }
}

/**
 * Toggles a contact's communication mode (automated vs manual).
 * Updates 'is_paused' (1 for manual/paused, 0 for automated).
 * @param {string} contactId 
 * @param {'manual' | 'automated'} mode 
 */
export function setContactMode(contactId, mode) {
  const cleanId = normalizeId(contactId);
  getOrCreateContact(cleanId); // ensure record exists
  const isPaused = mode === 'manual' ? 1 : 0;
  try {
    const stmt = db.prepare('UPDATE contacts SET is_paused = ? WHERE id = ?');
    stmt.run(isPaused, cleanId);
    logger.info(`👤  Contact "${cleanId}" mode set to: ${mode} (is_paused = ${isPaused})`);
  } catch (err) {
    logger.error(`❌  Failed to set contact mode for ${cleanId}:`, err);
    throw err;
  }
}

/**
 * Retrieves the mode for a contact (defaults to 'manual').
 * @param {string} contactId 
 * @returns {'manual' | 'automated'}
 */
export function getContactMode(contactId) {
  const cleanId = normalizeId(contactId);
  try {
    const contact = getOrCreateContact(cleanId);
    return contact.is_paused === 1 ? 'manual' : 'automated';
  } catch (err) {
    logger.error(`❌  Failed to get contact mode for ${cleanId}:`, err);
    return 'manual'; // Fallback to safe default
  }
}

/**
 * Appends a conversation message to the history and updates the contact's timestamp.
 * @param {string} contactId 
 * @param {'user' | 'assistant' | 'system'} role 
 * @param {string} content 
 */
export function addMessageToHistory(contactId, role, content) {
  const cleanId = normalizeId(contactId);
  getOrCreateContact(cleanId); // ensure record exists
  const now = Date.now();
  try {
    // Insert message
    const insertStmt = db.prepare('INSERT INTO messages (contact_id, role, content, timestamp) VALUES (?, ?, ?, ?)');
    insertStmt.run(cleanId, role, content, now);

    // Update last_message_at
    const updateStmt = db.prepare('UPDATE contacts SET last_message_at = ? WHERE id = ?');
    updateStmt.run(now, cleanId);
    logger.debug(`✍️  Saved message (${role}) to history for contact ${cleanId}`);
  } catch (err) {
    logger.error(`❌  Failed to append message to history for ${cleanId}:`, err);
    throw err;
  }
}

/**
 * Retrieves the last N messages for a contact, ordered from oldest to newest.
 * @param {string} contactId 
 * @param {number} limit 
 * @returns {Array<{ role: string, content: string }>}
 */
export function getRecentMessages(contactId, limit = 15) {
  const cleanId = normalizeId(contactId);
  try {
    // Select last N messages in descending order (newest first)
    const stmt = db.prepare('SELECT role, content FROM messages WHERE contact_id = ? ORDER BY id DESC LIMIT ?');
    const rows = stmt.all(cleanId, limit);
    
    // Reverse array to return chronological order (oldest to newest)
    return rows.reverse();
  } catch (err) {
    logger.error(`❌  Failed to retrieve messages history for ${cleanId}:`, err);
    return [];
  }
}

/**
 * Retrieves facts/memories stored for a contact.
 * @param {string} contactId
 * @returns {string[]}
 */
export function getContactMemories(contactId) {
  const cleanId = normalizeId(contactId);
  try {
    const stmt = db.prepare('SELECT fact FROM memories WHERE contact_id = ? ORDER BY id ASC');
    const rows = stmt.all(cleanId);
    return rows.map(row => row.fact);
  } catch (err) {
    logger.error(`❌  Failed to retrieve memories for ${cleanId}:`, err);
    return [];
  }
}

/**
 * Adds a memory/fact for a contact.
 * @param {string} contactId
 * @param {string} fact
 * @param {string} category
 */
export function addMemory(contactId, fact, category) {
  const cleanId = normalizeId(contactId);
  getOrCreateContact(cleanId); // ensure record exists
  const now = Date.now();
  try {
    const stmt = db.prepare('INSERT INTO memories (contact_id, fact, category, created_at) VALUES (?, ?, ?, ?)');
    stmt.run(cleanId, fact, category || 'general', now);
    logger.info(`🧠  Saved long-term memory for contact ${cleanId}: "${fact}" (category: ${category || 'general'})`);
  } catch (err) {
    logger.error(`❌  Failed to save memory for ${cleanId}:`, err);
    throw err;
  }
}


