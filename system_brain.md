# WhatsApp AI Agent Engine — System Brain

This document provides a comprehensive overview of the current system architecture, configurations, modifications, and troubleshooting fixes. It serves as context for any AI model to understand the codebase state accurately.

---

## 1. Project Overview & Architecture
The project is a **WhatsApp AI Agent Engine** built using Node.js with **ECMAScript Modules (ESM)**. 

### Core Flow:
1. **Bootstrapping (`src/index.js`)**: Validates environment configs, instantiates the WhatsApp client, registers event-driven listeners, and starts the WhatsApp session.
2. **WhatsApp Client (`src/whatsapp/whatsappClient.js`)**: Configures `whatsapp-web.js` with `LocalAuth` and Puppeteer arguments tailored for Docker/Linux.
3. **Inbound Router (`src/whatsapp/messageHandler.js`)**: Detects incoming direct messages (excluding groups, status updates, and bot's own replies), requests responses from the AI agent, parses media actions, and responds.
4. **AI integration (`src/ai/aiAgent.js`)**: Formulates the system instructions, maintains stateful conversation history in-memory (`Map` of arrays), and retrieves completions.
5. **Media Handler (`src/whatsapp/mediaHandler.js`)**: Evaluates responses for action tags (e.g., `[ACTION: SEND_MEDIA: <key>]`), loads media definitions from `assets/media_manifest.json`, and sends the requested file along with the clean response text.

---

## 2. Key Changes & Resolved Issues

### A. ESM Named Import Syntax Errors
`whatsapp-web.js` is a CommonJS module. Attempting to use named ES imports like `import { Client, LocalAuth } from 'whatsapp-web.js'` in ESM Node.js caused a startup crash.
*   **Fix**: Modified all imports of `whatsapp-web.js` in `src/whatsapp/whatsappClient.js` and `src/whatsapp/mediaHandler.js` to default imports:
    ```javascript
    import pkg from 'whatsapp-web.js';
    const { Client, LocalAuth, MessageMedia } = pkg;
    ```

### B. AI Engine Migration (Gemini ➔ DeepSeek)
Replaced Google Gemini (`@google/generative-ai`) with DeepSeek as the primary AI provider.
*   **SDK Used**: `openai` SDK configured with DeepSeek's parameters:
    *   `baseURL`: `https://api.deepseek.com`
    *   `apiKey`: `process.env.DEEPSEEK_API_KEY`
    *   `model`: `process.env.DEEPSEEK_MODEL || 'deepseek-chat'`
*   **Memory Management**: Implemented manual conversation history array arrays (matching OpenAI's `{ role: 'system' | 'user' | 'assistant', content: string }` schemas) stored in the `conversationStore` Map, preserving stateless chat completions history.

### C. Docker Permission Issues (EACCES)
Because host VPS directories are owned by `root`, the container (which ran as non-root user `node`) encountered permission denied errors when creating `/app/.wwebjs_auth/session`.
*   **Fix**: Configured `user: "root"` in `docker-compose.yml` under the `whatsapp-agent` service to match the host root UID/GID.

### D. Chromium Profile Lock Crashes (Code 21)
Abrupt container restarts left behind stale `SingletonLock` links under `/app/.wwebjs_auth/session/SingletonLock`. On Linux, these are created as **symbolic links** and become **broken symlinks** when the process dies. In Node.js, `fs.existsSync()` returns `false` for broken symlinks, causing standard existence-checks to fail while Chromium still sees the file and refuses to boot.
*   **Fix**: Added programmatic direct unlinking in `src/whatsapp/whatsappClient.js` for Chromium locks on startup (ignoring `ENOENT` if the file doesn't exist):
    ```javascript
    const sessionDir = '/app/.wwebjs_auth/session';
    const locks = ['SingletonLock', 'SingletonCookie', 'SingletonSocket'];
    for (const lock of locks) {
      const lockPath = path.join(sessionDir, lock);
      try {
        fs.unlinkSync(lockPath);
      } catch (err) {
        if (err.code !== 'ENOENT') {
          logger.warn(`Could not remove stale Chromium ${lock}:`, err.message);
        }
      }
    }
    ```

### E. swallow/Invisible Console Error Logs
Console logging formatting in winston discarded metadata objects (like `{ err: err.message }`) when rendering logs in non-production environments.
*   **Fix**: Updated `prettyFormat` in `src/utils/logger.js` to serialize and print custom metadata object keys. We also updated error catch handlers across `src/index.js`, `src/whatsapp/messageHandler.js`, `src/whatsapp/whatsappClient.js`, and `src/ai/aiAgent.js` to pass raw `Error` objects directly to `logger.error` to print complete stack traces.

### F. Contact Response Control & Admin Commands
Added features to pause/resume automated AI responses for specific contact conversations via WhatsApp administrator commands.
*   **Integration**: Intercepts inbound messages in `src/whatsapp/messageHandler.js` to:
    1. Listen to messages from `process.env.ADMIN_NUMBER`.
    2. Route `!allow <number>` / `!add <number>` / `!resume <number>` (set mode to `'automated'`) and `!block <number>` / `!remove <number>` / `!pause <number>` (set mode to `'manual'`) admin control commands.
    3. Block AI generation when a contact is not explicitly allowed.

### G. State Persistence Migration (JSON ➔ SQLite)
Migrated state persistence and conversation memory from in-memory Maps and `contact_control.json` to an SQLite database utilizing `better-sqlite3`.
*   **Database Utility**: Created `src/utils/database.js` to open `whatsapp_agent.db` and initialize schemas (`contacts`, `messages`, `memories`, `summaries`) on startup.
*   **Contact Manager**: Rewrote `src/utils/contactManager.js` to handle queries and mutations against contacts, modes, and conversation message tables.
*   **Context Window**: Modified `src/ai/aiAgent.js` to query the SQLite database for the last 15 messages of a contact on each response generation, eliminating local memory maps and keeping history capped to avoid token overflow.

---

## 3. Directory Layout & Key Files

```
whatsapp-agentN/
├── Dockerfile                  # Slim Node 20 runtime image with chromium installed
├── docker-compose.yml          # Container configuration (running as root with bind mounts)
├── package.json                # Dependencies (includes 'openai', 'better-sqlite3', 'node-cron', and 'whatsapp-web.js')
├── .env.example                # Config templates containing DEEPSEEK_API_KEY
├── whatsapp_agent.db           # Persistent SQLite database file
├── system_brain.md             # This document
├── assets/
│   └── media_manifest.json     # Declarations mapping keys (e.g. promo_video) to file paths
├── src/
│   ├── index.js                # App bootstrap & validation
│   ├── ai/
│   │   └── aiAgent.js          # DeepSeek client logic & database history loader
│   ├── utils/
│   │   ├── logger.js           # Winston logger with meta-printing capabilities
│   │   ├── database.js         # SQLite database connection & schema initialization
│   │   └── contactManager.js   # Database wrappers for contacts and message histories
│   └── whatsapp/
│       ├── whatsappClient.js   # Client setup, Chromium launch args, lock unlinking
│       ├── messageHandler.js   # Incoming messages filter, admin commands & mode filters
│       └── mediaHandler.js     # Media parser & sender
```

---

## 4. Current Environment Variables

| Variable | Default Value | Description |
| :--- | :--- | :--- |
| `DEEPSEEK_API_KEY` | *(Required)* | Your DeepSeek API key |
| `DEEPSEEK_MODEL` | `deepseek-chat` | DeepSeek model name |
| `GEMINI_API_KEY` | *(Optional)* | Gemini API key (fallback provider) |
| `OPENROUTER_API_KEY` | *(Optional)* | OpenRouter API key (fallback provider) |
| `ADMIN_NUMBER` | *(Optional)* | WhatsApp admin JID/phone number for command control (e.g. `14155552671`) |
| `LOG_LEVEL` | `info` | Logs filtering level (`debug`, `info`, `warn`, `error`) |
| `NODE_ENV` | `production` / `development` | Determines logging output structure (JSON or Pretty-print) |
| `CONTACTS_FILE` | `./data/contacts.txt` | Path to campaign target contacts list |
| `PUPPETEER_EXECUTABLE_PATH` | `/usr/bin/chromium` | Path to chromium inside Docker container |
| `DASHBOARD_PORT` | `3001` | HTTP port for the dashboard server |
| `DASHBOARD_PASSWORD` | *(Required)* | Plain-text password for dashboard login (use `DASHBOARD_PASSWORD_HASH` in production) |
| `DASHBOARD_PASSWORD_HASH` | *(Optional)* | bcrypt hash of dashboard password (preferred over plain text) |
| `DASHBOARD_JWT_SECRET` | *(Auto-generated)* | Secret for signing session cookies; set a fixed value to survive restarts |

---

## 5. Dashboard System

### H. Web Control Dashboard

Added a full web-based control panel at `http://localhost:3001/dashboard`.

**New Files:**
- `src/dashboard/server.js` — Express HTTP server with JWT-cookie auth, CSRF protection, rate limiting, strict security headers
- `src/dashboard/campaignManager.js` — Campaign state machine (create/run/pause/resume/stop) backed by SQLite
- `src/dashboard/public/index.html` — SPA shell with 6 sections
- `src/dashboard/public/style.css` — Dark glassmorphism design system
- `src/dashboard/public/app.js` — Frontend SPA logic (XSS-safe DOM manipulation)

**New Database Tables:**
- `personas` — AI persona definitions with system prompt, icon, color
- `product_info` — Product knowledge base injected into AI system prompt
- `campaign_jobs` — Persistent campaign job state (numbers, progress, status)

**Dashboard Sections:**
1. **Overview** — Live stats (contacts, messages, sessions, active campaigns)
2. **Bulk Campaign** — Paste numbers, write message, configure batch settings, track progress
3. **Contacts** — Table of all contacts with mode toggle (Bot Active / Paused) and chat history viewer
4. **AI Personas** — Create/edit/activate multiple AI personality profiles
5. **Product Info** — Rich text knowledge base injected into every AI response
6. **Settings** — Read-only view of current system configuration

**Security:**
- HttpOnly + SameSite=Lax session cookie (JWT signed with HMAC-SHA256)
- CSRF double-submit token required for all state-changing requests
- Login rate-limited (10 attempts / 15 minutes per IP)
- Strict CSP: `default-src 'self'`; no `unsafe-inline` scripts
- `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`
- All DB queries use parameterized statements (no SQL injection)
- Frontend uses `textContent`/`createElement` only — no `innerHTML` with user data

