/**
 * Numeric and text formatting utilities for scientific notation, confidence intervals,
 * curve model labels, axis units, and replicate input tokenization.
 */

/**
 * Structured representation of a number formatted for scientific or decimal display.
 */
export interface ScientificParts {
  /** Formatted significand (mantissa) or special symbol ("N/A", "+∞", "-∞", "0"). */
  mantissa: string;
  /** Base-10 exponent when scientific notation is used; undefined for standard decimals. */
  exponent?: number;
  /** Plain decimal string equivalent for moderate negative exponents or standard decimals. */
  decimalEquivalent?: string;
  /** Plain-text representation suitable for tooltips or fallback text. */
  plainText: string;
}

/**
 * Token segment parsed from a raw replicate signals input string.
 */
export interface ReplicateToken {
  /** Raw text slice belonging to this token (delimiter, whitespace, or value). */
  text: string;
  /** True when this token represents a valid finite numeric replicate value. */
  isReplicate: boolean;
  /** Zero-based replicate index when `isReplicate` is true. */
  repIndex?: number;
  /** Parsed finite numeric value when `isReplicate` is true. */
  numericValue?: number;
}

const _SUPERSCRIPT_CHAR_MAP: Readonly<Record<string, string>> = {
  "-": "⁻",
  "+": "⁺",
  "0": "⁰",
  "1": "¹",
  "2": "²",
  "3": "³",
  "4": "⁴",
  "5": "⁵",
  "6": "⁶",
  "7": "⁷",
  "8": "⁸",
  "9": "⁹",
};

const _SCIENTIFIC_LOWER_THRESHOLD = 0.01;
const _SCIENTIFIC_UPPER_THRESHOLD = 10_000;
const _PARAMETER_SCIENTIFIC_UPPER_THRESHOLD = 1_000;
const _ADAPTIVE_LOWER_THRESHOLD = 1e-3;
const _ADAPTIVE_UPPER_THRESHOLD = 1e4;
const _MIN_SUBTEXT_EXPONENT = -4;
const _DEFAULT_SCIENTIFIC_PRECISION = 3;
const _DEFAULT_UNICODE_PRECISION = 2;
const _DEFAULT_PARAMETER_FIXED_PRECISION = 4;
const _DEFAULT_ADAPTIVE_FIXED_DECIMALS = 4;
const _MAX_FORMAT_PRECISION = 20;
const _MAX_TO_FIXED_DIGITS = 100;

const _NOT_AVAILABLE_TEXT = "N/A";
const _POSITIVE_INFINITY_TEXT = "+∞";
const _NEGATIVE_INFINITY_TEXT = "-∞";

const _NEGATIVE_ZERO_STRING_REGEX = /^-0(?:\.0+)?$/;
const _STRICT_FINITE_NUMBER_REGEX = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const _REPLICATE_DELIMITER_SPLIT_REGEX = /([,;\t]+)/;
const _REPLICATE_DELIMITER_ONLY_REGEX = /^[,;\t]+$/;
const _NON_BRACKET_CONTENT_REGEX = /[^\s()[\]]/;

const _AXIS_QUALIFIER_WORDS: ReadonlySet<string> = new Set([
  "diluted",
  "normalized",
  "mean",
  "log",
  "linear",
  "ec50",
  "ic50",
  "lod",
  "std",
  "standard",
  "analyte",
  "sample",
  "blank",
  "signal",
  "intensity",
  "response",
  "readout",
  "concentration",
  "conc",
  "dose",
  "amount",
  "dilution",
  "x",
  "y",
]);

const _AXIS_DESCRIPTOR_STOP_WORDS: ReadonlySet<string> = new Set([
  ..._AXIS_QUALIFIER_WORDS,
  "fluorescence",
  "absorbance",
]);

const _MAX_UNBRACKETED_UNIT_LENGTH = 16;

const _MODEL_DISPLAY_LABELS: Readonly<Record<string, string>> = {
  linear: "Linear Model",
  langmuir: "Langmuir Isotherm",
  "4pl": "4PL Sigmoidal",
  "5pl": "5PL Asymmetric",
};

