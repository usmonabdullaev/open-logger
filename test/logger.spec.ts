import { describe, it, afterEach } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { OpenLoggerModule, OpenLoggerService } from '../src';
import {
  resolveOptions as resolveOptionsDirect,
  createWinstonLogger as createWinstonLoggerDirect,
} from '../src/logger.factory';
import { safeStringify, serializeError, normalizeValue } from '../src/logger.serializer';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'open-logger-test-'));
  tempDirs.push(dir);
  return dir;
}

function readJsonLines(dir: string, prefix: string): Array<Record<string, unknown>> {
  const files = fs.readdirSync(dir).filter((f) => f.startsWith(prefix) && f.endsWith('.log'));
  const lines: Array<Record<string, unknown>> = [];
  for (const file of files) {
    const raw = fs.readFileSync(path.join(dir, file), 'utf8').trim();
    if (!raw) continue;
    for (const line of raw.split(/\r?\n/)) {
      if (line.trim()) {
        lines.push(JSON.parse(line));
      }
    }
  }
  return lines;
}

async function waitForFlush(ms = 100): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function captureConsole() {
  const logs: unknown[][] = [];
  const errors: unknown[][] = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...args: unknown[]) => logs.push(args);
  console.error = (...args: unknown[]) => errors.push(args);
  return {
    logs,
    errors,
    restore() {
      console.log = origLog;
      console.error = origErr;
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup race on Windows
    }
  }
});

describe('resolveOptions()', () => {
  it('ignores explicit undefined values and preserves defaults', () => {
    const resolved = resolveOptionsDirect({
      level: undefined,
      logDir: undefined,
      saveToFile: undefined,
      colorize: undefined,
      combinedFilename: undefined,
      errorFilename: undefined,
      datePattern: undefined,
      maxFiles: undefined,
      zippedArchive: undefined,
      timestampLocale: undefined,
      hour24: undefined,
      defaultSave: undefined,
    });

    assert.equal(resolved.level, 'info');
    assert.equal(resolved.saveToFile, true);
    assert.equal(typeof resolved.logDir, 'string');
    assert.ok(resolved.logDir.length > 0);
    assert.equal(resolved.combinedFilename, 'combined-%DATE%.log');
    assert.equal(resolved.errorFilename, 'error-%DATE%.log');
    assert.equal(resolved.datePattern, 'YYYY-MM-DD');
    assert.equal(resolved.maxFiles, '14d');
    assert.equal(resolved.zippedArchive, true);
    assert.equal(resolved.timestampLocale, 'en-US');
    assert.equal(resolved.hour24, false);
    assert.equal(resolved.defaultSave, true);
    assert.equal(typeof resolved.colorize, 'boolean');

    // Verify createWinstonLogger does not crash with resolved defaults (with saveToFile disabled)
    const logger = createWinstonLoggerDirect({ ...resolved, saveToFile: false });
    assert.ok(logger);
    logger.close();
  });

  it('respects NO_COLOR env var and allows explicit colorize override', () => {
    const prev = process.env.NO_COLOR;
    try {
      process.env.NO_COLOR = '1';
      assert.equal(resolveOptionsDirect().colorize, false);
      assert.equal(resolveOptionsDirect({ colorize: true }).colorize, true);
      assert.equal(resolveOptionsDirect({ colorize: false }).colorize, false);
    } finally {
      if (prev === undefined) {
        delete process.env.NO_COLOR;
      } else {
        process.env.NO_COLOR = prev;
      }
    }
  });
});

describe('level filtering', () => {
  it('filters both console and file output when level is warn', async () => {
    const dir = makeTempDir();
    const logger = new OpenLoggerService({
      level: 'warn',
      saveToFile: true,
      logDir: dir,
      colorize: false,
    });

    const cap = captureConsole();
    try {
      logger.log('should not log');
      logger.debug('should not debug');
      logger.verbose('should not verbose');
      assert.equal(cap.logs.length, 0);
      assert.equal(cap.errors.length, 0);

      logger.warn('visible warning');
      logger.error('visible error');
      logger.fatal('visible fatal');

      assert.equal(cap.logs.length, 1);
      assert.match(String(cap.logs[0][0]), /WARN.*visible warning/);
      assert.equal(cap.errors.length, 2);
      assert.match(String(cap.errors[0][0]), /ERROR.*visible error/);
      assert.match(String(cap.errors[1][0]), /FATAL.*visible fatal/);
    } finally {
      cap.restore();
    }

    await logger.close();
    await waitForFlush();

    const combined = readJsonLines(dir, 'combined-');
    assert.equal(combined.length, 3);
    assert.deepEqual(
      combined.map((e) => e.message),
      ['visible warning', 'visible error', 'visible fatal'],
    );
  });
});

describe('withContext()', () => {
  it('reuses a single underlying fileLogger across 1000 child instances', async () => {
    const dir = makeTempDir();
    const root = new OpenLoggerService({
      level: 'info',
      saveToFile: true,
      logDir: dir,
      colorize: false,
    });

    const rootFileLogger = (root as unknown as { fileLogger: unknown }).fileLogger;
    const children: OpenLoggerService[] = [];

    for (let i = 0; i < 1000; i++) {
      const child = root.withContext(`Ctx${i}`);
      children.push(child);
      assert.equal(
        (child as unknown as { fileLogger: unknown }).fileLogger,
        rootFileLogger,
      );
    }

    // Closing a child must NOT close the shared root logger
    await children[0].close();
    assert.equal(
      (root as unknown as { closePromise?: Promise<void> }).closePromise,
      undefined,
    );

    const cap = captureConsole();
    try {
      children[42].log('hello from child');
      assert.equal(cap.logs.length, 1);
      assert.match(String(cap.logs[0][0]), /\[Ctx42\].*hello from child/);
    } finally {
      cap.restore();
    }

    await root.close();
    await waitForFlush();

    const combined = readJsonLines(dir, 'combined-');
    assert.equal(combined.length, 1);
    assert.equal(combined[0].context, 'Ctx42');
    assert.equal(combined[0].message, 'hello from child');
  });
});

