import * as winston from 'winston';
import { utilities as nestWinstonModuleUtilities } from 'nest-winston';

const isProduction = process.env.NODE_ENV === 'production';

/**
 * Central Winston configuration used to replace Nest's default logger
 * (see main.ts: app.useLogger(...)). Every Logger.log/warn/error call in the
 * app — including Nest's own internal framework logs — flows through this,
 * giving us one consistent place to control log format and destinations.
 *
 * - Console: human-readable + colorized in development, JSON in production
 *   (so it's easy to ship to a log aggregator like CloudWatch/Datadog/ELK).
 * - logs/combined.log: every log entry (info and above) — general
 *   application/service activity for monitoring.
 * - logs/error.log: only error-level entries — for fast incident triage
 *   without wading through routine request logs.
 */
export const winstonConfig: winston.LoggerOptions = {
  level: process.env.LOG_LEVEL || 'info',
  format: isProduction
    ? winston.format.combine(winston.format.timestamp(), winston.format.errors({ stack: true }), winston.format.json())
    : winston.format.combine(
        winston.format.timestamp(),
        winston.format.errors({ stack: true }),
        nestWinstonModuleUtilities.format.nestLike('BookingAPI', { prettyPrint: true, colors: true }),
      ),
  transports: [
    new winston.transports.Console(),
    new winston.transports.File({
      filename: 'logs/error.log',
      level: 'error',
      format: winston.format.combine(winston.format.timestamp(), winston.format.errors({ stack: true }), winston.format.json()),
    }),
    new winston.transports.File({
      filename: 'logs/combined.log',
      format: winston.format.combine(winston.format.timestamp(), winston.format.errors({ stack: true }), winston.format.json()),
    }),
  ],
};