/**
 * Clamps a caller-supplied precision value into `[0, 20]`, falling back to `defaultPrecision`
 * when `precision` is non-finite (`NaN`, `±Infinity`).
 *
 * @param precision - Requested precision digits.
 * @param defaultPrecision - Fallback precision when `precision` is non-finite.
 * @returns Integer precision guaranteed safe for `toFixed` and `toExponential`.
 */
function _clampPrecision(precision: number, defaultPrecision: number): number {
  if (!Number.isFinite(precision)) {
    return defaultPrecision;
  }
  return Math.min(_MAX_FORMAT_PRECISION, Math.max(0, Math.trunc(precision)));
}

/**
 * Resolves valid upper and lower scientific notation thresholds, falling back to defaults
 * if invalid values are supplied.
 */
function _resolveThresholds(
  upperThreshold: number,
  lowerThreshold: number
): { upper: number; lower: number } {
  const upper =
    !Number.isNaN(upperThreshold) && upperThreshold > 0
      ? upperThreshold
      : _SCIENTIFIC_UPPER_THRESHOLD;
  const lower =
    !Number.isNaN(lowerThreshold) && lowerThreshold >= 0
      ? lowerThreshold
      : _SCIENTIFIC_LOWER_THRESHOLD;
  return { upper, lower };
}

/**
 * Strips leading minus signs from formatted zero strings (e.g., `"-0"` -> `"0"`, `"-0.0"` -> `"0.0"`).
 *
 * @param formatted - Formatted numeric string.
 * @returns Normalized string without negative zero sign.
 */
function _normalizeNegativeZeroString(formatted: string): string {
  return _NEGATIVE_ZERO_STRING_REGEX.test(formatted) ? formatted.slice(1) : formatted;
}

/**
 * Converts a number or string of digits/signs into Unicode superscript characters (e.g., `-2` -> `"⁻²"`).
 *
 * @param value - Numeric exponent or string representation to convert.
 * @returns String with digits and signs mapped to Unicode superscripts.
 */
export function toSuperscript(value: number | string): string {
  return String(value)
    .split("")
    .map((char: string): string =>
      Object.hasOwn(_SUPERSCRIPT_CHAR_MAP, char) ? _SUPERSCRIPT_CHAR_MAP[char] : char
    )
    .join("");
}

/**
 * Determines whether a finite non-zero number should be formatted using scientific notation
 * based on lower and upper magnitude thresholds.
 *
 * @param value - Numeric value to evaluate.
 * @param upperThreshold - Upper absolute value threshold (inclusive) for scientific notation (default `10_000`).
 * @param lowerThreshold - Lower absolute value threshold (exclusive) for scientific notation (default `0.01`).
 * @returns True if `value` is finite, non-zero, and outside `[lowerThreshold, upperThreshold)`.
 */
export function shouldUseScientificNotation(
  value: number,
  upperThreshold: number = _SCIENTIFIC_UPPER_THRESHOLD,
  lowerThreshold: number = _SCIENTIFIC_LOWER_THRESHOLD
): boolean {
  if (!Number.isFinite(value)) {
    return false;
  }
  const { upper, lower } = _resolveThresholds(upperThreshold, lowerThreshold);
  const absValue = Math.abs(value);
  return absValue > 0 && (absValue < lower || absValue >= upper);
}

/**
 * Computes the effective number of decimal places for standard (non-exponential) formatting
 * so that sub-unit numbers in `(0, 1)` retain `clampedPrecision` significant figures after
 * any leading fractional zeros (e.g., `0.0198` and `0.066` vs `0.069`).
 *
 * @param value - Finite non-zero numeric value being formatted in standard decimal notation.
 * @param clampedPrecision - Non-negative integer precision requested by the caller.
 * @returns Total fractional decimal places to pass to `Number.prototype.toFixed` (clamped to `[0, 100]`).
 */
function _computeStandardDecimalPlaces(value: number, clampedPrecision: number): number {
  const absValue = Math.abs(value);
  if (absValue > 0 && absValue < 1) {
    const leadingZeroOffset = Math.max(0, -Math.floor(Math.log10(absValue)));
    return Math.min(_MAX_TO_FIXED_DIGITS, clampedPrecision + leadingZeroOffset);
  }
  return Math.min(_MAX_TO_FIXED_DIGITS, clampedPrecision);
}

