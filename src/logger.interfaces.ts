export type LogLevel = 'error' | 'warn' | 'info' | 'debug' | 'verbose';

/**
 * Options passed per individual log call.
 */
export interface LogCallOptions {
  /**
   * Override whether this specific log entry is saved to file.
   * Only takes effect when `saveToFile` is `true` at the module level.
   */
  save?: boolean;
  /** Print `data` to console instead of `message`. */
  logData?: boolean;
}

/**
 * Module-level configuration for OpenLogger.
 * All fields are optional — sensible defaults are applied automatically.
 */
export interface OpenLoggerOptions {
  /**
   * Minimum log level to record (applied to both console and file output).
   * @default 'info'
   */
  level?: LogLevel;

  /**
   * Global switch to enable or disable rotating file transports.
   * When `false`, no file transports are created and per-call `save: true`
   * has no effect.
   * @default true
   */
  saveToFile?: boolean;

  /**
   * Absolute or relative (from `process.cwd()`) path to the directory where
   * log files will be written.
   * @default '<cwd>/logs'
   */
  logDir?: string;

  /**
   * Filename pattern for the combined log (supports `%DATE%` placeholder).
   * @default 'combined-%DATE%.log'
   */
  combinedFilename?: string;

  /**
   * Filename pattern for the error-only log.
   * @default 'error-%DATE%.log'
   */
  errorFilename?: string;

  /**
   * Date pattern used for rotating files (moment.js format).
   * @default 'YYYY-MM-DD'
   */
  datePattern?: string;

  /**
   * Maximum age of retained log files. Accepts a number (days) or a string
   * with a unit suffix, e.g. `'14d'`, `'1m'`.
   * @default '14d'
   */
  maxFiles?: string | number;

  /**
   * Maximum size of a single log file before rotation.
   * Accepts a number (bytes) or a string like `'20m'`, `'1g'`.
   * @default undefined (no size limit)
   */
  maxSize?: string | number;

  /**
   * Compress rotated log files using gzip.
   * @default true
   */
  zippedArchive?: boolean;

  /**
   * Whether to emit coloured output to the console.
   * When omitted, auto-detects TTY and respects `NO_COLOR`:
   * disabled when `process.env.NO_COLOR` is non-empty or when
   * `process.stdout.isTTY` is falsy.
   * Passing an explicit `true` or `false` overrides auto-detection.
   */
  colorize?: boolean;

  /**
   * Locale used when formatting the timestamp shown in the console.
   * @default 'en-US'
   */
  timestampLocale?: string;

  /**
   * IANA timezone name used when formatting console timestamps
   * (e.g. `'UTC'`, `'Asia/Dushanbe'`). Defaults to the system timezone.
   * @default undefined
   */
  timezone?: string;

  /**
   * Use 24-hour clock in the console timestamp.
   * @default false
   */
  hour24?: boolean;

  /**
   * Global default for saving individual log entries to file when
   * `saveToFile` is `true`. Can be overridden per call via
   * `LogCallOptions.save`.
   *
   * Has no effect when `saveToFile` is `false` (no file transports exist).
   * @default true
   */
  defaultSave?: boolean;
}

/**
 * Resolved module options with all defaults applied.
 * Optional fields without defaults (`maxSize`, `timezone`) remain optional.
 */
export type ResolvedOpenLoggerOptions = Required<
  Omit<OpenLoggerOptions, 'maxSize' | 'timezone'>
> &
  Pick<OpenLoggerOptions, 'maxSize' | 'timezone'>;
