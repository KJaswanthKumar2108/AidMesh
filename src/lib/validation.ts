/**
 * AidMesh Canonical Numeric Validation Library (Phase 2B.1.2)
 * Enforces strict runtime numeric integrity across all allocation boundaries,
 * stock calculations, draft persistence, and reporting metrics.
 */

/**
 * Returns true only when:
 * 1. The value is a JavaScript number.
 * 2. The value is finite (not NaN, not Infinity, not -Infinity).
 * 3. The value is strictly greater than zero (> 0).
 */
export function isStrictPositiveQuantity(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * Returns true only when:
 * 1. The value is a JavaScript number.
 * 2. The value is finite (not NaN, not Infinity, not -Infinity).
 * 3. The value is non-negative (>= 0), allowing explicit zero counts.
 */
export function isNonNegativeQuantity(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}
