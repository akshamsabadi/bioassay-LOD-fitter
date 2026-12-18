/**
 * Unit tests for `src/utils/formatters.ts`.
 * Covers normal operation, boundary/edge conditions, security hardening (ReDoS, prototype safety),
 * and malformed/failure inputs for all exported formatting and tokenization utilities.
 */
import assert from "node:assert/strict";
import {
  toSuperscript,
  shouldUseScientificNotation,
  getScientificParts,
  formatScientificUnicode,
  formatCIRange,
  formatParameterValue,
  formatAdaptiveNumber,
  extractUnitFromAxisLabel,
  getModelDisplayLabel,
  parseReplicateTokens,
} from "./formatters";

/**
 * Tests `toSuperscript` across normal, edge, and unmapped character cases.
 */
function _testToSuperscript(): void {
  // Normal cases
  assert.equal(toSuperscript(-2), "⁻²");
  assert.equal(toSuperscript(4), "⁴");
  assert.equal(toSuperscript("+12"), "⁺¹²");

  // Edge cases
  assert.equal(toSuperscript(0), "⁰");
  assert.equal(toSuperscript(""), "");
  assert.equal(toSuperscript("-1234567890"), "⁻¹²³⁴⁵⁶⁷⁸⁹⁰");

  // Failure / unmapped characters preserved verbatim
  assert.equal(toSuperscript("e-3"), "e⁻³");
  assert.equal(toSuperscript("NaN"), "NaN");
}

/**
 * Tests `shouldUseScientificNotation` across normal, threshold boundary, and non-finite inputs.
 */
function _testShouldUseScientificNotation(): void {
  // Normal cases
  assert.equal(shouldUseScientificNotation(0.005), true);
  assert.equal(shouldUseScientificNotation(-0.005), true);
  assert.equal(shouldUseScientificNotation(25_000), true);
  assert.equal(shouldUseScientificNotation(-25_000), true);
  assert.equal(shouldUseScientificNotation(1.25), false);
  assert.equal(shouldUseScientificNotation(-42.5), false);

  // Edge / boundary cases
  assert.equal(shouldUseScientificNotation(0), false);
  assert.equal(shouldUseScientificNotation(-0), false);
  assert.equal(shouldUseScientificNotation(0.01), false);
  assert.equal(shouldUseScientificNotation(-0.01), false);
  assert.equal(shouldUseScientificNotation(9_999.9999), false);
  assert.equal(shouldUseScientificNotation(10_000), true);
  assert.equal(shouldUseScientificNotation(-10_000), true);
  assert.equal(shouldUseScientificNotation(1_000, 1_000, 0.01), true);
  assert.equal(shouldUseScientificNotation(999.9, 1_000, 0.01), false);

  // Failure / non-finite cases
  assert.equal(shouldUseScientificNotation(Number.NaN), false);
  assert.equal(shouldUseScientificNotation(Number.POSITIVE_INFINITY), false);
  assert.equal(shouldUseScientificNotation(Number.NEGATIVE_INFINITY), false);
}

/**
 * Tests `getScientificParts` across normal, threshold overrides, rounding boundaries,
 * extreme precision clamping, double-rounding avoidance, and non-finite values.
 */
