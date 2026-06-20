import db from '../utils/database.js';
import { getRecentMessages, setContactMode } from '../utils/contactManager.js';
import { messageVersions, activeTypingStates, sendWithHumanDelay } from './messageHandler.js';
import { getAIResponse } from '../ai/aiAgent.js';
import { parseMediaActions } from './mediaHandler.js';
import logger from '../utils/logger.js';

/**
 * Initializes the background proactive re-engagement scheduler.
 * Monitors active chats and triggers context-aware follow-ups when contacts go silent.
 *
 * @param {import('whatsapp-web.js').Client} client
 */
export function initProactiveScheduler(client) {
  // Proactive configuration from environment
  const proactiveDelayHours = parseFloat(process.env.PROACTIVE_DELAY_HOURS || '12');
  const proactiveDelayMinutes = process.env.PROACTIVE_DELAY_MINUTES ? parseFloat(process.env.PROACTIVE_DELAY_MINUTES) : null;
  const checkIntervalMinutes = parseFloat(process.env.PROACTIVE_CHECK_INTERVAL_MINUTES || '15');
  
  // Calculate delay threshold in milliseconds
  const delayThresholdMs = proactiveDelayMinutes !== null 
    ? proactiveDelayMinutes * 60 * 1000 
    : proactiveDelayHours * 60 * 60 * 1000;
  
  const checkIntervalMs = checkIntervalMinutes * 60 * 1000;
  
  logger.info('⏰  Proactive Re-engagement Scheduler initialized.');
  logger.info(`    - Scan Interval: ${checkIntervalMinutes} minutes`);
  logger.info(`    - Delay Threshold: ${proactiveDelayMinutes !== null ? proactiveDelayMinutes + ' minutes' : proactiveDelayHours + ' hours'}`);

  setInterval(async () => {
    try {
      logger.debug('⏰ Running proactive follow-up database scan...');
      
      // Query all contacts that are automated (not paused) and have proactive enabled
      const contacts = db.prepare('SELECT * FROM contacts WHERE is_paused = 0 AND proactive_enabled = 1').all();
      const now = Date.now();
      
      for (const contact of contacts) {
        const contactId = contact.id;
        const lastMessageAt = contact.last_message_at;
        
        if (!lastMessageAt) {
          continue; // No messages recorded yet
        }
        
        const silenceDurationMs = now - lastMessageAt;
        
        if (silenceDurationMs < delayThresholdMs) {
          continue; // Contact is still within the active conversation window
        }
        
        // Determine JID
        const suffix = contactId.length >= 15 ? '@lid' : '@c.us';
        const chatJid = `${contactId}${suffix}`;
        
        // Get the last 2 messages from history to check context
        const recent = getRecentMessages(chatJid, 2);
        if (recent.length === 0) {
          continue;
        }
        
        const latestMsg = recent[recent.length - 1];
        const secondLatestMsg = recent.length >= 2 ? recent[recent.length - 2] : null;
        
        let shouldTrigger = false;
        let aiInputMessage = '';
        let scenarioType = '';
        
        // SCENARIO A: Follow-up (last message was from Amjad/assistant, and the one before was from user or it's the only message)
        // This ensures we only double-text exactly once.
        if (latestMsg.role === 'assistant' && (secondLatestMsg === null || secondLatestMsg.role === 'user')) {
          shouldTrigger = true;
          aiInputMessage = 'PROACTIVE_FOLLOWUP';
          scenarioType = 'Follow-up';
        }
        
        // SCENARIO B: Failure Recovery (last message was from user, and bot has been silent for a long time)
        // Indicates a rate-limit/API error recovery.
        else if (latestMsg.role === 'user') {
          shouldTrigger = true;
          aiInputMessage = latestMsg.content;
          scenarioType = 'Recovery';
        }
        
        if (shouldTrigger) {
          logger.info(`⏰ [${scenarioType}] Proactive trigger matched for contact ${chatJid}. Silence duration: ${Math.round(silenceDurationMs / 60000)} minutes.`);
          
          // Let's call the AI and send the response asynchronously to not block the main database loop
          (async () => {
            try {
              const digitsKey = contactId;
              
              // Increment message version to ensure any pending/obsolete tasks are cancelled
              const currentVersion = (messageVersions[digitsKey] || 0) + 1;
              messageVersions[digitsKey] = currentVersion;
              
              // Get AI response
              const aiResult = await getAIResponse(chatJid, aiInputMessage);
              const { response, decision, decision_reason: decisionReason } = aiResult;
              
              // Verify version is still current before sending (user might have replied during API thinking time)
              if (messageVersions[digitsKey] !== currentVersion) {
                logger.info(`⏰ 🚫 Aborting proactive response for ${chatJid} (new message received during API call).`);
                return;
              }

              if (decision === 'IGNORE') {
                logger.info(`⏰ 🤫 AI decided to IGNORE proactive follow-up for ${chatJid}. Reason: "${decisionReason}"`);
                return;
              }

              if (decision === 'PAUSE') {
                logger.info(`⏰ ⏸️ AI decided to PAUSE bot for contact ${chatJid} during proactive follow-up. Reason: "${decisionReason}"`);
                setContactMode(chatJid, 'manual');
                return;
              }
              
              const { mediaKeys, cleanText } = parseMediaActions(response);
              const chat = await client.getChatById(chatJid);
              
              logger.info(`⏰ 📤 Dispatching proactive [${scenarioType}] response to ${chatJid}`);
              await sendWithHumanDelay(client, chat, chatJid, cleanText, mediaKeys, currentVersion);
              logger.info(`⏰ ✅ Proactive response sent to ${chatJid}`);
            } catch (aiErr) {
              logger.error(`❌ Proactive follow-up failed for contact ${chatJid}:`, aiErr.message || aiErr);
            }
          })();
        }
      }
    } catch (err) {
      logger.error('❌ Error in proactive scheduler interval:', err);
    }
  }, checkIntervalMs);
}
