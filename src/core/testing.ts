/**
 * Assertion helpers for the built-in Node test runner.
 *
 * Floating point comparisons state their tolerance explicitly: `closeTo(a, b, 12)`
 * means the two must agree to within 1e-12. Indicator identities are checked at 10-12
 * digits, while anything that goes through an exp/log chain is checked looser and
 * says so at the call site.
 */

import assert from "node:assert/strict";

/** Asserts `actual` is a number within 10^-digits of `expected`. */
export function closeTo(
  actual: number | null | undefined,
  expected: number,
  digits = 10,
  message?: string,
): void {
  assert.ok(
    typeof actual === "number" && Number.isFinite(actual),
    message ?? `expected a finite number close to ${expected}, got ${String(actual)}`,
  );
  const tolerance = Math.pow(10, -digits);
  const diff = Math.abs(actual - expected);
  assert.ok(
    diff <= tolerance,
    message ?? `expected ${actual} to be within ${tolerance} of ${expected} (diff ${diff})`,
  );
}

export function equal<T>(actual: T, expected: T, message?: string): void {
  assert.deepStrictEqual(actual, expected, message);
}

export function isNull(actual: unknown, message?: string): void {
  assert.strictEqual(actual, null, message ?? `expected null, got ${String(actual)}`);
}

export function notNull<T>(actual: T | null | undefined, message?: string): T {
  assert.ok(actual !== null && actual !== undefined, message ?? "expected a value, got null");
  return actual;
}

export function greaterThan(actual: number | null | undefined, bound: number, message?: string): void {
  assert.ok(
    typeof actual === "number" && actual > bound,
    message ?? `expected ${String(actual)} > ${bound}`,
  );
}

export function lessThan(actual: number | null | undefined, bound: number, message?: string): void {
  assert.ok(
    typeof actual === "number" && actual < bound,
    message ?? `expected ${String(actual)} < ${bound}`,
  );
}

export function inRange(actual: number, lo: number, hi: number, message?: string): void {
  assert.ok(
    actual >= lo && actual <= hi,
    message ?? `expected ${actual} to be within [${lo}, ${hi}]`,
  );
}

/** Asserts `fn` throws an Error whose message matches `pattern`. */
export function throwsMatching(fn: () => unknown, pattern: RegExp): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof Error, `expected an Error, got ${String(error)}`);
    assert.match(error.message, pattern);
    return true;
  });
}