/**
 * Builds `ScientificParts` directly from an already-formatted `toExponential` string
 * without double-rounding the mantissa.
 */
function _buildScientificPartsFromExpStr(
  sourceValue: number,
  expStr: string,
  clampedPrecision: number
): ScientificParts {
  const [mantissaPart, expPart] = expStr.split("e");
  const exponent = parseInt(expPart, 10);
  const mantissa = _normalizeNegativeZeroString(mantissaPart);

  let decimalEquivalent: string | undefined;
  if (exponent >= _MIN_SUBTEXT_EXPONENT && exponent < 0) {
    const decimalDigits = Math.min(_MAX_TO_FIXED_DIGITS, Math.abs(exponent) + clampedPrecision);
    decimalEquivalent = _normalizeNegativeZeroString(sourceValue.toFixed(decimalDigits));
  }

  const plainText = `${mantissa} × 10^(${exponent})`;
  return { mantissa, exponent, decimalEquivalent, plainText };
}

/**
 * Builds `ScientificParts` for a finite non-zero number formatted in standard decimal notation.
 */
function _buildDecimalParts(value: number, clampedPrecision: number): ScientificParts {
  const decimalPlaces = _computeStandardDecimalPlaces(value, clampedPrecision);
  const roundedValue = Number(value.toFixed(decimalPlaces));
  if (roundedValue === 0) {
    return { mantissa: "0", decimalEquivalent: "0", plainText: "0" };
  }
  const normalized = Object.is(roundedValue, -0) ? 0 : roundedValue;
  const decimalStr = normalized.toString();
  return { mantissa: decimalStr, decimalEquivalent: decimalStr, plainText: decimalStr };
}

/**
 * Decomposes any numeric value into structured scientific notation or decimal display parts.
 * Re-evaluates scientific thresholds after rounding to prevent boundary artifacts such as
 * `0.0099999` rendering as `1.000 × 10⁻²` or `9999.9999` rendering as `10000`.
 *
 * @param value - Numeric value to decompose.
 * @param precision - Number of decimal places for the mantissa or decimal representation (default `3`).
 * @param upperThreshold - Optional upper scientific threshold (default `10_000`).
 * @param lowerThreshold - Optional lower scientific threshold (default `0.01`).
 * @returns Structured `ScientificParts` object containing mantissa, optional exponent, and plainText.
 */
export function getScientificParts(
  value: number,
  precision: number = _DEFAULT_SCIENTIFIC_PRECISION,
  upperThreshold: number = _SCIENTIFIC_UPPER_THRESHOLD,
  lowerThreshold: number = _SCIENTIFIC_LOWER_THRESHOLD
): ScientificParts {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return { mantissa: _NOT_AVAILABLE_TEXT, plainText: _NOT_AVAILABLE_TEXT };
  }
  if (!Number.isFinite(value)) {
    const infinitySymbol = value > 0 ? _POSITIVE_INFINITY_TEXT : _NEGATIVE_INFINITY_TEXT;
    return { mantissa: infinitySymbol, plainText: infinitySymbol };
  }
  if (value === 0) {
    return { mantissa: "0", decimalEquivalent: "0", plainText: "0" };
  }

  const clampedPrecision = _clampPrecision(precision, _DEFAULT_SCIENTIFIC_PRECISION);
  const { upper, lower } = _resolveThresholds(upperThreshold, lowerThreshold);

  if (shouldUseScientificNotation(value, upper, lower)) {
    const expStr = value.toExponential(clampedPrecision);
    const roundedValue = Number(expStr);
    if (
      Number.isFinite(roundedValue) &&
      roundedValue !== 0 &&
      !shouldUseScientificNotation(roundedValue, upper, lower)
    ) {
      return _buildDecimalParts(roundedValue, clampedPrecision);
    }
    return _buildScientificPartsFromExpStr(value, expStr, clampedPrecision);
  }

  const decimalPlaces = _computeStandardDecimalPlaces(value, clampedPrecision);
  const roundedValue = Number(value.toFixed(decimalPlaces));
  if (roundedValue === 0) {
    return { mantissa: "0", decimalEquivalent: "0", plainText: "0" };
  }
  if (shouldUseScientificNotation(roundedValue, upper, lower)) {
    const expStr = roundedValue.toExponential(clampedPrecision);
    return _buildScientificPartsFromExpStr(roundedValue, expStr, clampedPrecision);
  }
  const normalized = Object.is(roundedValue, -0) ? 0 : roundedValue;
  const decimalStr = normalized.toString();
  return { mantissa: decimalStr, decimalEquivalent: decimalStr, plainText: decimalStr };
}

