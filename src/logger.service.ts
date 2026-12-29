import {
  Inject,
  Injectable,
  LoggerService as NestLoggerService,
  OnApplicationShutdown,
  Optional,
} from '@nestjs/common';
import * as winston from 'winston';
import { OPEN_LOGGER_OPTIONS } from './logger.constants';
import { createWinstonLogger, resolveOptions } from './logger.factory';
import {
  LogCallOptions,
  LogLevel,
  OpenLoggerOptions,
  ResolvedOpenLoggerOptions,
} from './logger.interfaces';
import {
  normalizeValue,
  safeStringify,
  serializeError,
} from './logger.serializer';

// ─── Level configuration ────────────────────────────────────────────────────

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  error: 0,
  warn: 1,
  info: 2,
  debug: 3,
  verbose: 4,
};

const LEVEL_COLORS: Record<string, string> = {
  info: '\x1b[32m',        // green
  error: '\x1b[31m',       // red
  fatal: '\x1b[1m\x1b[31m', // bold red
  warn: '\x1b[33m',        // yellow
  debug: '\x1b[35m',       // magenta
  verbose: '\x1b[36m',     // cyan
};

const LEVEL_LABELS: Record<string, string> = {
  info: 'LOG',
  error: 'ERROR',
  fatal: 'FATAL',
  warn: 'WARN',
  debug: 'DEBUG',
  verbose: 'VERBOSE',
};

const RESET = '\x1b[0m';
const YELLOW = '\x1b[33m';

// ─── Argument parsing helpers ───────────────────────────────────────────────

interface ParsedLogArgs {
  data?: unknown;
  stack?: string;
  context?: string;
  options: LogCallOptions;
}

function isLogCallOptions(value: unknown): value is LogCallOptions {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (Array.isArray(value) || value instanceof Error || value instanceof Date) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length === 0) {
    return true;
  }
  if (!('save' in obj) && !('logData' in obj)) {
    return false;
  }
  if ('save' in obj && obj.save !== undefined && typeof obj.save !== 'boolean') {
    return false;
  }
  if (
    'logData' in obj &&
    obj.logData !== undefined &&
    typeof obj.logData !== 'boolean'
  ) {
    return false;
  }
  return true;
}

function looksLikeStackTrace(value: string): boolean {
  return /\n/.test(value) || /^\s*at\s/m.test(value);
}

// ─── Service ────────────────────────────────────────────────────────────────

@Injectable()
export class OpenLoggerService implements NestLoggerService, OnApplicationShutdown {
  private opts: ResolvedOpenLoggerOptions;
  private fileLogger: winston.Logger;
  private context?: string;
  private isOwner = true;
  private closePromise?: Promise<void>;
  private pid = process.pid;

  constructor(
    @Optional() @Inject(OPEN_LOGGER_OPTIONS) options?: OpenLoggerOptions,
  ) {
    this.opts = resolveOptions(options);
    this.fileLogger = createWinstonLogger(this.opts);
  }

  // ── NestJS LoggerService interface ───────────────────────────────────────

  log(message: any, ...optionalParams: any[]): void;
  log(message: string, data?: any, options?: LogCallOptions): void;
  log(message: any, ...optionalParams: any[]): void {
    this.write('info', message, optionalParams, false);
  }

  error(message: any, ...optionalParams: any[]): void;
  error(message: string, data?: any, options?: LogCallOptions): void;
  error(message: any, ...optionalParams: any[]): void {
    this.write('error', message, optionalParams, false);
  }

  warn(message: any, ...optionalParams: any[]): void;
  warn(message: string, data?: any, options?: LogCallOptions): void;
  warn(message: any, ...optionalParams: any[]): void {
    this.write('warn', message, optionalParams, false);
  }

  debug(message: any, ...optionalParams: any[]): void;
  debug(message: string, data?: any, options?: LogCallOptions): void;
  debug(message: any, ...optionalParams: any[]): void {
    this.write('debug', message, optionalParams, false);
  }

  verbose(message: any, ...optionalParams: any[]): void;
  verbose(message: string, data?: any, options?: LogCallOptions): void;
  verbose(message: any, ...optionalParams: any[]): void {
    this.write('verbose', message, optionalParams, false);
  }

