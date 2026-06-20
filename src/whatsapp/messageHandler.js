/**
 * messageHandler.js — Inbound Message Router
 *
 * Handles every incoming WhatsApp message:
 *  1. Ignores group chats, status updates, and bot's own messages
 *  2. Sends the user's text to the Gemini AI agent
 *  3. Parses the AI response for [ACTION: SEND_MEDIA: key] tags
 *  4. Dispatches media files via the media handler
 *  5. Sends the remaining text back to the user
 */

import { getAIResponse } from '../ai/aiAgent.js';
import { parseMediaActions, sendMediaAndText } from './mediaHandler.js';
import { getContactMode, setContactMode, getRecentMessages } from '../utils/contactManager.js';
import { applyTypos } from '../utils/helpers.js';
import logger from '../utils/logger.js';

export const activeTypingStates = {}; // digitsKey -> boolean (is customer typing)
export const messageVersions = {};   // digitsKey -> number (latest incoming message version)

/**
 * Registers the inbound message listener on a WhatsApp client.
 * @param {import('whatsapp-web.js').Client} client
 */
export function registerMessageHandler(client) {
  client.on('message', async (msg) => {
    try {
      // ── Ignore non-relevant message sources ──────────────────────────────
      if (msg.fromMe)              return;   // bot's own outbound messages
      if (msg.isStatus)            return;   // WhatsApp status updates
      if (msg.from.endsWith('@g.us')) return; // group chats (opt-in separately)

      const chatId  = msg.from;
      const body    = msg.body?.trim();

      if (!body) return; // ignore empty / media-only incoming messages

      // ── Admin commands check ─────────────────────────────────────────────
      const adminConfig = process.env.ADMIN_NUMBER || '';
      const adminNumbers = adminConfig
        .split(',')
        .map((num) => num.trim().replace(/[^0-9]/g, ''))
        .filter((num) => num && num !== 'your_admin_phone_number_here');

      if (adminNumbers.length > 0) {
        const contact = await msg.getContact();
        let senderNumber = contact.number || msg.from.split('@')[0];

        try {
          if (msg.from.endsWith('@lid') && typeof client.getContactLidAndPhone === 'function') {
            const lidInfo = await client.getContactLidAndPhone([msg.from]);
            if (lidInfo && lidInfo[0] && lidInfo[0].pn) {
              senderNumber = lidInfo[0].pn;
            }
          }
        } catch (err) {
          logger.debug('LID to phone number resolution failed:', err.message);
        }

        const cleanSender = senderNumber?.replace(/[^0-9]/g, '');
        const isFromAdmin = adminNumbers.some(
          (adminNum) => cleanSender === adminNum || msg.from.startsWith(adminNum)
        );
        
        if (isFromAdmin) {
          const isBlockCmd = body.startsWith('!pause ') || body.startsWith('!block ') || body.startsWith('!remove ');
          const isAllowCmd = body.startsWith('!resume ') || body.startsWith('!allow ') || body.startsWith('!add ');
          
          if (isBlockCmd || isAllowCmd) {
            const targetNum = body.split(' ')[1]?.trim();
            if (targetNum) {
              const targetJid = targetNum.includes('@') ? targetNum : `${targetNum}@c.us`;
              const mode = isAllowCmd ? 'automated' : 'manual';
              setContactMode(targetJid, mode);
              
              const digits = targetJid.replace(/[^0-9]/g, '');
              if (isAllowCmd) {
                delete activeTypingStates[digits]; // Reset any typing blocks
                messageVersions[digits] = (messageVersions[digits] || 0) + 1; // Bump version
              }
              
              const emoji = isAllowCmd ? '▶️' : '⏸️';
              const verb = isAllowCmd ? 'ALLOWED' : 'BLOCKED';
              await client.sendMessage(chatId, `${emoji}  Bot automated responses ${verb} for ${targetJid}.`);
              logger.info(`👑  Admin command: ${verb.toLowerCase()} bot for ${targetJid}`);
              
              // If it's ALLOW/RESUME, and the history is empty, automatically trigger the first message!
              if (isAllowCmd) {
                try {
                  const history = getRecentMessages(targetJid, 5);
                  if (history.length === 0) {
                    logger.info(`✨ Starting conversation with new contact ${targetJid}`);
                    setTimeout(async () => {
                      try {
                        const latestVersion = messageVersions[digits] || 0;
                        const response = await getAIResponse(targetJid, 'INITIATE_CONVERSATION');
                        const { mediaKeys, cleanText } = parseMediaActions(response);
                        const chat = await client.getChatById(targetJid);
                        await sendWithHumanDelay(client, chat, targetJid, cleanText, mediaKeys, latestVersion);
                      } catch (err) {
                        logger.error(`❌ Failed to send initiating message to ${targetJid}:`, err);
                      }
                    }, 2000);
                  }
                } catch (histErr) {
                  logger.error(`❌ Failed checking history for initiation:`, histErr);
                }
              }
              return;
            }
          }
        }
      }

      // ── Contact automated mode check ─────────────────────────────────────
      const consumerContact = await msg.getContact();
      let consumerPhone = consumerContact.number || chatId.split('@')[0];

      try {
        if (chatId.endsWith('@lid') && typeof client.getContactLidAndPhone === 'function') {
          const lidInfo = await client.getContactLidAndPhone([chatId]);
          if (lidInfo && lidInfo[0] && lidInfo[0].pn) {
            consumerPhone = lidInfo[0].pn;
          }
        }
      } catch (err) {
        logger.debug('LID to phone number resolution failed:', err.message);
      }

      const cleanConsumerPhone = consumerPhone?.replace(/[^0-9]/g, '');
      const rawJidDigits = chatId.replace(/[^0-9]/g, '');

      // Respond ONLY if contact is explicitly allowed ('automated')
      const isAllowed = getContactMode(cleanConsumerPhone) === 'automated' || getContactMode(rawJidDigits) === 'automated';

      if (!isAllowed) {
        logger.info(`🔇  Ignored message from ${chatId} (contact is not on the allowed list)`);
        return;
      }

      const digitsKey = chatId.replace(/[^0-9]/g, '');
      // Bump message version to immediately abort any pending older response tasks
      const currentVersion = (messageVersions[digitsKey] || 0) + 1;
      messageVersions[digitsKey] = currentVersion;

      logger.info(`📩  Incoming from ${chatId}: "${body.slice(0, 80)}" (Version: ${currentVersion})`);

      // ── Get AI response ───────────────────────────────────────────────────
      const aiResult = await getAIResponse(chatId, body);
      const { response: aiRaw, decision, decision_reason: decisionReason } = aiResult;

      // Check if version is still current before sending (user might have sent another message during API think time)
      if (messageVersions[digitsKey] !== currentVersion) {
        logger.info(`🚫 Aborting response generation for ${chatId} (new message received during API call)`);
        return;
      }

      if (decision === 'IGNORE') {
        logger.info(`🤫  AI decided to IGNORE message from ${chatId}. Reason: "${decisionReason}"`);
        return;
      }

      if (decision === 'PAUSE') {
        logger.info(`⏸️  AI decided to PAUSE bot for contact ${chatId}. Reason: "${decisionReason}"`);
        setContactMode(chatId, 'manual');
        
        // Notify the Admin about the manual takeover trigger
        try {
          const adminConfig = process.env.ADMIN_NUMBER || '';
          const adminNumbers = adminConfig
            .split(',')
            .map((num) => num.trim().replace(/[^0-9]/g, ''))
            .filter((num) => num && num !== 'your_admin_phone_number_here');

          for (const adminNum of adminNumbers) {
            const adminJid = adminNum.length >= 15 ? `${adminNum}@lid` : `${adminNum}@c.us`;
            await client.sendMessage(
              adminJid,
              `⏸️  *Takeover Alert*:\nBot has been *PAUSED (Manual Mode)* for contact *${chatId.split('@')[0]}*.\n\n*Takeover Reason:* "${decisionReason}"\n*User's Last Message:* "${body}"`
            ).catch(() => {});
          }
        } catch (adminErr) {
          logger.error('Failed to notify admin of pause decision:', adminErr.message);
        }
        return;
      }

      // ── Parse for media action tags ───────────────────────────────────────
      const { mediaKeys, cleanText } = parseMediaActions(aiRaw);

      const chat = await msg.getChat();
      await sendWithHumanDelay(client, chat, chatId, cleanText, mediaKeys, currentVersion);

      logger.info(`📤  Replied to ${chatId}`);

    } catch (err) {
      logger.error('❌  Error in message handler:', err);
      // We fail silently and do not send fallback messages.
      // This ensures the user does not get spammed with generic error messages when the API is rate-limited.
    }
  });

  // Listen to typing state changes from the CUSTOMER
  client.on('chat_state_changed', (chatState) => {
    if (!chatState.isMe) {
      const chatId = chatState.chatId;
      if (!chatId || chatId.endsWith('@g.us')) return;
      
      const digits = chatId.replace(/[^0-9]/g, '');
      const isTyping = chatState.state === 'typing' || chatState.state === 'recording';
      activeTypingStates[digits] = isTyping;
      logger.debug(`💬 Customer typing state for ${chatId}: ${chatState.state} (isTyping: ${isTyping})`);
    }
  });

  logger.info('👂  Inbound message handler registered.');
}

