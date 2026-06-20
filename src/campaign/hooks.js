/**
 * hooks.js — Outbound Campaign Message Hooks
 *
 * An array of 5 diverse opening messages (hooks) used by the campaign engine.
 * The engine randomly selects one per contact for message rotation (anti-ban).
 *
 * Customize these to match your product/service tone.
 */

export const OPENING_HOOKS = [
  // Hook 1 — Curiosity
  `Hey! 👋 Quick question — are you currently looking for ways to grow your business online? I came across something that might genuinely help. No pitches, just a quick chat if you're open to it.`,

  // Hook 2 — Social proof
  `Hi there! We've been helping businesses like yours scale their reach without the usual hassle. Just wanted to reach out personally and see if it's something you'd find useful. Worth a 2-minute look? 😊`,

  // Hook 3 — Problem-first
  `Hey! Are you finding it harder to get consistent leads lately? You're definitely not alone — and there's actually a smarter way to approach it. Mind if I share what's been working for others?`,

  // Hook 4 — Exclusive angle
  `Hi! 👋 We're quietly rolling out early access to something we've been building for the past year. I reached out to you specifically because I think it's a strong fit. Would love to hear your thoughts if you have a few minutes.`,

  // Hook 5 — Direct value
  `Hello! I'll keep this short — we help businesses automate their customer follow-up and actually close more deals with less effort. If that sounds interesting, I'd love to show you how it works. 🚀`,
];