  fatal(message: any, ...optionalParams: any[]): void;
  fatal(message: string, data?: any, options?: LogCallOptions): void;
  fatal(message: any, ...optionalParams: any[]): void {
    // Route fatal through Winston's 'error' transport level while keeping
    // the FATAL label in console output and `isFatal: true` in JSON logs.
    this.write('error', message, optionalParams, true);
  }

  // ── Helpers & Lifecycle ──────────────────────────────────────────────────

  /**
   * Returns a lightweight child logger bound to the given context label.
   * Reuses the parent's underlying Winston logger and file transports —
   * zero extra file descriptors or rotation timers are created.
   *
   * Calling `close()` on a child logger is a no-op; only the root owner
   * closes the shared transports.
   */
  withContext(context: string): OpenLoggerService {
    const child = Object.create(OpenLoggerService.prototype) as OpenLoggerService;
    child.opts = this.opts;
    child.fileLogger = this.fileLogger;
    child.pid = this.pid;
    child.context = context;
    child.isOwner = false;
    child.closePromise = undefined;
    return child;
  }

  /**
   * NestJS lifecycle hook triggered when `app.enableShutdownHooks()` is active.
   */
  async onApplicationShutdown(): Promise<void> {
    await this.close();
  }

  /**
   * Flush and close the underlying Winston file transports gracefully.
   * Idempotent: repeated calls return the same promise and never hang.
   * Only the root owner closes shared transports; calling on a child logger
   * returned by `withContext()` is a no-op.
   */
  async close(): Promise<void> {
    if (!this.isOwner) {
      return;
    }

    if (this.closePromise) {
      return this.closePromise;
    }

    this.closePromise = new Promise<void>((resolve) => {
      if (
        !this.opts.saveToFile ||
        this.fileLogger.writableEnded ||
        this.fileLogger.destroyed
      ) {
        this.fileLogger.close();
        resolve();
        return;
      }

      let settled = false;
      const done = (): void => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      this.fileLogger.once('finish', done);
      this.fileLogger.once('close', done);
      this.fileLogger.end();
    });

    return this.closePromise;
  }

  // ── Private ───────────────────────────────────────────────────────────────

  private shouldLog(level: LogLevel): boolean {
    return LEVEL_PRIORITY[level] <= LEVEL_PRIORITY[this.opts.level];
  }

  private parseArgs(level: LogLevel, params: unknown[]): ParsedLogArgs {
    const len = params.length;

    if (len === 0) {
      return { context: this.context, options: {} };
    }

    if (level === 'error') {
      if (len === 1) {
        const p0 = params[0];
        if (typeof p0 === 'string') {
          if (looksLikeStackTrace(p0)) {
            return { stack: p0, context: this.context, options: {} };
          }
          if (!this.context) {
            return { context: p0, options: {} };
          }
          return { data: p0, context: this.context, options: {} };
        }
        return { data: p0, context: this.context, options: {} };
      }

      if (len === 2) {
        const [p0, p1] = params;
        if (isLogCallOptions(p1)) {
          return { data: p0, options: p1, context: this.context };
        }
        if (typeof p1 === 'string') {
          return {
            context: p1,
            stack: typeof p0 === 'string' ? p0 : undefined,
            data: typeof p0 === 'string' ? undefined : p0,
            options: {},
          };
        }
        if (p1 == null) {
          return { data: p0, options: {}, context: this.context };
        }
        return { data: [p0, p1], options: {}, context: this.context };
      }

      // len > 2
      const copy = params.slice();
      let options: LogCallOptions = {};
      let context = this.context;
      const last = copy[copy.length - 1];
      if (isLogCallOptions(last)) {
        options = copy.pop() as LogCallOptions;
      } else if (typeof last === 'string') {
        context = copy.pop() as string;
      }
      return {
        data: copy.length === 1 ? copy[0] : copy,
        context,
        options,
      };
    }

    // Non-error levels: log, warn, debug, verbose, fatal
    if (len === 1) {
      const p0 = params[0];
      if (typeof p0 === 'string' && !this.context) {
        return { context: p0, options: {} };
      }
      return { data: p0, context: this.context, options: {} };
    }

    if (len === 2) {
      const [p0, p1] = params;
      if (isLogCallOptions(p1)) {
        return { data: p0, options: p1, context: this.context };
      }
      if (p1 == null) {
        return { data: p0, options: {}, context: this.context };
      }
      if (typeof p1 === 'string') {
        return { data: p0, context: p1, options: {} };
      }
      return { data: [p0, p1], options: {}, context: this.context };
    }

    // len > 2
    const copy = params.slice();
    let options: LogCallOptions = {};
    let context = this.context;
    const last = copy[copy.length - 1];
    if (isLogCallOptions(last)) {
      options = copy.pop() as LogCallOptions;
    } else if (typeof last === 'string') {
      context = copy.pop() as string;
    }
    return {
      data: copy.length === 1 ? copy[0] : copy,
      context,
      options,
    };
  }