/**
 * Formats a numeric value using Unicode scientific notation (e.g., `"4.61 × 10⁻²"`)
 * for plain-text contexts such as tooltips, table exports, and Markdown reports.
 *
 * @param value - Numeric value to format.
 * @param precision - Number of decimal places in the mantissa or decimal output (default `2`).
 * @param unit - Optional measurement unit suffix (e.g., `"mM"`).
 * @param upperThreshold - Optional upper scientific threshold (default `10_000`).
 * @param lowerThreshold - Optional lower scientific threshold (default `0.01`).
 * @returns Formatted plain-text number with optional unit.
 */
export function formatScientificUnicode(
  value: number,
  precision: number = _DEFAULT_UNICODE_PRECISION,
  unit?: string,
  upperThreshold: number = _SCIENTIFIC_UPPER_THRESHOLD,
  lowerThreshold: number = _SCIENTIFIC_LOWER_THRESHOLD
): string {
  const clampedPrecision = _clampPrecision(precision, _DEFAULT_UNICODE_PRECISION);
  const parts = getScientificParts(value, clampedPrecision, upperThreshold, lowerThreshold);

  if (
    parts.mantissa === _NOT_AVAILABLE_TEXT ||
    parts.mantissa === _POSITIVE_INFINITY_TEXT ||
    parts.mantissa === _NEGATIVE_INFINITY_TEXT
  ) {
    return parts.mantissa;
  }

  const formattedNumber =
    parts.exponent !== undefined
      ? `${parts.mantissa} × 10${toSuperscript(parts.exponent)}`
      : parts.mantissa;

  const cleanUnit = unit?.trim();
  return cleanUnit ? `${formattedNumber} ${cleanUnit}` : formattedNumber;
}

/**
 * Formats a confidence interval `[low, high]` using Unicode scientific notation when appropriate.
 *
 * @param low - Lower bound of the confidence interval.
 * @param high - Upper bound of the confidence interval.
 * @param precision - Number of decimal places for each bound (default `3`).
 * @returns Formatted range string `[low, high]`, or `"N/A"` if either bound is non-finite.
 */
export function formatCIRange(
  low: number,
  high: number,
  precision: number = _DEFAULT_SCIENTIFIC_PRECISION
): string {
  if (!Number.isFinite(low) || !Number.isFinite(high)) {
    return _NOT_AVAILABLE_TEXT;
  }
  const clampedPrecision = _clampPrecision(precision, _DEFAULT_SCIENTIFIC_PRECISION);
  return `[${formatScientificUnicode(low, clampedPrecision)}, ${formatScientificUnicode(high, clampedPrecision)}]`;
}

/**
 * Formats a fitted curve parameter value, switching to Unicode scientific notation when
 * `|value| >= 1000` or `0 < |value| < 0.01`, and using fixed decimal precision otherwise.
 *
 * @param value - Parameter numeric value.
 * @param sciPrecision - Mantissa decimal places when scientific notation is used (default `3`).
 * @param fixedPrecision - Decimal places when fixed notation is used (default `4`).
 * @returns Formatted parameter string.
 */