describe('Error & circular serialization', () => {
  it('preserves Error name, message, stack, cause, and handles circular objects', async () => {
    const cause = new Error('Root cause');
    const err = new Error('Boom');
    (err as unknown as Record<string, unknown>).cause = cause;
    (err as unknown as Record<string, unknown>).code = 'E_BOOM';

    const serialized = serializeError(err);
    assert.equal(serialized.name, 'Error');
    assert.equal(serialized.message, 'Boom');
    assert.equal(typeof serialized.stack, 'string');
    assert.equal(serialized.code, 'E_BOOM');
    assert.equal((serialized.cause as Record<string, unknown>).message, 'Root cause');

    const circular: Record<string, unknown> = { a: 1 };
    circular.self = circular;
    const normalized = normalizeValue(circular) as Record<string, unknown>;
    assert.equal(normalized.a, 1);
    assert.equal(normalized.self, '[Circular]');
    assert.equal(safeStringify(circular), '{"a":1,"self":"[Circular]"}');

    const dir = makeTempDir();
    const logger = new OpenLoggerService({
      level: 'info',
      saveToFile: true,
      logDir: dir,
      colorize: false,
    });

    const cap = captureConsole();
    try {
      assert.doesNotThrow(() => logger.error(err));
      assert.doesNotThrow(() => logger.error('Failed', new Error('Inner boom')));
      assert.doesNotThrow(() => logger.log('Circular payload', circular));
    } finally {
      cap.restore();
    }

    await logger.close();
    await waitForFlush();

    const combined = readJsonLines(dir, 'combined-');
    assert.equal(combined.length, 3);
    assert.equal(combined[0].message, 'Boom');
    assert.equal(typeof combined[0].stack, 'string');
    assert.equal(combined[1].message, 'Failed');
    assert.equal(
      (combined[1].data as Record<string, unknown>).message,
      'Inner boom',
    );
    assert.equal(
      typeof (combined[1].data as Record<string, unknown>).stack,
      'string',
    );
    assert.equal(
      (combined[2].data as Record<string, unknown>).self,
      '[Circular]',
    );
  });
});

describe('NestJS LoggerService compatibility', () => {
  it('handles (message, context), (msg, stack, context), fatal(), and null options', async () => {
    const dir = makeTempDir();
    const logger = new OpenLoggerService({
      level: 'info',
      saveToFile: true,
      logDir: dir,
      colorize: false,
    });

    const cap = captureConsole();
    try {
      logger.log('Mapped route', 'RouterExplorer');
      logger.error('Boom', 'Error: Boom\n    at test.ts:1:1', 'ExceptionsHandler');
      logger.fatal('System crash', 'Bootstrap');
      assert.doesNotThrow(() =>
        logger.log('Null opts', { ok: true }, null as unknown as Record<string, unknown>),
      );

      assert.match(String(cap.logs[0][0]), /\[RouterExplorer\].*Mapped route/);
      assert.match(String(cap.errors[0][0]), /\[ExceptionsHandler\].*Boom/);
      assert.match(String(cap.errors[1][0]), /Error: Boom\n    at test\.ts:1:1/);
      assert.match(String(cap.errors[2][0]), /FATAL \[Bootstrap\].*System crash/);
    } finally {
      cap.restore();
    }

    await logger.close();
    await waitForFlush();

    const combined = readJsonLines(dir, 'combined-');
    assert.equal(combined.length, 4);
    assert.equal(combined[0].context, 'RouterExplorer');
    assert.equal(combined[1].context, 'ExceptionsHandler');
    assert.equal(combined[1].stack, 'Error: Boom\n    at test.ts:1:1');
    assert.equal(combined[2].isFatal, true);
    assert.equal(combined[2].context, 'Bootstrap');

    const errors = readJsonLines(dir, 'error-');
    assert.equal(errors.length, 2);
  });
});

describe('timezone & close() idempotency & OnApplicationShutdown', () => {
  it('supports timezone option and handles repeated close() calls', async () => {
    const dir = makeTempDir();
    const logger = new OpenLoggerService({
      level: 'info',
      saveToFile: true,
      logDir: dir,
      colorize: false,
      timezone: 'UTC',
      hour24: true,
    });

    const cap = captureConsole();
    try {
      logger.log('UTC message');
      assert.equal(cap.logs.length, 1);
      assert.match(String(cap.logs[0][0]), /UTC message/);
    } finally {
      cap.restore();
    }

    await Promise.all([logger.close(), logger.close()]);
    await logger.close();
  });

  it('closes logger via NestJS OnApplicationShutdown when enableShutdownHooks() is set', async () => {
    const dir = makeTempDir();

    @Module({
      imports: [
        OpenLoggerModule.forRoot({
          level: 'info',
          saveToFile: true,
          logDir: dir,
          colorize: false,
        }),
      ],
    })
    class TestAppModule {}

    const app = await NestFactory.createApplicationContext(TestAppModule, {
      logger: false,
    });
    app.enableShutdownHooks();

    const logger = app.get(OpenLoggerService);
    const cap = captureConsole();
    try {
      logger.log('From Nest app');
    } finally {
      cap.restore();
    }

    await app.close();
    assert.ok((logger as unknown as { closePromise?: Promise<void> }).closePromise);

    await waitForFlush();
    const combined = readJsonLines(dir, 'combined-');
    assert.equal(combined.length, 1);
    assert.equal(combined[0].message, 'From Nest app');
  });
});