function _testGetScientificParts(): void {
  // Normal decimal range
  const decimalParts = getScientificParts(1.23456, 3);
  assert.deepEqual(decimalParts, {
    mantissa: "1.235",
    decimalEquivalent: "1.235",
    plainText: "1.235",
  });

  // Sub-unit decimal range [0.01, 1) preserving significant figures
  assert.deepEqual(getScientificParts(0.0198, 3), {
    mantissa: "0.0198",
    decimalEquivalent: "0.0198",
    plainText: "0.0198",
  });
  assert.deepEqual(getScientificParts(0.0198, 2), {
    mantissa: "0.0198",
    decimalEquivalent: "0.0198",
    plainText: "0.0198",
  });
  assert.equal(getScientificParts(0.066, 2).mantissa, "0.066");
  assert.equal(getScientificParts(0.069, 2).mantissa, "0.069");
  assert.notEqual(getScientificParts(0.066, 2).mantissa, getScientificParts(0.069, 2).mantissa);
  assert.equal(getScientificParts(0.125, 2).mantissa, "0.125");
  assert.equal(getScientificParts(-0.0198, 2).mantissa, "-0.0198");

  // Normal small scientific number with subtext decimalEquivalent (-4 <= exp < 0)
  const smallParts = getScientificParts(0.004611, 3);
  assert.deepEqual(smallParts, {
    mantissa: "4.611",
    exponent: -3,
    decimalEquivalent: "0.004611",
    plainText: "4.611 × 10^(-3)",
  });

  // Normal large scientific number (no decimalEquivalent)
  const largeParts = getScientificParts(12_500, 2);
  assert.deepEqual(largeParts, {
    mantissa: "1.25",
    exponent: 4,
    decimalEquivalent: undefined,
    plainText: "1.25 × 10^(4)",
  });

  // FMT-01: Caller threshold override (upperThreshold = 1000)
  assert.deepEqual(getScientificParts(1_500.1234, 3, 1_000), {
    mantissa: "1.500",
    exponent: 3,
    decimalEquivalent: undefined,
    plainText: "1.500 × 10^(3)",
  });
  assert.equal(getScientificParts(1_000, 2, 1_000).exponent, 3);
  assert.equal(getScientificParts(999.5, 2, 1_000).exponent, undefined);

  // FMT-07: Rounding across scientific boundaries
  assert.deepEqual(getScientificParts(0.0099999, 3), {
    mantissa: "0.01",
    decimalEquivalent: "0.01",
    plainText: "0.01",
  });
  assert.deepEqual(getScientificParts(-0.0099999, 3), {
    mantissa: "-0.01",
    decimalEquivalent: "-0.01",
    plainText: "-0.01",
  });
  assert.deepEqual(getScientificParts(9_999.9999, 3), {
    mantissa: "1.000",
    exponent: 4,
    decimalEquivalent: undefined,
    plainText: "1.000 × 10^(4)",
  });
  assert.deepEqual(getScientificParts(-9_999.9999, 3), {
    mantissa: "-1.000",
    exponent: 4,
    decimalEquivalent: undefined,
    plainText: "-1.000 × 10^(4)",
  });
  assert.deepEqual(getScientificParts(999.9999, 3, 1_000), {
    mantissa: "1.000",
    exponent: 3,
    decimalEquivalent: undefined,
    plainText: "1.000 × 10^(3)",
  });

  // FMT-07: Extreme / non-finite precision never throws RangeError or collapses to "0"
  assert.equal(getScientificParts(0.05, Number.NaN).mantissa, "0.05");
  assert.equal(getScientificParts(1.23456, Number.POSITIVE_INFINITY).mantissa, "1.235");
  assert.equal(getScientificParts(1.23456, Number.NEGATIVE_INFINITY).mantissa, "1.235");
  assert.equal(getScientificParts(1.23456, -5).mantissa, "1");
  assert.doesNotThrow(() => getScientificParts(0.00461, 100));
  assert.doesNotThrow(() => getScientificParts(0.05, 999));

  // FMT-07: Direct mantissaPart usage avoids double-rounding at high precision
  const highPrecVal = Number("1.2345678901234567e-5");
  const expectedHighPrecMantissa = highPrecVal.toExponential(16).split("e")[0];
  assert.equal(getScientificParts(highPrecVal, 16).mantissa, expectedHighPrecMantissa);

  // Edge cases: zero, -0, -4 exponent boundary, -5 exponent (no subtext), negative values
  assert.deepEqual(getScientificParts(0, 3), {
    mantissa: "0",
    decimalEquivalent: "0",
    plainText: "0",
  });
  assert.deepEqual(getScientificParts(-0, 3), {
    mantissa: "0",
    decimalEquivalent: "0",
    plainText: "0",
  });
  assert.equal(getScientificParts(1e-4, 2).decimalEquivalent, "0.000100");
  assert.equal(getScientificParts(1e-5, 2).decimalEquivalent, undefined);
  assert.equal(getScientificParts(0.01, 3).exponent, undefined);
  assert.equal(getScientificParts(10_000, 3).exponent, 4);
  assert.equal(getScientificParts(-0.0025, 2).mantissa, "-2.50");
  assert.equal(getScientificParts(-0.0025, 2).exponent, -3);

  // Failure / non-finite cases
  assert.deepEqual(getScientificParts(Number.NaN), {
    mantissa: "N/A",
    plainText: "N/A",
  });
  assert.deepEqual(getScientificParts(Number.POSITIVE_INFINITY), {
    mantissa: "+∞",
    plainText: "+∞",
  });
  assert.deepEqual(getScientificParts(Number.NEGATIVE_INFINITY), {
    mantissa: "-∞",
    plainText: "-∞",
  });
}