export function formatParameterValue(
  value: number,
  sciPrecision: number = _DEFAULT_SCIENTIFIC_PRECISION,
  fixedPrecision: number = _DEFAULT_PARAMETER_FIXED_PRECISION
): string {
  const clampedSci = _clampPrecision(sciPrecision, _DEFAULT_SCIENTIFIC_PRECISION);
  const clampedFixed = _clampPrecision(fixedPrecision, _DEFAULT_PARAMETER_FIXED_PRECISION);

  if (!Number.isFinite(value)) {
    return formatScientificUnicode(
      value,
      clampedSci,
      undefined,
      _PARAMETER_SCIENTIFIC_UPPER_THRESHOLD,
      _SCIENTIFIC_LOWER_THRESHOLD
    );
  }

  if (value === 0) {
    return (0).toFixed(clampedFixed);
  }

  if (
    shouldUseScientificNotation(
      value,
      _PARAMETER_SCIENTIFIC_UPPER_THRESHOLD,
      _SCIENTIFIC_LOWER_THRESHOLD
    )
  ) {
    const roundedSci = Number(value.toExponential(clampedSci));
    if (
      Number.isFinite(roundedSci) &&
      roundedSci !== 0 &&
      !shouldUseScientificNotation(
        roundedSci,
        _PARAMETER_SCIENTIFIC_UPPER_THRESHOLD,
        _SCIENTIFIC_LOWER_THRESHOLD
      )
    ) {
      return _normalizeNegativeZeroString(roundedSci.toFixed(clampedFixed));
    }
    return formatScientificUnicode(
      value,
      clampedSci,
      undefined,
      _PARAMETER_SCIENTIFIC_UPPER_THRESHOLD,
      _SCIENTIFIC_LOWER_THRESHOLD
    );
  }

  const fixedStr = value.toFixed(clampedFixed);
  const roundedFixed = Number(fixedStr);
  if (
    shouldUseScientificNotation(
      roundedFixed,
      _PARAMETER_SCIENTIFIC_UPPER_THRESHOLD,
      _SCIENTIFIC_LOWER_THRESHOLD
    )
  ) {
    return formatScientificUnicode(
      roundedFixed,
      clampedSci,
      undefined,
      _PARAMETER_SCIENTIFIC_UPPER_THRESHOLD,
      _SCIENTIFIC_LOWER_THRESHOLD
    );
  }

  return _normalizeNegativeZeroString(fixedStr);
}

/**
 * Formats an analytical metric or signal value adaptively so ultra-low non-zero values
 * (`0 < |val| < 1e-3`) and large values (`|val| >= 1e4`) render in Unicode scientific
 * notation instead of collapsing to `"0.0000"`.
 *
 * @param val - Numeric value to format.
 * @param fixedDecimals - Fixed decimal places for values in `[1e-3, 1e4)` (default `4`).
 * @param sciPrecision - Mantissa decimal places for scientific notation (default `3`).
 * @returns `"N/A"` for `NaN`, `"+∞"`/`"-∞"` for infinities, `"0"` for zero, or formatted string.
 */
export function formatAdaptiveNumber(
  val: number,
  fixedDecimals: number = _DEFAULT_ADAPTIVE_FIXED_DECIMALS,
  sciPrecision: number = _DEFAULT_SCIENTIFIC_PRECISION
): string {
  if (val === null || val === undefined || Number.isNaN(val)) {
    return _NOT_AVAILABLE_TEXT;
  }
  if (!Number.isFinite(val)) {
    return val > 0 ? _POSITIVE_INFINITY_TEXT : _NEGATIVE_INFINITY_TEXT;
  }
  if (val === 0) {
    return "0";
  }

  const clampedFixed = _clampPrecision(fixedDecimals, _DEFAULT_ADAPTIVE_FIXED_DECIMALS);
  const clampedSci = _clampPrecision(sciPrecision, _DEFAULT_SCIENTIFIC_PRECISION);

  if (shouldUseScientificNotation(val, _ADAPTIVE_UPPER_THRESHOLD, _ADAPTIVE_LOWER_THRESHOLD)) {
    const roundedSci = Number(val.toExponential(clampedSci));
    if (
      Number.isFinite(roundedSci) &&
      roundedSci !== 0 &&
      !shouldUseScientificNotation(
        roundedSci,
        _ADAPTIVE_UPPER_THRESHOLD,
        _ADAPTIVE_LOWER_THRESHOLD
      )
    ) {
      return _normalizeNegativeZeroString(roundedSci.toFixed(clampedFixed));
    }
    return formatScientificUnicode(
      val,
      clampedSci,
      undefined,
      _ADAPTIVE_UPPER_THRESHOLD,
      _ADAPTIVE_LOWER_THRESHOLD
    );
  }

  const fixedStr = val.toFixed(clampedFixed);
  const roundedFixed = Number(fixedStr);
  if (
    shouldUseScientificNotation(
      roundedFixed,
      _ADAPTIVE_UPPER_THRESHOLD,
      _ADAPTIVE_LOWER_THRESHOLD
    )
  ) {
    return formatScientificUnicode(
      roundedFixed,
      clampedSci,
      undefined,
      _ADAPTIVE_UPPER_THRESHOLD,
      _ADAPTIVE_LOWER_THRESHOLD
    );
  }

  return _normalizeNegativeZeroString(fixedStr);
}

