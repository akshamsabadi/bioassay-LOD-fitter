import React from "react";
import { getScientificParts } from "../utils/formatters";

/**
 * Props for the `ScientificDisplay` typography component.
 */
export interface ScientificDisplayProps {
  /** Numeric value to format and render. */
  value: number;
  /** Number of decimal places for the mantissa or decimal output (default `3`). */
  precision?: number;
  /** Optional concentration or signal unit suffix to render alongside the value. */
  unit?: string;
  /** Optional CSS class name appended to the root container span. */
  className?: string;
  /** Whether to display a parenthetical decimal equivalent for moderate negative exponents. */
  showSubDecimal?: boolean;
  /** Optional upper absolute threshold at or above which scientific notation is used. */
  upperThreshold?: number;
  /** Optional lower positive threshold below which scientific notation is used. */
  lowerThreshold?: number;
}

const _DEFAULT_DISPLAY_PRECISION = 3;
const _NON_FINITE_MANTISSAS: ReadonlySet<string> = new Set(["N/A", "+∞", "-∞"]);

/**
 * Checks whether a formatted mantissa represents a non-finite symbol
 * (`"N/A"`, `"+∞"`, or `"-∞"`) that must render without exponent layout or unit suffix.
 *
 * @param mantissa - Mantissa string returned by `getScientificParts`.
 * @returns True if `mantissa` is a non-finite display symbol.
 */
function _isNonFiniteMantissa(mantissa: string): boolean {
  return _NON_FINITE_MANTISSAS.has(mantissa);
}

/**
 * Modern Typography Scientific Number Display Component.
 * Renders scientific notation with typographical superscripts and multiplication glyphs
 * (e.g., `4.611 × 10⁻²`) instead of exponential E-notation strings (`"4.611e-2"`).
 *
 * @param props - Component configuration properties.
 * @returns React element displaying the formatted scientific number.
 */
export const ScientificDisplay: React.FC<ScientificDisplayProps> = ({
  value,
  precision = _DEFAULT_DISPLAY_PRECISION,
  unit,
  className = "",
  showSubDecimal = false,
  upperThreshold,
  lowerThreshold,
}: ScientificDisplayProps): React.ReactElement => {
  const parts = getScientificParts(value, precision, upperThreshold, lowerThreshold);
  const rootClassName = className ? `scientific-num ${className}` : "scientific-num";

  if (_isNonFiniteMantissa(parts.mantissa)) {
    return (
      <span
        className={rootClassName}
        style={{ display: "inline-flex", alignItems: "baseline" }}
      >
        <span className="num-mantissa">{parts.mantissa}</span>
      </span>
    );
  }

  const cleanUnit = unit?.trim() ?? "";

  return (
    <span
      className={rootClassName}
      style={{ display: "inline-flex", alignItems: "baseline" }}
    >
      <span className="num-mantissa">{parts.mantissa}</span>
      {parts.exponent !== undefined && (
        <span
          className="num-exp"
          style={{ display: "inline-flex", alignItems: "baseline", opacity: 0.9 }}
        >
          <span className="num-times" style={{ margin: "0 2.5px", fontWeight: 400 }}>
            ×
          </span>
          <span className="num-base" style={{ fontWeight: 600 }}>
            10
          </span>
          <sup
            className="num-sup"
            style={{
              fontSize: "0.7em",
              lineHeight: 0,
              position: "relative",
              top: "-0.5em",
              marginLeft: "1px",
              fontWeight: 700,
            }}
          >
            {parts.exponent}
          </sup>
        </span>
      )}
      {cleanUnit && (
        <span
          className="num-unit"
          style={{
            marginLeft: "6px",
            fontSize: "0.85em",
            fontWeight: 500,
            color: "var(--subtext0)",
          }}
        >
          {cleanUnit}
        </span>
      )}
      {showSubDecimal && parts.decimalEquivalent && parts.exponent !== undefined && (
        <span
          className="num-sub-decimal"
          style={{
            marginLeft: "6px",
            fontSize: "0.72em",
            fontWeight: 500,
            color: "var(--subtext0)",
            opacity: 0.8,
          }}
        >
          {cleanUnit ? `(${parts.decimalEquivalent} ${cleanUnit})` : `(${parts.decimalEquivalent})`}
        </span>
      )}
    </span>
  );
};