/**
 * Tests `formatScientificUnicode` across normal, threshold override, edge, and non-finite inputs.
 */
function _testFormatScientificUnicode(): void {
  // Normal cases
  assert.equal(formatScientificUnicode(0.00461, 2), "4.61 × 10⁻³");
  assert.equal(formatScientificUnicode(0.00461, 2, "mM"), "4.61 × 10⁻³ mM");
  assert.equal(formatScientificUnicode(2.5, 2, "ng/mL"), "2.5 ng/mL");
  assert.equal(formatScientificUnicode(0.0198, 2), "0.0198");
  assert.equal(formatScientificUnicode(0.066, 2, "mM"), "0.066 mM");
  assert.equal(formatScientificUnicode(0.069, 2, "mM"), "0.069 mM");
  assert.equal(formatScientificUnicode(0.125, 2), "0.125");
  assert.equal(formatScientificUnicode(-0.0198, 2), "-0.0198");

  // FMT-01: Custom upperThreshold = 1000
  assert.equal(formatScientificUnicode(1_500.1234, 3, undefined, 1_000), "1.500 × 10³");
  assert.equal(formatScientificUnicode(1_500.1234, 2, "nM", 1_000), "1.50 × 10³ nM");

  // FMT-07: Rounding boundary crossing & precision safety
  assert.equal(formatScientificUnicode(0.0099999, 3), "0.01");
  assert.equal(formatScientificUnicode(9_999.9999, 3), "1.000 × 10⁴");
  assert.equal(formatScientificUnicode(0.05, Number.NaN), "0.05");

  // Edge cases
  assert.equal(formatScientificUnicode(0, 2), "0");
  assert.equal(formatScientificUnicode(0, 2, "mM"), "0 mM");
  assert.equal(formatScientificUnicode(0.01, 2), "0.01");
  assert.equal(formatScientificUnicode(10_000, 2), "1.00 × 10⁴");
  assert.equal(formatScientificUnicode(-15_000, 1, "pg/mL"), "-1.5 × 10⁴ pg/mL");

  // Failure cases (units should not be appended to N/A or infinity symbols)
  assert.equal(formatScientificUnicode(Number.NaN, 2, "mM"), "N/A");
  assert.equal(formatScientificUnicode(Number.POSITIVE_INFINITY, 2, "mM"), "+∞");
  assert.equal(formatScientificUnicode(Number.NEGATIVE_INFINITY, 2, "mM"), "-∞");
}

/**
 * Tests `formatCIRange` across normal, edge, and non-finite bounds.
 */
function _testFormatCIRange(): void {
  // Normal cases
  assert.equal(
    formatCIRange(0.003682, 0.005551, 3),
    "[3.682 × 10⁻³, 5.551 × 10⁻³]"
  );
  assert.equal(formatCIRange(1.2, 3.4, 2), "[1.2, 3.4]");
  assert.equal(formatCIRange(0.015, 0.025, 2), "[0.015, 0.025]");
  assert.equal(formatCIRange(0.066, 0.069, 2), "[0.066, 0.069]");

  // Edge cases
  assert.equal(formatCIRange(0, 0, 2), "[0, 0]");
  assert.equal(formatCIRange(0.01, 10_000, 2), "[0.01, 1.00 × 10⁴]");

  // Failure cases
  assert.equal(formatCIRange(Number.NaN, 1.0), "N/A");
  assert.equal(formatCIRange(1.0, Number.NaN), "N/A");
  assert.equal(formatCIRange(0.1, Number.POSITIVE_INFINITY), "N/A");
  assert.equal(formatCIRange(Number.NEGATIVE_INFINITY, 0.5), "N/A");
}

/**
 * Tests `formatParameterValue` across normal, threshold boundary, -0 normalization, and non-finite inputs.
 */
