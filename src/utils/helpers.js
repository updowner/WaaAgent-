/**
 * helpers.js — Utility and Helper Functions
 * 
 * Includes the humanizing typo engine to simulate realistic typing errors.
 */

import logger from './logger.js';

/**
 * Applies natural human-like typos to the given text based on common slips
 * and random character-level mutations.
 * 
 * @param {string} text  The input text
 * @param {number} rate  The probability rate of applying typos (default 0.3)
 * @returns {string}     The modified text with typos
 */
export function applyTypos(text, rate = 0.3) {
  if (!text || rate <= 0) return text;

  // Dictionary of common Arabic typos / keyboard slips
  const arabicTypos = {
    'شكراً': 'شكرن',
    'شكرًا': 'شكرن',
    'لكن': 'لاكن',
    'هذا': 'هدا',
    'هذه': 'هدي',
    'الجمعة': 'الجمعه',
    'أنا': 'انا',
    'أنت': 'انت',
    'إليك': 'اليك',
    'على': 'علي',
    'معك': 'ماك',
    'التفاصيل': 'التافصيل',
    'الخدمة': 'الخدمه',
    'بإذن': 'باذن',
    'إن شاء الله': 'ان شاء الله',
    'أهلاً': 'اهلن',
  };

  // Split text by whitespace to process word by word while keeping spaces
  const words = text.split(/(\s+)/);

  const modifiedWords = words.map((word) => {
    // Skip empty strings or whitespace-only strings
    if (!word || /^\s+$/.test(word)) return word;

    // Separate punctuation at the end of the word (e.g. "شكراً،" or "لكن؟")
    const cleanWord = word.replace(/[.,\/#!$%\^&\*;:{}=\-_`~()؟?]/g, '');
    const punctuation = word.slice(cleanWord.length);

    // 1. Dictionary-level word replacement
    if (arabicTypos[cleanWord] && Math.random() < rate) {
      return arabicTypos[cleanWord] + punctuation;
    }

    // 2. Character-level layout mutation (for words longer than 3 characters)
    // Scaled by rate to prevent excessive unreadability (typo rate around rate * 0.05 per char)
    if (Math.random() < rate) {
      const charArray = cleanWord.split('');
      if (charArray.length > 3) {
        const index = Math.floor(Math.random() * (charArray.length - 2)) + 1; // avoid first and last char
        const rand = Math.random();

        if (rand < 0.4) {
          // Swap adjacent characters (e.g. "تواصل" -> "تاوصل")
          const temp = charArray[index];
          charArray[index] = charArray[index + 1];
          charArray[index + 1] = temp;
        } else if (rand < 0.7) {
          // Duplicate a character (e.g. "تفاصيل" -> "تفااصيل")
          charArray.splice(index, 0, charArray[index]);
        } else {
          // Omit a character (e.g. "تفاصيل" -> "تفايل")
          charArray.splice(index, 1);
        }
        return charArray.join('') + punctuation;
      }
    }

    return word;
  });

  return modifiedWords.join('');
}