  private write(
    level: LogLevel,
    message: unknown,
    optionalParams: unknown[],
    isFatal: boolean,
  ): void {
    if (!this.shouldLog(level)) {
      return;
    }

    const parsed = this.parseArgs(level, optionalParams);
    const { options, context: resolvedContext, data } = parsed;

    let msgText: string;
    let extractedStack: string | undefined;
    let errorMeta: Record<string, unknown> | undefined;

    if (message instanceof Error) {
      msgText = message.message;
      extractedStack = message.stack;
      errorMeta = serializeError(message);
    } else {
      msgText = safeStringify(message);
    }

    let normalizedData: unknown;
    if (data instanceof Error) {
      extractedStack = extractedStack ?? data.stack;
      normalizedData = serializeError(data);
    } else if (data !== undefined) {
      normalizedData = normalizeValue(data);
    }

    const stack = parsed.stack ?? extractedStack;

    const consoleText =
      options.logData && data !== undefined ? safeStringify(data) : msgText;

    const displayLevel = isFatal ? 'fatal' : level;
    this.printConsole(displayLevel, consoleText, resolvedContext);

    if ((level === 'error' || isFatal) && stack && !consoleText.includes(stack)) {
      console.error(stack);
    }

    const shouldSave =
      this.opts.saveToFile && (options.save ?? this.opts.defaultSave);

    if (shouldSave) {
      const meta: Record<string, unknown> = {
        ...(resolvedContext ? { context: resolvedContext } : {}),
        ...(isFatal ? { isFatal: true } : {}),
        ...(stack ? { stack } : {}),
        ...(normalizedData !== undefined
          ? { data: normalizedData }
          : errorMeta
            ? { error: errorMeta }
            : {}),
      };

      this.fileLogger.log(level, msgText, meta);
    }
  }

  private printConsole(
    level: string,
    message: string,
    context?: string,
  ): void {
    const color = this.opts.colorize ? (LEVEL_COLORS[level] ?? '') : '';
    const reset = this.opts.colorize ? RESET : '';
    const yellow = this.opts.colorize ? YELLOW : '';
    const label = LEVEL_LABELS[level] ?? level.toUpperCase();
    const contextPart = context ? `${yellow}[${context}]${reset} ` : '';

    const line =
      `${color}[Nest] ${this.pid}  - ${reset}` +
      `${this.formatTimestamp()}     ` +
      `${color}${label}${reset} ` +
      `${contextPart}` +
      `${color}${message}${reset}`;

    (level === 'error' || level === 'fatal' ? console.error : console.log)(line);
  }

  private formatTimestamp(): string {
    const now = new Date();
    const locale = this.opts.timestampLocale;
    const tzOption = this.opts.timezone ? { timeZone: this.opts.timezone } : {};

    const datePart = now.toLocaleDateString(locale, {
      month: '2-digit',
      day: '2-digit',
      year: 'numeric',
      ...tzOption,
    });
    const timePart = now.toLocaleTimeString(locale, {
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
      hour12: !this.opts.hour24,
      ...tzOption,
    });
    return `${datePart}, ${timePart}`;
  }
}