function _testFormatParameterValue(): void {
  // Normal cases (FMT-01: >= 1000 uses scientific notation!)
  assert.equal(formatParameterValue(1.23456), "1.2346");
  assert.equal(formatParameterValue(0.0025), "2.500 × 10⁻³");
  assert.equal(formatParameterValue(1_500.1234), "1.500 × 10³");
  assert.equal(formatParameterValue(15_000), "1.500 × 10⁴");

  // Edge cases & FMT-07 rounding boundaries + -0 normalization
  assert.equal(formatParameterValue(0), "0.0000");
  assert.equal(formatParameterValue(-0), "0.0000");
  assert.equal(formatParameterValue(0.01), "0.0100");
  assert.equal(formatParameterValue(999.9), "999.9000");
  assert.equal(formatParameterValue(999.99999), "1.000 × 10³");
  assert.equal(formatParameterValue(0.0099999), "0.0100");
  assert.equal(formatParameterValue(1_000), "1.000 × 10³");
  assert.equal(formatParameterValue(10_000), "1.000 × 10⁴");
  assert.equal(formatParameterValue(-10_000, 2, 3), "-1.00 × 10⁴");
  assert.equal(formatParameterValue(1.5, 2, 3), "1.500");
  assert.equal(formatParameterValue(-0.01, 2, 1), "0.0");
  assert.equal(formatParameterValue(1.5, Number.NaN, Number.NaN), "1.5000");
  assert.doesNotThrow(() => formatParameterValue(1.5, 200, 200));

  // Failure cases
  assert.equal(formatParameterValue(Number.NaN), "N/A");
  assert.equal(formatParameterValue(Number.POSITIVE_INFINITY), "+∞");
  assert.equal(formatParameterValue(Number.NEGATIVE_INFINITY), "-∞");
}

/**
 * Tests `formatAdaptiveNumber` for ultra-low signals, large values, zero, -0, and non-finite inputs (FMT-01).
 */
function _testFormatAdaptiveNumber(): void {
  assert.equal(formatAdaptiveNumber(Number.NaN), "N/A");
  assert.equal(formatAdaptiveNumber(Number.POSITIVE_INFINITY), "+∞");
  assert.equal(formatAdaptiveNumber(Number.NEGATIVE_INFINITY), "-∞");
  assert.equal(formatAdaptiveNumber(0), "0");
  assert.equal(formatAdaptiveNumber(-0), "0");

  // Ultra-low non-zero signals must NOT collapse to "0.0000"
  assert.equal(formatAdaptiveNumber(1e-5), "1.000 × 10⁻⁵");
  assert.equal(formatAdaptiveNumber(-4.25e-6), "-4.250 × 10⁻⁶");
  assert.equal(formatAdaptiveNumber(0.0005), "5.000 × 10⁻⁴");

  // Standard fixed range [1e-3, 1e4)
  assert.equal(formatAdaptiveNumber(0.001), "0.0010");
  assert.equal(formatAdaptiveNumber(0.0852), "0.0852");
  assert.equal(formatAdaptiveNumber(123.45678), "123.4568");
  assert.equal(formatAdaptiveNumber(0.99985, 5), "0.99985");

  // Rounding across boundaries & -0 normalization
  assert.equal(formatAdaptiveNumber(0.00099999), "0.0010");
  assert.equal(formatAdaptiveNumber(9_999.99999), "1.000 × 10⁴");
  assert.equal(formatAdaptiveNumber(10_000), "1.000 × 10⁴");
  assert.equal(formatAdaptiveNumber(-0.001, 2, 2), "0.00");
  assert.doesNotThrow(() => formatAdaptiveNumber(1e-5, Number.NaN, 500));
}

/**
 * Tests `extractUnitFromAxisLabel` across balanced/nested brackets, qualifiers, stop-words,
 * compound units, and linear-time ReDoS immunity (FMT-08 & SEC-01).
 */
