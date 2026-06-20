# WhatsApp AI Agent Engine 🤖

A production-ready **WhatsApp Automation & AI Agent Engine** built with Node.js, DeepSeek AI, SQLite persistence, and a web-based dashboard. Deploy on a VPS via Docker in minutes.

---

## ✨ Key Features

| Feature | Details |
|---|---|
| **Persistent WhatsApp Session** | `LocalAuth` — scan QR once, session persists |
| **AI Brain** | DeepSeek API with per-contact conversation history |
| **Web Dashboard** | Full control panel for campaigns, contacts, AI personas, and settings |
| **SQLite Database** | Persistent storage for contacts, messages, and conversation memory |
| **Admin Commands** | Control bot behavior with WhatsApp commands (`!block`, `!allow`, `!pause`, `!resume`) |
| **Bulk Campaigns** | Send messages to multiple contacts with human-like delays and batch pausing |
| **Media Vault** | Trigger media sends via AI action tags (videos, images, documents) |
| **Multilingual** | Works with any language |
| **Docker Ready** | Multi-stage build, optimized for Linux VPS deployment |
| **Anti-Ban Protection** | Random delays (45–90s), 15-min cooldown after every 15 messages |

---

## 📁 Project Structure

```
whatsapp-agentN/
├── src/
│   ├── index.js                    # Entry point (bootstrapping & WhatsApp listener)
│   ├── ai/
│   │   └── aiAgent.js              # DeepSeek AI client + conversation history
│   ├── whatsapp/
│   │   ├── whatsappClient.js       # Client factory (LocalAuth + Puppeteer)
│   │   ├── messageHandler.js       # Inbound message router + admin commands
│   │   ├── mediaHandler.js         # Media action parser & sender
│   │   └── proactiveScheduler.js   # Scheduled message sending (cron)
│   ├── campaign/
│   │   ├── runner.js               # Bulk campaign orchestrator
│   │   ├── contactLoader.js        # CSV/TXT contact file reader
│   │   └── hooks.js                # Message templates & rotations
│   ├── dashboard/
│   │   ├── server.js               # Express HTTP server with JWT auth
│   │   ├── campaignManager.js      # Campaign CRUD + state machine
│   │   └── public/
│   │       ├── index.html          # SPA dashboard UI
│   │       ├── app.js              # Frontend SPA logic
│   │       └── style.css           # Glassmorphism design
│   └── utils/
│       ├── database.js             # SQLite connection & schema
│       ├── contactManager.js       # Database wrappers for contacts/messages
│       ├── logger.js               # Winston logger
│       └── helpers.js              # Utilities
├── assets/
│   ├── media_manifest.json         # Maps media keys → file paths
│   └── README.md
├── data/
│   └── contacts.txt                # Campaign phone numbers (one per line)
├── .env.example                    # Environment template
├── .gitignore
├── package.json
├── Dockerfile                      # Multi-stage Docker build
├── docker-compose.yml              # Compose config
└── system_brain.md                 # Detailed architecture docs
```

---

## 🚀 Quick Start

### 1. Clone & Setup

```bash
git clone <your-repo>
cd whatsapp-agentN
cp .env.example .env
```

### 2. Configure Environment

Edit `.env` and add your API keys:

```env
DEEPSEEK_API_KEY=your_key_here
DASHBOARD_PASSWORD=your_password
ADMIN_NUMBER=1234567890  # Your WhatsApp number (E.164)
```

### 3. Run with Docker (Recommended)

```bash
docker compose up -d --build
docker compose logs -f whatsapp-agent
```

**First Run:**
- Look for the QR code in the logs
- Scan it with WhatsApp to authenticate
- Session is saved — you only do this once!

### 4. Access the Dashboard

- **URL**: `http://localhost:3001/dashboard`
- **Password**: Your `DASHBOARD_PASSWORD` from `.env`

---

## 📊 Dashboard Features

### Overview
- Live stats: active contacts, total messages, session status, running campaigns

### Bulk Campaign
- Paste phone numbers in bulk
- Write message template
- Configure batch settings and delays
- Track progress in real-time

### Contacts
- View all contacts with conversation history
- Toggle bot mode (Active/Paused)
- See last message & timestamp

### AI Personas
- Create multiple AI personality profiles
- Define system prompts and instructions
- Switch active persona for different conversations

### Product Info
- Manage knowledge base
- Rich text editor for product details
- Injected into every AI response

### Settings
- Read-only view of system configuration
- View all environment variables

---

## 💬 Admin WhatsApp Commands

Send these commands to your admin number to control the bot:

| Command | Effect |
|---|---|
| `!allow <number>` or `!add <number>` | Resume AI responses for a contact |
| `!block <number>` or `!remove <number>` | Pause AI responses for a contact |
| `!pause <number>` | Pause AI responses (alternate command) |
| `!resume <number>` | Resume AI responses (alternate command) |

---

## 🗄️ Database

The system uses **SQLite** with persistent storage for:
- **contacts** — Contact metadata (number, mode, last seen)
- **messages** — Full message history per contact
- **memories** — Conversation summaries & context
- **summaries** — Long-term memory snapshots
- **personas** — AI personality definitions
- **product_info** — Knowledge base entries
- **campaign_jobs** — Campaign state & progress

Database file: `whatsapp_agent.db` (auto-created on startup)

---

## 🎯 Conversation Flow

1. **Incoming Message** → Routed via `messageHandler.js`
2. **Contact Check** → Is this contact allowed? Is mode "automated"?
3. **AI Generation** → DeepSeek API called with:
   - System prompt (from active persona)
   - Product info (from knowledge base)
   - Last 15 messages (conversation history)
4. **Response Parsing** → Check for media action tags: `[ACTION: SEND_MEDIA: key]`
5. **Send Response** → Plain text + media (if triggered)
6. **Database Update** → Store message in history

---

## 📦 Development

### Local Development (No Docker)

```bash
npm install
npm run start      # Run the agent
npm run dev        # Watch mode
npm run campaign   # Run a bulk campaign
```

### Environment Variables

See `.env.example` for all options. Key ones:

```env
DEEPSEEK_API_KEY      # Required: DeepSeek API key
DEEPSEEK_MODEL        # Optional: Model name (default: deepseek-chat)
ADMIN_NUMBER          # Optional: Admin phone for control commands
DASHBOARD_PORT        # Port for web dashboard (default: 3001)
LOG_LEVEL             # Logging verbosity (default: info)
NODE_ENV              # Set to "production" for JSON logs
```

---

## 🔒 Security

- **Passwords**: Use bcrypt hashing in production (`DASHBOARD_PASSWORD_HASH`)
- **JWT Cookies**: HttpOnly, SameSite=Lax
- **CSRF Protection**: Double-submit token validation
- **SQL Injection**: Parameterized queries throughout
- **XSS Prevention**: No innerHTML with user data; using textContent only
- **Rate Limiting**: 10 login attempts per 15 minutes per IP
- **CSP Headers**: Strict Content Security Policy

---

## 🛠️ Troubleshooting

### QR Code Not Showing
```bash
docker compose logs whatsapp-agent | grep -i qr
```

### Database Locked Error
```bash
rm whatsapp_agent.db*
docker compose restart
```

### Out of Memory (Linux)
Increase Docker memory limit in `docker-compose.yml`:
```yaml
services:
  whatsapp-agent:
    mem_limit: 2g
```

---

## 📄 License

MIT

---

## 📚 Additional Docs

See `system_brain.md` for detailed architecture, resolved issues, and advanced configuration.
npm run campaign       # runs the outbound campaign
```

---

## ⚙️ Environment Variables

| Variable | Default | Description |
|---|---|---|
| `GEMINI_API_KEY` | *(required)* | Your Google AI Studio API key |
| `GEMINI_MODEL` | `gemini-1.5-flash` | Model to use |
| `CONTACTS_FILE` | `./data/contacts.txt` | Path to contacts list |
| `DELAY_MIN_MS` | `45000` | Min delay between messages (ms) |
| `DELAY_MAX_MS` | `90000` | Max delay between messages (ms) |
| `BATCH_SIZE` | `15` | Messages per batch before pause |
| `BATCH_PAUSE_MS` | `900000` | Pause duration (ms) = 15 minutes |
| `LOG_LEVEL` | `info` | Winston log level |

---

## 🎬 How Media Function Calling Works

1. User asks: *"Can I see a demo video?"*
2. Gemini responds: `[ACTION: SEND_MEDIA: promo_video] Here's our demo! 🎬`
3. The engine **intercepts** the tag, sends `promo.mp4` via `MessageMedia`, then sends the remaining text.

The AI knows what's available via the manifest summary injected into its system prompt.

---

## 🛡️ Anti-Ban Best Practices

- ✅ Random delays (45–90 seconds) between every message
- ✅ 15-minute cool-down after every 15 messages
- ✅ 5 rotating opening hooks (message variation)
- ✅ Skips numbers not registered on WhatsApp
- ✅ Persistent session (no repeated QR scans)
- ⚠️ Use a **dedicated WhatsApp number** for campaigns — never your personal number

---

## 📜 License

MIT
