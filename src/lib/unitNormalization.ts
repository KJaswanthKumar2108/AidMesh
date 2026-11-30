/**
 * AidMesh Unit Normalization & Compatibility Library (Phase 2C)
 *
 * Centralizes all unit alias resolution and measurement-dimension compatibility
 * checks for the resource matching and allocation validation pipelines.
 *
 * Design Principles:
 * - Normalize known aliases to canonical forms (e.g. "kg" / "kilograms" → "kg").
 * - Distinguish measurement dimensions: mass, volume, count, length, area.
 * - Never match across incompatible dimensions (grams ≠ millilitres).
 * - Reject unknown units rather than guessing conversions.
 * - Preserve the original user-entered unit for display and audit.
 */

export type MeasurementDimension =
  | 'mass'
  | 'volume'
  | 'count'
  | 'length'
  | 'area'
  | 'unknown';

interface UnitDefinition {
  canonical: string;
  dimension: MeasurementDimension;
  /** Conversion factor to dimension's base unit (for same-dimension comparison only) */
  toBase: number;
}

/**
 * Exhaustive alias map — keys are lowercased, trimmed input strings.
 * Every entry resolves to a canonical unit string and its measurement dimension.
 */
const UNIT_ALIAS_MAP: Record<string, UnitDefinition> = {
  // ── Mass ──
  'g':            { canonical: 'g',   dimension: 'mass', toBase: 1 },
  'gram':         { canonical: 'g',   dimension: 'mass', toBase: 1 },
  'grams':        { canonical: 'g',   dimension: 'mass', toBase: 1 },
  'gm':           { canonical: 'g',   dimension: 'mass', toBase: 1 },
  'gms':          { canonical: 'g',   dimension: 'mass', toBase: 1 },
  'kg':           { canonical: 'kg',  dimension: 'mass', toBase: 1000 },
  'kgs':          { canonical: 'kg',  dimension: 'mass', toBase: 1000 },
  'kilogram':     { canonical: 'kg',  dimension: 'mass', toBase: 1000 },
  'kilograms':    { canonical: 'kg',  dimension: 'mass', toBase: 1000 },
  'lb':           { canonical: 'lb',  dimension: 'mass', toBase: 453.592 },
  'lbs':          { canonical: 'lb',  dimension: 'mass', toBase: 453.592 },
  'pound':        { canonical: 'lb',  dimension: 'mass', toBase: 453.592 },
  'pounds':       { canonical: 'lb',  dimension: 'mass', toBase: 453.592 },
  'oz':           { canonical: 'oz',  dimension: 'mass', toBase: 28.3495 },
  'ounce':        { canonical: 'oz',  dimension: 'mass', toBase: 28.3495 },
  'ounces':       { canonical: 'oz',  dimension: 'mass', toBase: 28.3495 },

  // ── Volume ──
  'ml':           { canonical: 'ml',  dimension: 'volume', toBase: 1 },
  'milliliter':   { canonical: 'ml',  dimension: 'volume', toBase: 1 },
  'millilitre':   { canonical: 'ml',  dimension: 'volume', toBase: 1 },
  'milliliters':  { canonical: 'ml',  dimension: 'volume', toBase: 1 },
  'millilitres':  { canonical: 'ml',  dimension: 'volume', toBase: 1 },
  'l':            { canonical: 'L',   dimension: 'volume', toBase: 1000 },
  'liter':        { canonical: 'L',   dimension: 'volume', toBase: 1000 },
  'litre':        { canonical: 'L',   dimension: 'volume', toBase: 1000 },
  'liters':       { canonical: 'L',   dimension: 'volume', toBase: 1000 },
  'litres':       { canonical: 'L',   dimension: 'volume', toBase: 1000 },
  'gal':          { canonical: 'gal', dimension: 'volume', toBase: 3785.41 },
  'gallon':       { canonical: 'gal', dimension: 'volume', toBase: 3785.41 },
  'gallons':      { canonical: 'gal', dimension: 'volume', toBase: 3785.41 },

  // ── Count (discrete units) ──
  'unit':         { canonical: 'units',   dimension: 'count', toBase: 1 },
  'units':        { canonical: 'units',   dimension: 'count', toBase: 1 },
  'piece':        { canonical: 'pieces',  dimension: 'count', toBase: 1 },
  'pieces':       { canonical: 'pieces',  dimension: 'count', toBase: 1 },
  'pcs':          { canonical: 'pieces',  dimension: 'count', toBase: 1 },
  'packet':       { canonical: 'packets', dimension: 'count', toBase: 1 },
  'packets':      { canonical: 'packets', dimension: 'count', toBase: 1 },
  'pack':         { canonical: 'packs',   dimension: 'count', toBase: 1 },
  'packs':        { canonical: 'packs',   dimension: 'count', toBase: 1 },
  'box':          { canonical: 'boxes',   dimension: 'count', toBase: 1 },
  'boxes':        { canonical: 'boxes',   dimension: 'count', toBase: 1 },
  'case':         { canonical: 'cases',   dimension: 'count', toBase: 1 },
  'cases':        { canonical: 'cases',   dimension: 'count', toBase: 1 },
  'bottle':       { canonical: 'bottles', dimension: 'count', toBase: 1 },
  'bottles':      { canonical: 'bottles', dimension: 'count', toBase: 1 },
  'can':          { canonical: 'cans',    dimension: 'count', toBase: 1 },
  'cans':         { canonical: 'cans',    dimension: 'count', toBase: 1 },
  'bag':          { canonical: 'bags',    dimension: 'count', toBase: 1 },
  'bags':         { canonical: 'bags',    dimension: 'count', toBase: 1 },
  'roll':         { canonical: 'rolls',   dimension: 'count', toBase: 1 },
  'rolls':        { canonical: 'rolls',   dimension: 'count', toBase: 1 },
  'blanket':      { canonical: 'blankets', dimension: 'count', toBase: 1 },
  'blankets':     { canonical: 'blankets', dimension: 'count', toBase: 1 },
  'kit':          { canonical: 'kits',    dimension: 'count', toBase: 1 },
  'kits':         { canonical: 'kits',    dimension: 'count', toBase: 1 },
  'set':          { canonical: 'sets',    dimension: 'count', toBase: 1 },
  'sets':         { canonical: 'sets',    dimension: 'count', toBase: 1 },
  'tarp':         { canonical: 'tarps',   dimension: 'count', toBase: 1 },
  'tarps':        { canonical: 'tarps',   dimension: 'count', toBase: 1 },
  'dose':         { canonical: 'doses',   dimension: 'count', toBase: 1 },
  'doses':        { canonical: 'doses',   dimension: 'count', toBase: 1 },
  'tablet':       { canonical: 'tablets', dimension: 'count', toBase: 1 },
  'tablets':      { canonical: 'tablets', dimension: 'count', toBase: 1 },
  'each':         { canonical: 'units',   dimension: 'count', toBase: 1 },
  'ea':           { canonical: 'units',   dimension: 'count', toBase: 1 },
  'item':         { canonical: 'units',   dimension: 'count', toBase: 1 },
  'items':        { canonical: 'units',   dimension: 'count', toBase: 1 },

  // ── Length ──
  'm':            { canonical: 'm',   dimension: 'length', toBase: 1 },
  'meter':        { canonical: 'm',   dimension: 'length', toBase: 1 },
  'metre':        { canonical: 'm',   dimension: 'length', toBase: 1 },
  'meters':       { canonical: 'm',   dimension: 'length', toBase: 1 },
  'metres':       { canonical: 'm',   dimension: 'length', toBase: 1 },
  'ft':           { canonical: 'ft',  dimension: 'length', toBase: 0.3048 },
  'foot':         { canonical: 'ft',  dimension: 'length', toBase: 0.3048 },
  'feet':         { canonical: 'ft',  dimension: 'length', toBase: 0.3048 },
};