function _testExtractUnitFromAxisLabel(): void {
  // Normal cases
  assert.equal(extractUnitFromAxisLabel("Concentration (mM)"), "mM");
  assert.equal(extractUnitFromAxisLabel("Analyte Dose [ng/mL]"), "ng/mL");
  assert.equal(extractUnitFromAxisLabel("ug/mL"), "ug/mL");

  // FMT-08: Multiple brackets, nested parentheses, qualifiers, compound units
  assert.equal(extractUnitFromAxisLabel("Conc (EC50) (nM)"), "nM");
  assert.equal(extractUnitFromAxisLabel("Signal (copies/(100 uL))"), "copies/(100 uL)");
  assert.equal(extractUnitFromAxisLabel("Signal [counts/(100 uL)]"), "counts/(100 uL)");
  assert.equal(extractUnitFromAxisLabel("ng/mL (diluted)"), "ng/mL");
  assert.equal(extractUnitFromAxisLabel("Conc (mM) (diluted)"), "mM");
  assert.equal(extractUnitFromAxisLabel("copies/100uL"), "copies/100uL");

  // Edge cases & descriptor stop-words
  assert.equal(extractUnitFromAxisLabel(""), "");
  assert.equal(extractUnitFromAxisLabel("   "), "");
  assert.equal(extractUnitFromAxisLabel("Concentration ( pg/mL )"), "pg/mL");
  assert.equal(extractUnitFromAxisLabel("Concentration"), "");
  assert.equal(extractUnitFromAxisLabel("CONC"), "");
  assert.equal(extractUnitFromAxisLabel("dose"), "");
  assert.equal(extractUnitFromAxisLabel("Signal"), "");
  assert.equal(extractUnitFromAxisLabel("Analyte"), "");
  assert.equal(extractUnitFromAxisLabel("Sample"), "");
  assert.equal(extractUnitFromAxisLabel("Readout"), "");
  assert.equal(extractUnitFromAxisLabel("Response"), "");
  assert.equal(extractUnitFromAxisLabel("Intensity"), "");
  assert.equal(extractUnitFromAxisLabel("Fluorescence"), "");
  assert.equal(extractUnitFromAxisLabel("Absorbance"), "");
  assert.equal(extractUnitFromAxisLabel("Mean Signal (log)"), "");
  assert.equal(extractUnitFromAxisLabel("Conc (EC50)"), "");
  assert.equal(extractUnitFromAxisLabel("copies/uL"), "copies/uL");

  // Failure / rejected label cases (empty/unmatched brackets & overly long labels)
  assert.equal(extractUnitFromAxisLabel("Arbitrary Long Unbracketed Label"), "");
  assert.equal(extractUnitFromAxisLabel("Concentration ()"), "");
  assert.equal(extractUnitFromAxisLabel("Conc ()"), "");
  assert.equal(extractUnitFromAxisLabel("mM ()"), "");
  assert.equal(extractUnitFromAxisLabel("mM ("), "");
  assert.equal(extractUnitFromAxisLabel("mM )"), "");
  assert.equal(extractUnitFromAxisLabel("(())"), "");

  // SEC-01: Linear-time ReDoS regression checks (< 50 ms on 60k pathological input)
  const t0 = performance.now();
  assert.equal(extractUnitFromAxisLabel("(".repeat(60_000)), "");
  const elapsedOpenParens = performance.now() - t0;
  assert.ok(
    elapsedOpenParens < 50,
    `Expected linear ReDoS-free unit extraction for 60k '(', took ${elapsedOpenParens.toFixed(2)}ms`
  );

  const t1 = performance.now();
  assert.equal(extractUnitFromAxisLabel("(".repeat(30_000) + "]".repeat(30_000)), "");
  const elapsedMismatch = performance.now() - t1;
  assert.ok(
    elapsedMismatch < 50,
    `Expected linear ReDoS-free unit extraction for mismatched brackets, took ${elapsedMismatch.toFixed(2)}ms`
  );
}

/**
 * Tests `getModelDisplayLabel` across known model keys, case variations, unknown keys,
 * and prototype-chain safety (SEC-04).
 */
function _testGetModelDisplayLabel(): void {
  // Normal cases
  assert.equal(getModelDisplayLabel("linear"), "Linear Model");
  assert.equal(getModelDisplayLabel("langmuir"), "Langmuir Isotherm");
  assert.equal(getModelDisplayLabel("4pl"), "4PL Sigmoidal");
  assert.equal(getModelDisplayLabel("5pl"), "5PL Asymmetric");

  // Edge cases
  assert.equal(getModelDisplayLabel("  4PL "), "4PL Sigmoidal");
  assert.equal(getModelDisplayLabel("LANGMUIR"), "Langmuir Isotherm");

  // SEC-04: Prototype-chain keys must NOT return Object.prototype properties
  assert.equal(getModelDisplayLabel("constructor"), "CONSTRUCTOR");
  assert.equal(getModelDisplayLabel("__proto__"), "__PROTO__");
  assert.equal(getModelDisplayLabel("toString"), "TOSTRING");
  assert.equal(getModelDisplayLabel("valueOf"), "VALUEOF");
  assert.equal(getModelDisplayLabel("hasOwnProperty"), "HASOWNPROPERTY");

  // Failure / fallback cases
  assert.equal(getModelDisplayLabel("custom"), "CUSTOM");
  assert.equal(getModelDisplayLabel(""), "");
}

