/**
 * mediaHandler.js — Media Vault & Function Calling interceptor
 *
 * Reads media_manifest.json, provides helpers to:
 *   1. Build a manifest summary for the AI system prompt
 *   2. Detect [ACTION: SEND_MEDIA: <key>] tags in AI responses
 *   3. Send the correct file via MessageMedia + return the clean text
 */

import fs from 'fs';
import path from 'path';
import pkg from 'whatsapp-web.js';
const { MessageMedia } = pkg;
import logger from '../utils/logger.js';

const MANIFEST_PATH = path.resolve('./assets/media_manifest.json');

// ── Load manifest ──────────────────────────────────────────────────────────────
function loadManifest() {
  try {
    const raw = fs.readFileSync(MANIFEST_PATH, 'utf-8');
    return JSON.parse(raw);
  } catch (err) {
    logger.warn('⚠️  media_manifest.json not found or invalid. Media vault disabled.');
    return {};
  }
}

let manifest = loadManifest();

/**
 * Reloads the manifest from disk (useful for hot-reload without restart).
 */
export function reloadManifest() {
  manifest = loadManifest();
  logger.info(`📦  Media manifest reloaded — ${Object.keys(manifest).length} items.`);
}

/**
 * Returns a human-readable summary of available media keys for the AI prompt.
 * @returns {string}
 */
export function buildManifestSummary() {
  const keys = Object.keys(manifest);
  if (keys.length === 0) return 'No media assets are currently available.';

  const lines = keys.map((key) => {
    const entry = manifest[key];
    const desc = entry.description || 'no description';
    return `  - Key: "${key}" → ${desc}`;
  });

  return `Available media assets:\n${lines.join('\n')}`;
}

// ── Action tag parser ──────────────────────────────────────────────────────────
// Matches: [ACTION: SEND_MEDIA: some_key]
const ACTION_REGEX = /\[ACTION:\s*SEND_MEDIA:\s*([^\]]+)\]/gi;

/**
 * Parses an AI response for media action tags.
 * @param {string} aiText  Raw AI response
 * @returns {{ mediaKeys: string[], cleanText: string }}
 */
export function parseMediaActions(aiText) {
  const mediaKeys = [];
  let match;

  while ((match = ACTION_REGEX.exec(aiText)) !== null) {
    mediaKeys.push(match[1].trim());
  }

  // Reset regex lastIndex for re-use
  ACTION_REGEX.lastIndex = 0;

  const cleanText = aiText.replace(ACTION_REGEX, '').trim();
  ACTION_REGEX.lastIndex = 0;

  return { mediaKeys, cleanText };
}

/**
 * Sends one or more media files then the remaining text to a WhatsApp chat.
 *
 * @param {import('whatsapp-web.js').Client} client
 * @param {string}   chatId    WhatsApp JID  e.g. "14155552671@c.us"
 * @param {string[]} mediaKeys Keys from the manifest
 * @param {string}   cleanText Text to send after media (may be empty)
 */
export async function sendMediaAndText(client, chatId, mediaKeys, cleanText) {
  for (const key of mediaKeys) {
    const entry = manifest[key];
    if (!entry) {
      logger.warn(`🔍  Media key "${key}" not found in manifest — skipping.`);
      continue;
    }

    const filePath = path.resolve(entry.path);
    if (!fs.existsSync(filePath)) {
      logger.warn(`📁  File not found on disk: ${filePath} — skipping.`);
      continue;
    }

    try {
      const media = MessageMedia.fromFilePath(filePath);
      const caption = entry.caption || '';
      await client.sendMessage(chatId, media, { caption });
      logger.info(`📤  Sent media "${key}" to ${chatId}`);
    } catch (err) {
      logger.error(`❌  Failed to send media "${key}"`, { err: err.message });
    }
  }

  if (cleanText) {
    await client.sendMessage(chatId, cleanText);
  }
}