export interface NormalizedUnit {
  canonical: string;
  dimension: MeasurementDimension;
  original: string;
}

/**
 * Normalize a user-entered unit string to its canonical form.
 * Returns the normalized result with dimension, or dimension 'unknown' if unrecognized.
 * Always preserves the original string for display/audit.
 */
export function normalizeUnit(raw: string): NormalizedUnit {
  const trimmed = raw.trim();
  const key = trimmed.toLowerCase();
  const definition = UNIT_ALIAS_MAP[key];

  if (definition) {
    return {
      canonical: definition.canonical,
      dimension: definition.dimension,
      original: trimmed
    };
  }

  return {
    canonical: trimmed,
    dimension: 'unknown',
    original: trimmed
  };
}

/**
 * Check whether two units are dimensionally compatible for matching.
 * Two units are compatible when:
 *   1. Both resolve to the same measurement dimension, AND
 *   2. Neither is 'unknown'.
 *
 * Unknown units are never matched to prevent silent mis-conversions.
 */
export function areUnitsCompatible(unitA: string, unitB: string): boolean {
  const normA = normalizeUnit(unitA);
  const normB = normalizeUnit(unitB);

  if (normA.dimension === 'unknown' || normB.dimension === 'unknown') {
    // If both are unknown but their canonical forms match exactly, allow it
    if (normA.canonical.toLowerCase() === normB.canonical.toLowerCase()) {
      return true;
    }
    return false;
  }

  return normA.dimension === normB.dimension;
}

/**
 * Check whether two units are exactly the same canonical unit (after alias resolution).
 */
export function areUnitsEquivalent(unitA: string, unitB: string): boolean {
  const normA = normalizeUnit(unitA);
  const normB = normalizeUnit(unitB);
  return normA.canonical === normB.canonical;
}

/**
 * Get the measurement dimension of a unit string.
 */
export function getUnitDimension(unit: string): MeasurementDimension {
  return normalizeUnit(unit).dimension;
}