/**
 * Tests `parseReplicateTokens` across normal lists, mixed delimiters/whitespace,
 * strict finite validation (CSV-09), and ReDoS timing checks (SEC-01).
 */
function _testParseReplicateTokens(): void {
  // Normal case
  const raw = "0.08, 0.12, 0.10";
  const tokens = parseReplicateTokens(raw);
  assert.equal(tokens.map((t) => t.text).join(""), raw);
  const replicateOnly = tokens.filter((t) => t.isReplicate);
  assert.deepEqual(replicateOnly, [
    { text: "0.08", isReplicate: true, repIndex: 0, numericValue: 0.08 },
    { text: "0.12", isReplicate: true, repIndex: 1, numericValue: 0.12 },
    { text: "0.10", isReplicate: true, repIndex: 2, numericValue: 0.1 },
  ]);

  // CSV-09: Invalid tokens must NOT receive isReplicate=true or shift repIndex
  const mixedInvalid = "0.08, abc, N/A, -, Infinity, -Infinity, 1e500, 12abc, 0x10, ., -1.5e-3; .5";
  const invalidTokens = parseReplicateTokens(mixedInvalid);
  assert.equal(invalidTokens.map((t) => t.text).join(""), mixedInvalid);
  const validReps = invalidTokens.filter((t) => t.isReplicate);
  assert.deepEqual(validReps, [
    { text: "0.08", isReplicate: true, repIndex: 0, numericValue: 0.08 },
    { text: "-1.5e-3", isReplicate: true, repIndex: 1, numericValue: -0.0015 },
    { text: ".5", isReplicate: true, repIndex: 2, numericValue: 0.5 },
  ]);

  // Edge cases: mixed delimiters, leading/trailing spaces, empty string, whitespace-only
  const mixedRaw = "  0.15;\t0.17 , 0.16  ";
  const mixedTokens = parseReplicateTokens(mixedRaw);
  assert.equal(mixedTokens.map((t) => t.text).join(""), mixedRaw);
  assert.equal(mixedTokens.filter((t) => t.isReplicate).length, 3);

  assert.deepEqual(parseReplicateTokens(""), []);
  assert.deepEqual(parseReplicateTokens("   "), [{ text: "   ", isReplicate: false }]);

  // Failure / delimiter-only input
  const delimOnly = " , ; \t ";
  const delimTokens = parseReplicateTokens(delimOnly);
  assert.equal(delimTokens.map((t) => t.text).join(""), delimOnly);
  assert.equal(delimTokens.some((t) => t.isReplicate), false);

  // SEC-01: Linear-time whitespace trimming & strict number regex (< 50 ms on 60k input)
  const paddedLeading = `${" ".repeat(60_000)}1`;
  const t0 = performance.now();
  const paddedTokens = parseReplicateTokens(paddedLeading);
  const elapsedLeading = performance.now() - t0;
  assert.ok(
    elapsedLeading < 50,
    `Expected linear trimming for 60k leading spaces, took ${elapsedLeading.toFixed(2)}ms`
  );
  assert.equal(paddedTokens.map((t) => t.text).join(""), paddedLeading);
  assert.deepEqual(
    paddedTokens.filter((t) => t.isReplicate),
    [{ text: "1", isReplicate: true, repIndex: 0, numericValue: 1 }]
  );

  const longInvalidNum = `${"1".repeat(60_000)}a`;
  const t1 = performance.now();
  const longInvalidTokens = parseReplicateTokens(longInvalidNum);
  const elapsedNum = performance.now() - t1;
  assert.ok(
    elapsedNum < 50,
    `Expected linear non-backtracking number regex, took ${elapsedNum.toFixed(2)}ms`
  );
  assert.equal(longInvalidTokens.some((t) => t.isReplicate), false);
}

/**
 * Runs all formatter unit tests.
 */
function _runAllFormatterTests(): void {
  _testToSuperscript();
  _testShouldUseScientificNotation();
  _testGetScientificParts();
  _testFormatScientificUnicode();
  _testFormatCIRange();
  _testFormatParameterValue();
  _testFormatAdaptiveNumber();
  _testExtractUnitFromAxisLabel();
  _testGetModelDisplayLabel();
  _testParseReplicateTokens();
  console.log("All formatters unit tests completed successfully!");
}

_runAllFormatterTests();