/**
 * Extracts a clean measurement unit from an X-axis label string using strict O(n)
 * balanced-group scanning (immune to polynomial ReDoS).
 *
 * Prioritizes the trailing non-qualifier balanced `(...)` or `[...]` group (preserving
 * nested compound units such as `copies/(100 uL)`), and falls back to short non-descriptor
 * unbracketed labels up to 16 characters (e.g., `"mM"`, `"ng/mL"`, `"copies/100uL"`).
 *
 * @param xAxisLabel - Raw X-axis label configured by the user.
 * @returns Extracted unit string, or `""` if no unit is present.
 */
export function extractUnitFromAxisLabel(xAxisLabel: string): string {
  if (!xAxisLabel) {
    return "";
  }

  const hasOpen = xAxisLabel.indexOf("(") !== -1 || xAxisLabel.indexOf("[") !== -1;
  const hasClose = xAxisLabel.indexOf(")") !== -1 || xAxisLabel.indexOf("]") !== -1;

  if (hasOpen !== hasClose) {
    // Contains only opening or only closing brackets: guaranteed unmatched, no valid group possible.
    return "";
  }

  const closeStack: number[] = [];
  const topLevelGroups: Array<{ start: number; end: number; content: string }> = [];
  let outerStart = -1;
  let hasUnmatchedBracket = false;
  let hasEmptyBracket = false;

  if (hasOpen) {
    for (let i = 0; i < xAxisLabel.length; i++) {
      const code = xAxisLabel.charCodeAt(i);
      if (code === 40) {
        // '('
        if (closeStack.length === 0) {
          outerStart = i;
        }
        closeStack.push(41); // ')'
      } else if (code === 91) {
        // '['
        if (closeStack.length === 0) {
          outerStart = i;
        }
        closeStack.push(93); // ']'
      } else if (code === 41 || code === 93) {
        if (closeStack.length > 0 && closeStack[closeStack.length - 1] === code) {
          closeStack.pop();
          if (closeStack.length === 0) {
            const content = xAxisLabel.slice(outerStart + 1, i).trim();
            if (!content || !_NON_BRACKET_CONTENT_REGEX.test(content)) {
              hasEmptyBracket = true;
            }
            topLevelGroups.push({ start: outerStart, end: i, content });
            outerStart = -1;
          }
        } else {
          hasUnmatchedBracket = true;
        }
      }
    }

    if (closeStack.length > 0) {
      hasUnmatchedBracket = true;
    }
  }

  // Pick the LAST (trailing) valid non-qualifier balanced bracketed group.
  for (let i = topLevelGroups.length - 1; i >= 0; i--) {
    const candidate = topLevelGroups[i].content;
    if (!candidate || !_NON_BRACKET_CONTENT_REGEX.test(candidate)) {
      continue;
    }
    if (_AXIS_QUALIFIER_WORDS.has(candidate.toLowerCase())) {
      continue;
    }
    return candidate;
  }

  // Unbracketed fallback: reject labels with unmatched or empty brackets.
  if (hasUnmatchedBracket || hasEmptyBracket) {
    return "";
  }

  // Strip balanced qualifier-only groups (e.g., `"ng/mL (diluted)"` -> `"ng/mL"`).
  let remainder: string;
  if (topLevelGroups.length === 0) {
    remainder = xAxisLabel.trim();
  } else {
    const segments: string[] = [];
    let cursor = 0;
    for (const group of topLevelGroups) {
      if (group.start > cursor) {
        segments.push(xAxisLabel.slice(cursor, group.start));
      }
      cursor = group.end + 1;
    }
    if (cursor < xAxisLabel.length) {
      segments.push(xAxisLabel.slice(cursor));
    }
    remainder = segments.join(" ").trim();
  }

  if (!remainder || remainder.length > _MAX_UNBRACKETED_UNIT_LENGTH) {
    return "";
  }

  const lowerRemainder = remainder.toLowerCase();
  if (_AXIS_DESCRIPTOR_STOP_WORDS.has(lowerRemainder)) {
    return "";
  }

  const words = lowerRemainder.split(/\s+/).filter(Boolean);
  if (words.length > 0 && words.every((word) => _AXIS_DESCRIPTOR_STOP_WORDS.has(word))) {
    return "";
  }

  return remainder;
}

