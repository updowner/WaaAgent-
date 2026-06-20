# ──────────────────────────────────────────────
#  Stage 1: Build dependencies
# ──────────────────────────────────────────────
FROM node:20-slim AS deps

WORKDIR /app

# Install system dependencies required by Puppeteer/Chromium
RUN apt-get update && apt-get install -y \
    chromium \
    fonts-freefont-ttf \
    fonts-noto-color-emoji \
    libatk-bridge2.0-0 \
    libatk1.0-0 \
    libcups2 \
    libdbus-1-3 \
    libdrm2 \
    libgbm1 \
    libgtk-3-0 \
    libnspr4 \
    libnss3 \
    libx11-xcb1 \
    libxcomposite1 \
    libxdamage1 \
    libxfixes3 \
    libxkbcommon0 \
    libxrandr2 \
    xdg-utils \
    --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*

# Copy only manifest files first for better layer caching
COPY package*.json ./

# Install production dependencies; skip Puppeteer's bundled Chromium (we use system one)
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true
RUN npm install --omit=dev

# ──────────────────────────────────────────────
#  Stage 2: Runtime image
# ──────────────────────────────────────────────
FROM node:20-slim AS runtime

WORKDIR /app

# Re-install runtime system libs
RUN apt-get update && apt-get install -y \
    chromium \
    fonts-freefont-ttf \
    fonts-noto-color-emoji \
    libatk-bridge2.0-0 \
    libatk1.0-0 \
    libcups2 \
    libdbus-1-3 \
    libdrm2 \
    libgbm1 \
    libgtk-3-0 \
    libnspr4 \
    libnss3 \
    libx11-xcb1 \
    libxcomposite1 \
    libxdamage1 \
    libxfixes3 \
    libxkbcommon0 \
    libxrandr2 \
    xdg-utils \
    --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*

# Tell Puppeteer/whatsapp-web.js where Chromium lives
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true
ENV NODE_ENV=production

# Copy node_modules from deps stage
COPY --from=deps /app/node_modules ./node_modules

# Copy source code
COPY . .

# Create required directories with correct permissions
RUN mkdir -p /app/.wwebjs_auth /app/assets /app/logs /app/data \
    && chown -R node:node /app

# Run as non-root user for security
USER node

EXPOSE 3001

CMD ["node", "src/index.js"]
