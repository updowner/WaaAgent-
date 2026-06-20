/**
 * logger.js — Centralized Winston logger
 * Outputs structured JSON logs in production, pretty-printed in dev.
 */

import winston from 'winston';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_DIR = path.resolve(__dirname, '../../logs');

const { combine, timestamp, printf, colorize, errors } = winston.format;

const prettyFormat = printf((info) => {
  const { level, message, timestamp, stack } = info;
  const metaKeys = Object.keys(info).filter(
    (k) => !['level', 'message', 'timestamp', 'stack'].includes(k)
  );
  const metaStr = metaKeys.length
    ? ` ${JSON.stringify(
        metaKeys.reduce((acc, k) => {
          acc[k] = info[k];
          return acc;
        }, {})
      )}`
    : '';
  return `${timestamp} [${level}] ${stack || message}${metaStr}`;
});

const jsonFormat = combine(
  errors({ stack: true }),
  timestamp(),
  winston.format.json()
);

const devFormat = combine(
  colorize(),
  timestamp({ format: 'HH:mm:ss' }),
  errors({ stack: true }),
  prettyFormat
);

const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: process.env.NODE_ENV === 'production' ? jsonFormat : devFormat,
  transports: [
    new winston.transports.Console(),
    new winston.transports.File({
      filename: path.join(LOG_DIR, 'error.log'),
      level: 'error',
      maxsize: 5_242_880, // 5MB
      maxFiles: 5,
    }),
    new winston.transports.File({
      filename: path.join(LOG_DIR, 'combined.log'),
      maxsize: 10_485_760, // 10MB
      maxFiles: 10,
    }),
  ],
});

export default logger;