/**
 * Sends a message (or multiple message segments) to a contact with human-like delays.
 * Calculates dynamic thinking and typing times based on text length and splits segments.
 *
 * @param {import('whatsapp-web.js').Client} client
 * @param {import('whatsapp-web.js').Chat} chat
 * @param {string} chatId
 * @param {string} cleanText
 * @param {string[]} mediaKeys
 * @param {number} [msgVersion=null]
 */
export async function sendWithHumanDelay(client, chat, chatId, cleanText, mediaKeys = [], msgVersion = null) {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const digitsKey = chatId.replace(/[^0-9]/g, '');

  const checkVersion = () => {
    if (msgVersion !== null && messageVersions[digitsKey] !== msgVersion) {
      logger.info(`🚫 Aborting obsolete response segments for ${chatId} (new message received).`);
      return false;
    }
    return true;
  };

  // 1. If there is media, send it first
  if (mediaKeys.length > 0) {
    if (!checkVersion()) return;
    logger.info(`🎬  AI triggered media: [${mediaKeys.join(', ')}] for ${chatId}`);
    // We send media keys using the existing sendMediaAndText helper, but with empty text
    await sendMediaAndText(client, chatId, mediaKeys, '');
    // Wait a brief moment after media before starting the text replies
    await sleep(1500 + Math.random() * 1000);
  }

  // 2. Split response into separate message segments (by "/" or newlines)
  const parts = cleanText
    .split(/[\/\n]+/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    return;
  }

  // 3. Send each text segment with typing simulation
  for (let i = 0; i < parts.length; i++) {
    if (!checkVersion()) return;

    // Wait if the customer is currently typing
    while (activeTypingStates[digitsKey]) {
      logger.info(`⏳ Customer ${chatId} is typing. Bot is waiting for them to stop...`);
      await sleep(1500);
      if (!checkVersion()) return;
    }

    const part = applyTypos(parts[i]); // apply typos to this segment
    const len = part.length;

    // Thinking/Pause gap
    const basePause = i === 0 ? 500 : 1200;
    const variablePause = i === 0 ? Math.random() * 800 : 800 + Math.random() * 1200;
    const thinkingDelay = basePause + variablePause;

    logger.debug(`⏳  Thinking delay before segment ${i + 1}/${parts.length}: ${Math.round(thinkingDelay)}ms`);
    
    // Sleep thinking delay in chunks to allow typing interrupt detection
    let thoughtMs = 0;
    while (thoughtMs < thinkingDelay) {
      if (!checkVersion()) return;
      const chunk = Math.min(300, thinkingDelay - thoughtMs);
      await sleep(chunk);
      thoughtMs += chunk;
      
      // Wait if the customer starts typing during our pause
      while (activeTypingStates[digitsKey]) {
        logger.info(`⏳ Customer ${chatId} is typing. Bot is waiting for them to stop...`);
        await sleep(1500);
        if (!checkVersion()) return;
      }
    }

    // Calculate typing speed based on character length
    const charSpeed = 70 + Math.random() * 40;
    let typingDuration = len * charSpeed;

    // Clamp typing duration: min 1.2s, max 7s
    typingDuration = Math.min(7000, Math.max(1200, typingDuration));

    logger.info(`⌨️   Simulating typing for segment ${i + 1}/${parts.length} ("${part.slice(0, 30)}…", ${len} chars) -> duration: ${Math.round(typingDuration)}ms`);

    // Show typing state
    await chat.sendStateTyping().catch(() => {});

    // Sleep typing duration in chunks to allow interrupts
    let typedMs = 0;
    while (typedMs < typingDuration) {
      if (!checkVersion()) {
        await chat.clearState().catch(() => {});
        return;
      }

      // If user starts typing while we are typing, we pause our typing and wait
      if (activeTypingStates[digitsKey]) {
        logger.info(`⏳ Customer ${chatId} started typing while bot was typing. Pausing...`);
        await chat.clearState().catch(() => {}); // Stop showing "typing" state
        while (activeTypingStates[digitsKey]) {
          await sleep(1500);
          if (!checkVersion()) return;
        }
        await chat.sendStateTyping().catch(() => {}); // Resume typing state
      }

      const chunk = Math.min(400, typingDuration - typedMs);
      await sleep(chunk);
      typedMs += chunk;
    }

    await chat.clearState().catch(() => {});

    // Send the message segment
    if (!checkVersion()) return;
    await client.sendMessage(chatId, part);
    logger.info(`📤  Sent segment ${i + 1}/${parts.length} to ${chatId}`);
  }
}