/**
 * Maps an internal regression model identifier to its human-readable display title.
 * Uses `Object.hasOwn` to avoid prototype-chain lookups on keys such as `"constructor"` or `"__proto__"`.
 *
 * @param methodKey - Internal model key (`"linear"`, `"langmuir"`, `"4pl"`, `"5pl"`, etc.).
 * @returns Human-friendly model label.
 */
export function getModelDisplayLabel(methodKey: string): string {
  if (typeof methodKey !== "string") {
    return "";
  }
  const trimmed = methodKey.trim();
  const normalizedKey = trimmed.toLowerCase();
  if (Object.hasOwn(_MODEL_DISPLAY_LABELS, normalizedKey)) {
    return _MODEL_DISPLAY_LABELS[normalizedKey];
  }
  return trimmed.toUpperCase();
}

/**
 * Splits a raw replicate signals input string into an ordered array of tokens using linear
 * whitespace slicing, preserving all original delimiters and whitespace while tagging ONLY
 * valid finite numeric tokens with sequential 0-based `repIndex` and `numericValue`.
 *
 * @param rawSignals - Raw user-entered replicate string (e.g., `"0.08, 0.12, 0.10"`).
 * @returns Array of `ReplicateToken` items whose concatenated `text` equals `rawSignals`.
 */
export function parseReplicateTokens(rawSignals: string): ReplicateToken[] {
  if (!rawSignals) {
    return [];
  }

  const tokens: ReplicateToken[] = [];
  const parts = rawSignals.split(_REPLICATE_DELIMITER_SPLIT_REGEX);
  let repCount = 0;

  for (const part of parts) {
    if (!part) {
      continue;
    }
    if (_REPLICATE_DELIMITER_ONLY_REGEX.test(part)) {
      tokens.push({ text: part, isReplicate: false });
      continue;
    }

    const trimmedStart = part.trimStart();
    if (trimmedStart.length === 0) {
      tokens.push({ text: part, isReplicate: false });
      continue;
    }

    const leadingLength = part.length - trimmedStart.length;
    const core = trimmedStart.trimEnd();
    const trailingLength = trimmedStart.length - core.length;

    if (leadingLength > 0) {
      tokens.push({ text: part.slice(0, leadingLength), isReplicate: false });
    }

    if (core.length > 0) {
      if (_STRICT_FINITE_NUMBER_REGEX.test(core)) {
        const parsed = Number(core);
        if (Number.isFinite(parsed)) {
          const normalizedValue = Object.is(parsed, -0) ? 0 : parsed;
          tokens.push({
            text: core,
            isReplicate: true,
            repIndex: repCount++,
            numericValue: normalizedValue,
          });
        } else {
          tokens.push({ text: core, isReplicate: false });
        }
      } else {
        tokens.push({ text: core, isReplicate: false });
      }
    }

    if (trailingLength > 0) {
      tokens.push({ text: part.slice(part.length - trailingLength), isReplicate: false });
    }
  }

  return tokens;
}
