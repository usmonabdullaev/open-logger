import * as path from 'path';
import * as fs from 'fs';
import * as winston from 'winston';
import DailyRotateFile = require('winston-daily-rotate-file');
import {
  OpenLoggerOptions,
  ResolvedOpenLoggerOptions,
} from './logger.interfaces';

/**
 * Determines default color output behavior based on `NO_COLOR` and TTY status.
 */
export function shouldColorizeByDefault(): boolean {
  if (process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== '') {
    return false;
  }
  return Boolean(process.stdout?.isTTY);
}

/**
 * Merges caller-supplied options with defaults and returns a fully resolved
 * `ResolvedOpenLoggerOptions` object. Explicit `undefined` values in `options`
 * are ignored so defaults are never overwritten by missing env vars.
 */
export function resolveOptions(
  options?: OpenLoggerOptions,
): ResolvedOpenLoggerOptions {
  const defaults: ResolvedOpenLoggerOptions = {
    level: 'info',
    saveToFile: true,
    logDir: path.join(process.cwd(), 'logs'),
    combinedFilename: 'combined-%DATE%.log',
    errorFilename: 'error-%DATE%.log',
    datePattern: 'YYYY-MM-DD',
    maxFiles: '14d',
    zippedArchive: true,
    colorize: shouldColorizeByDefault(),
    timestampLocale: 'en-US',
    hour24: false,
    defaultSave: true,
  };

  if (!options) {
    return defaults;
  }

  const definedEntries: Partial<OpenLoggerOptions> = {};
  for (const key of Object.keys(options) as Array<keyof OpenLoggerOptions>) {
    const value = options[key];
    if (value !== undefined) {
      (definedEntries as Record<string, unknown>)[key] = value;
    }
  }

  return { ...defaults, ...definedEntries };
}

/**
 * Creates a Winston logger instance configured according to the supplied
 * (already-resolved) options.
 */
export function createWinstonLogger(
  opts: ResolvedOpenLoggerOptions,
): winston.Logger {
  const transports: winston.transport[] = [];

  if (opts.saveToFile) {
    const logDir = path.isAbsolute(opts.logDir)
      ? opts.logDir
      : path.join(process.cwd(), opts.logDir);

    if (!fs.existsSync(logDir)) {
      fs.mkdirSync(logDir, { recursive: true });
    }

    const fileFormat = winston.format.combine(
      winston.format.timestamp(),
      winston.format.errors({ stack: true }),
      winston.format.json(),
    );

    const rotateBase = {
      dirname: logDir,
      datePattern: opts.datePattern,
      maxFiles: opts.maxFiles,
      ...(opts.maxSize !== undefined ? { maxSize: opts.maxSize } : {}),
      zippedArchive: opts.zippedArchive,
      format: fileFormat,
    };

    const combinedTransport = new DailyRotateFile({
      ...rotateBase,
      filename: opts.combinedFilename,
    } as DailyRotateFile.DailyRotateFileTransportOptions);

    const errorTransport = new DailyRotateFile({
      ...rotateBase,
      filename: opts.errorFilename,
      level: 'error',
    } as DailyRotateFile.DailyRotateFileTransportOptions);

    const handleTransportError = (err: Error): void => {
      console.error('[OpenLogger] File transport error:', err);
    };

    combinedTransport.on('error', handleTransportError);
    errorTransport.on('error', handleTransportError);

    transports.push(combinedTransport, errorTransport);
  }

  const logger = winston.createLogger({
    level: opts.level,
    transports,
    // Suppress Winston's "no transports" warning when file saving is disabled.
    silent: transports.length === 0,
  });

  logger.on('error', (err: Error) => {
    console.error('[OpenLogger] Logger error:', err);
  });

  return logger;
}
