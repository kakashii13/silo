import { pino, type Logger } from 'pino';

export type { Logger };

export function createLogger(level: string, pretty: boolean): Logger {
  return pino({
    level,
    base: { app: 'silo' },
    redact: {
      paths: ['token', '*.token', 'apiKey', '*.apiKey', 'config.TELEGRAM_BOT_TOKEN', 'config.GEMINI_API_KEY'],
      censor: '[redactado]',
    },
    ...(pretty
      ? { transport: { target: 'pino-pretty', options: { colorize: true, translateTime: 'SYS:HH:MM:ss' } } }
      : {}),
  });
}

/** Logger silencioso para tests. */
export const silentLogger: Logger = pino({ level: 'silent' });
