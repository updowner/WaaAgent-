/**
 * contactLoader.js — Reads and validates the contacts list
 *
 * Supports:
 *  - Plain text files (one number per line)
 *  - Numbers in any format — strips to E.164 digits automatically
 *  - Skips blank lines and comment lines (# prefixed)
 */

import fs from 'fs';
import path from 'path';
import logger from '../utils/logger.js';

/**
 * Loads contacts from a plain-text file.
 * @param {string} filePath  Absolute or relative path to the contacts file
 * @returns {string[]}       Array of clean phone numbers (digits only, no country code zero)
 */
export function loadContacts(filePath) {
  const resolved = path.resolve(filePath);

  if (!fs.existsSync(resolved)) {
    logger.error(`❌  Contacts file not found: ${resolved}`);
    process.exit(1);
  }

  const raw = fs.readFileSync(resolved, 'utf-8');
  const lines = raw.split(/\r?\n/);

  const contacts = lines
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .map((line) => line.replace(/\D/g, '').replace(/^0+/, ''))   // normalize
    .filter((num) => {
      if (num.length < 7 || num.length > 15) {
        logger.warn(`⚠️  Skipping invalid number: "${num}"`);
        return false;
      }
      return true;
    });

  logger.info(`📋  Loaded ${contacts.length} valid contacts from ${resolved}`);
  return contacts;
}
