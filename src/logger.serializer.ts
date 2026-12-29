/**
 * Safely normalizes an Error instance into a plain JSON-serializable object,
 * preserving name, message, stack, optional cause, and custom own properties.
 */
export function serializeError(
  error: Error,
  seen: WeakSet<object> = new WeakSet<object>(),
): Record<string, unknown> {
  if (seen.has(error)) {
    return { name: error.name, message: '[Circular]' };
  }
  seen.add(error);

  const result: Record<string, unknown> = {
    name: error.name,
    message: error.message,
  };

  if (error.stack !== undefined) {
    result.stack = error.stack;
  }

  if ('cause' in error && (error as { cause?: unknown }).cause !== undefined) {
    result.cause = normalizeValue((error as { cause?: unknown }).cause, seen);
  }

  for (const key of Object.keys(error)) {
    if (key === 'name' || key === 'message' || key === 'stack' || key === 'cause') {
      continue;
    }
    try {
      result[key] = normalizeValue(
        (error as unknown as Record<string, unknown>)[key],
        seen,
      );
    } catch {
      result[key] = '[Unserializable]';
    }
  }

  return result;
}

/**
 * Recursively normalizes any value into a JSON-safe structure:
 * - Converts `Error` instances via `serializeError`
 * - Replaces circular object references with `'[Circular]'`
 * - Converts `bigint` and `symbol` values to strings
 * - Converts `Date` instances to ISO strings
 */
export function normalizeValue(
  value: unknown,
  seen: WeakSet<object> = new WeakSet<object>(),
): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  const type = typeof value;
  if (type === 'string' || type === 'number' || type === 'boolean') {
    return value;
  }
  if (type === 'bigint' || type === 'symbol') {
    return value.toString();
  }
  if (type === 'function') {
    return `[Function: ${(value as { name?: string }).name || 'anonymous'}]`;
  }

  if (value instanceof Error) {
    return serializeError(value, seen);
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  }

  if (typeof value === 'object') {
    if (seen.has(value)) {
      return '[Circular]';
    }
    seen.add(value);

    if (Array.isArray(value)) {
      return value.map((item) => normalizeValue(item, seen));
    }

    const output: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      try {
        output[key] = normalizeValue(
          (value as Record<string, unknown>)[key],
          seen,
        );
      } catch {
        output[key] = '[Unserializable]';
      }
    }
    return output;
  }

  return String(value);
}

/**
 * Safely converts any value to a string for console output.
 * Never throws on circular references, Errors, or BigInts.
 */
export function safeStringify(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  if (value instanceof Error) {
    return value.stack || `${value.name}: ${value.message}`;
  }

  if (value === undefined) {
    return 'undefined';
  }

  try {
    const normalized = normalizeValue(value);
    const json = JSON.stringify(normalized);
    return json === undefined ? String(value) : json;
  } catch {
    return String(value);
  }
}
