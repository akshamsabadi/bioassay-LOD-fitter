import React, {
  useState,
  useMemo,
  useRef,
  useEffect,
  useCallback,
} from "react";
import { createPortal } from "react-dom";
import {
  computeReplicateStats,
  generateSerialDilutionRows,
  hasHighReplicateCV,
  type AdvancedLoDResult,
  type ReplicateStats,
} from "../utils/calculations";
import { parseCSVData, type ParsedCSVResult } from "../utils/csvParser";
import {
  formatAdaptiveNumber,
  parseReplicateTokens,
  type ReplicateToken,
} from "../utils/formatters";
import {
  BLANK_CV_WARNING_THRESHOLD,
  STANDARD_CV_WARNING_THRESHOLD,
  type AssaySeries,
  type StandardRow,
  type WeightingMode,
} from "../constants";
import { type HoveredPointData } from "./ChartCard";

/** Default starting concentration in the serial dilution generator modal. */
const _DEFAULT_DILUTION_START = "10";

/** Default geometric dilution factor in the serial dilution generator modal. */
const _DEFAULT_DILUTION_FACTOR = "3";

/** Default number of concentration steps in the serial dilution generator modal. */
const _DEFAULT_DILUTION_STEPS = 8;

/** Minimum allowed number of steps in the serial dilution generator modal. */
const _MIN_DILUTION_STEPS = 3;

/** Maximum allowed number of steps in the serial dilution generator modal. */
const _MAX_DILUTION_STEPS = 24;

/** Keyboard key name for closing modal dialogs. */
const _ESCAPE_KEY = "Escape";

/** Strict European comma-decimal token pattern (e.g. `0,08`, `-1,5e-3`). */
const _EUROPEAN_COMMA_DECIMAL_REGEX = /^[+-]?\d+,\d+(?:[eE][+-]?\d+)?$/;

/** Strict full-token finite decimal/scientific number pattern. */
const _STRICT_FINITE_NUMBER_REGEX =
  /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/** Strict integer pattern for serial dilution step validation. */
const _STRICT_INTEGER_REGEX = /^-?\d+$/;

/**
 * Strictly parses a trimmed finite numeric string, rejecting partial strings and non-finite tokens.
 */
function _parseStrictFiniteNumber(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed || !_STRICT_FINITE_NUMBER_REGEX.test(trimmed)) {
    return NaN;
  }
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : NaN;
}

/**
 * Extracts strictly valid finite replicate numeric strings from pasted spreadsheet/semicolon text.
 * Splits on tabs, line breaks (`\r\n`, `\r`, `\n`), and semicolons first so European comma-decimals
 * (e.g. `"0,08;0,12;0,10"`) are preserved and converted to `.`, rejecting `"Infinity"` and `"12abc"`.
 */
function _extractStrictReplicateNumbers(text: string): string[] {
  const primaryTokens = text.split(/[\t\r\n;]+/);
  const result: string[] = [];

  for (let i = 0; i < primaryTokens.length; i++) {
    const trimmed = primaryTokens[i].trim();
    if (!trimmed) continue;

    if (_EUROPEAN_COMMA_DECIMAL_REGEX.test(trimmed)) {
      const normalized = trimmed.replace(",", ".");
      if (
        _STRICT_FINITE_NUMBER_REGEX.test(normalized) &&
        Number.isFinite(Number(normalized))
      ) {
        result.push(normalized);
      }
      continue;
    }

    if (trimmed.includes(",")) {
      const subTokens = trimmed.split(",");
      for (let j = 0; j < subTokens.length; j++) {
        const sub = subTokens[j].trim();
        if (
          sub &&
          _STRICT_FINITE_NUMBER_REGEX.test(sub) &&
          Number.isFinite(Number(sub))
        ) {
          result.push(sub);
        }
      }
      continue;
    }

    if (
      _STRICT_FINITE_NUMBER_REGEX.test(trimmed) &&
      Number.isFinite(Number(trimmed))
    ) {
      result.push(trimmed);
    }
  }

  return result;
}

/**
 * Determines whether pasted clipboard text represents a full calibration table (headered,
 * `# Series:` block, or multi-row multi-column tabular data) rather than a single replicate cell paste.
 */
function _isFullTablePaste(text: string): boolean {
  if (!/[\t\r\n]/.test(text)) {
    return false;
  }
  const lowerText = text.toLowerCase();
  if (
    lowerText.includes("# series") ||
    lowerText.includes("#series") ||
    /\b(?:conc(?:entration)?|dose|dilution|series|blank)\b/i.test(text)
  ) {
    return true;
  }
  const nonEmptyLines = text
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (nonEmptyLines.length >= 2) {
    let multiColumnLines = 0;
    for (let i = 0; i < nonEmptyLines.length; i++) {
      const line = nonEmptyLines[i];
      if (line.includes("\t") || line.includes(";")) {
        multiColumnLines += 1;
      } else if (
        line.includes(",") &&
        !_EUROPEAN_COMMA_DECIMAL_REGEX.test(line)
      ) {
        multiColumnLines += 1;
      }
    }
    if (multiColumnLines >= 2) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true if a `ParsedCSVResult` contains at least one usable calibration series, standard, or blank.
 */
function _hasParsedCSVData(parsed: ParsedCSVResult): boolean {
  return (
    Boolean(parsed.multiSeries && parsed.multiSeries.length > 1) ||
    parsed.standards.length > 0 ||
    Boolean(parsed.blankSignals)
  );
}

/** Props for the internal `_HighlightedSignalsInput` replicate input sub-component. */
interface _HighlightedSignalsInputProps {
  id?: string;
  className?: string;
  placeholder?: string;
  value: string;
  onChange: (event: React.ChangeEvent<HTMLInputElement>) => void;
  onPaste?: (event: React.ClipboardEvent<HTMLInputElement>) => void;
  onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  title?: string;
  ariaLabel?: string;
  highlightRepIndex?: number;
}

/**
 * Renders a replicate signals text input that overlays a visual highlight pill
 * on the specific replicate token currently hovered on the scatter chart.
 */
const HighlightedSignalsInput: React.FC<_HighlightedSignalsInputProps> = ({
  id,
  className = "signals-input",
  placeholder,
  value,
  onChange,
  onPaste,
  onKeyDown,
  title,
  ariaLabel,
  highlightRepIndex,
}: _HighlightedSignalsInputProps): React.ReactElement => {
  const [isFocused, setIsFocused] = useState<boolean>(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const shouldShowHighlight =
    !isFocused && highlightRepIndex !== undefined && highlightRepIndex >= 0;

  const tokens = useMemo((): ReplicateToken[] => {
    if (!shouldShowHighlight) return [];
    return parseReplicateTokens(value);
  }, [shouldShowHighlight, value]);

  const syncOverlayScroll = (): void => {
    if (inputRef.current && overlayRef.current) {
      overlayRef.current.scrollLeft = inputRef.current.scrollLeft;
    }
  };

  useEffect((): void => {
    if (shouldShowHighlight && inputRef.current && overlayRef.current) {
      overlayRef.current.scrollLeft = inputRef.current.scrollLeft;
    }
  }, [value, shouldShowHighlight]);

  return (
    <div className="signals-input-container">
      <input
        ref={inputRef}
        id={id}
        type="text"
        className={className}
        placeholder={placeholder}
        value={value}
        onChange={onChange}
        onInput={syncOverlayScroll}
        onScroll={syncOverlayScroll}
        onPaste={onPaste}
        onKeyDown={onKeyDown}
        onFocus={(): void => setIsFocused(true)}
        onBlur={(): void => {
          setIsFocused(false);
          syncOverlayScroll();
        }}
        title={title}
        aria-label={ariaLabel}
        style={{
          color: shouldShowHighlight ? "transparent" : undefined,
          caretColor: "var(--text)",
          transition:
            "background-color 0.18s ease, border-color 0.18s ease, box-shadow 0.18s ease",
        }}
      />
      {shouldShowHighlight && (
        <div
          ref={overlayRef}
          className="signals-input-overlay"
          aria-hidden="true"
        >
          {tokens.map(
            (token: ReplicateToken, tokenIndex: number): React.ReactElement => {
              if (token.isReplicate && token.repIndex === highlightRepIndex) {
                return (
                  <span
                    key={tokenIndex}
                    className="replicate-highlight-value"
                    style={{ flexShrink: 0 }}
                  >
                    {token.text}
                  </span>
                );
              }
              return (
                <span
                  key={tokenIndex}
                  style={{ color: "var(--text)", flexShrink: 0 }}
                >
                  {token.text}
                </span>
              );
            }
          )}
        </div>
      )}
    </div>
  );
};

/** Props for the internal `_BlankSignalRow` zero-concentration row sub-component. */
interface _BlankSignalRowProps {
  activeSeriesId: string;
  blankSignals: string;
  blankStats: ReplicateStats | null;
  hoveredPoint: HoveredPointData | null;
  setBlankSignals: (val: string) => void;
  onPaste: (event: React.ClipboardEvent<HTMLInputElement>) => void;
  onBlankEnter: () => void;
  setTableHoveredRowId: (id: string | null) => void;
}

/**
 * Renders the pinned zero-concentration Blank row at the top of the calibration data table.
 */
const _BlankSignalRow: React.FC<_BlankSignalRowProps> = ({
  activeSeriesId,
  blankSignals,
  blankStats,
  hoveredPoint,
  setBlankSignals,
  onPaste,
  onBlankEnter,
  setTableHoveredRowId,
}: _BlankSignalRowProps): React.ReactElement => {
  const isBlankHovered =
    (hoveredPoint?.seriesId ? hoveredPoint.seriesId === activeSeriesId : true) &&
    (hoveredPoint?.rowId === "blank" ||
      hoveredPoint?.id === "blank" ||
      Boolean(hoveredPoint?.id?.endsWith("-blank")) ||
      hoveredPoint?.conc === 0);
  const hasBlankWarning = hasHighReplicateCV(
    blankSignals,
    BLANK_CV_WARNING_THRESHOLD
  );
  const blankHighlightRepIndex = isBlankHovered
    ? hoveredPoint?.repIndex
    : undefined;

  const formattedMean = blankStats
    ? formatAdaptiveNumber(blankStats.mean, 4)
    : "";
  const formattedSd = blankStats ? formatAdaptiveNumber(blankStats.sd, 4) : "";

  return (
    <div
      className={`data-row ${isBlankHovered ? "row-hovered" : ""} ${hasBlankWarning ? "has-warning" : ""}`}
      onMouseEnter={(): void => setTableHoveredRowId("blank")}
      onMouseLeave={(): void => setTableHoveredRowId(null)}
      title={
        blankStats
          ? `Blank (0 conc): n=${blankStats.n}, Mean=${formattedMean}, SD=${formattedSd}, CV=${blankStats.cv.toFixed(1)}%${hasBlankWarning ? " (⚠️ High Variance)" : ""}`
          : "Assay Blank (Conc = 0)"
      }
    >
      <div
        className="conc-input disabled"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          cursor: "default",
        }}
        title="Blank (0 Conc)"
      >
        0
      </div>
      <HighlightedSignalsInput
        placeholder="Blank signals (e.g. 0.08, 0.12)"
        value={blankSignals}
        onChange={(event: React.ChangeEvent<HTMLInputElement>): void =>
          setBlankSignals(event.target.value)
        }
        onPaste={onPaste}
        onKeyDown={(event: React.KeyboardEvent<HTMLInputElement>): void => {
          if (event.key === "Enter") {
            event.preventDefault();
            onBlankEnter();
          }
        }}
        highlightRepIndex={blankHighlightRepIndex}
        ariaLabel="Blank replicate signals (concentration 0)"
        title={
          blankStats
            ? `Blanks: n=${blankStats.n} · Mean=${formattedMean} · CV=${blankStats.cv.toFixed(1)}%${hasBlankWarning ? " (⚠️ High Variance)" : ""}`
            : "Enter blank replicates separated by commas"
        }
      />
      <div
        style={{
          width: "38px",
          minWidth: "38px",
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "flex-end",
        }}
      >
        {hasBlankWarning && blankStats && (
          <span
            title={`High Variance: Blank CV is ${blankStats.cv.toFixed(1)}% (>${BLANK_CV_WARNING_THRESHOLD}%)`}
            style={{ fontSize: "0.8rem", cursor: "help", lineHeight: 1 }}
          >
            ⚠️
          </span>
        )}
      </div>
    </div>
  );
};

/** Props for the internal `_SerialDilutionModal` dialog sub-component. */
interface _SerialDilutionModalProps {
  dilutionStartConc: string;
  setDilutionStartConc: (val: string) => void;
  dilutionFactor: string;
  setDilutionFactor: (val: string) => void;
  dilutionSteps: number | string;
  setDilutionSteps: (val: number | string) => void;
  dilutionDirection: "dilution" | "serial";
  setDilutionDirection: (direction: "dilution" | "serial") => void;
  error: string | null;
  onClose: () => void;
  onGenerate: () => void;
}

/**
 * Modal dialog allowing users to auto-generate a geometric serial dilution or multiplication series.
 */
const _SerialDilutionModal: React.FC<_SerialDilutionModalProps> = ({
  dilutionStartConc,
  setDilutionStartConc,
  dilutionFactor,
  setDilutionFactor,
  dilutionSteps,
  setDilutionSteps,
  dilutionDirection,
  setDilutionDirection,
  error,
  onClose,
  onGenerate,
}: _SerialDilutionModalProps): React.ReactElement => {
  const startInputRef = useRef<HTMLInputElement>(null);

  useEffect((): void => {
    startInputRef.current?.focus();
  }, []);

  useEffect((): (() => void) => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === _ESCAPE_KEY) {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return (): void => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="serial-dilution-modal-title"
        onClick={(event: React.MouseEvent<HTMLDivElement>): void =>
          event.stopPropagation()
        }
      >
        <div className="modal-header">
          <h3
            id="serial-dilution-modal-title"
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              color: "var(--yellow)",
            }}
          >
            <span aria-hidden="true">⚡</span> Serial Dilution Generator
          </h3>
          <button
            type="button"
            className="modal-close-btn"
            onClick={onClose}
            aria-label="Close serial dilution generator"
          >
            ×
          </button>
        </div>
        <form
          noValidate
          onSubmit={(event: React.FormEvent<HTMLFormElement>): void => {
            event.preventDefault();
            onGenerate();
          }}
        >
          <div className="modal-body">
            {error && (
              <div
                role="alert"
                style={{
                  fontSize: "0.76rem",
                  color: "var(--red)",
                  backgroundColor:
                    "color-mix(in srgb, var(--red) 10%, var(--surface0))",
                  border:
                    "1px solid color-mix(in srgb, var(--red) 30%, transparent)",
                  borderRadius: "var(--radius-sm)",
                  padding: "8px 12px",
                  lineHeight: 1.4,
                }}
              >
                {error}
              </div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <label
                htmlFor="serial-dilution-start"
                style={{
                  fontSize: "0.78rem",
                  fontWeight: 600,
                  color: "var(--subtext0)",
                }}
              >
                Starting Concentration:
              </label>
              <input
                ref={startInputRef}
                id="serial-dilution-start"
                type="number"
                className="text-input"
                value={dilutionStartConc}
                onChange={(event: React.ChangeEvent<HTMLInputElement>): void =>
                  setDilutionStartConc(event.target.value)
                }
                placeholder="e.g. 10"
                step="any"
              />
            </div>

            <div style={{ display: "flex", gap: "12px" }}>
              <div
                style={{
                  flex: 1,
                  display: "flex",
                  flexDirection: "column",
                  gap: "6px",
                }}
              >
                <label
                  htmlFor="serial-dilution-factor"
                  style={{
                    fontSize: "0.78rem",
                    fontWeight: 600,
                    color: "var(--subtext0)",
                  }}
                >
                  Dilution Factor:
                </label>
                <input
                  id="serial-dilution-factor"
                  type="number"
                  className="text-input"
                  value={dilutionFactor}
                  onChange={(event: React.ChangeEvent<HTMLInputElement>): void =>
                    setDilutionFactor(event.target.value)
                  }
                  placeholder="e.g. 3 for 1:3"
                  step="any"
                  min="1.0001"
                />
              </div>
              <div
                style={{
                  flex: 1,
                  display: "flex",
                  flexDirection: "column",
                  gap: "6px",
                }}
              >
                <label
                  htmlFor="serial-dilution-steps"
                  style={{
                    fontSize: "0.78rem",
                    fontWeight: 600,
                    color: "var(--subtext0)",
                  }}
                >
                  Number of Steps:
                </label>
                <input
                  id="serial-dilution-steps"
                  type="number"
                  className="text-input"
                  value={dilutionSteps}
                  onChange={(event: React.ChangeEvent<HTMLInputElement>): void =>
                    setDilutionSteps(event.target.value)
                  }
                  min={_MIN_DILUTION_STEPS}
                  max={_MAX_DILUTION_STEPS}
                  step="1"
                />
              </div>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              <span
                id="serial-dilution-mode-label"
                style={{
                  fontSize: "0.78rem",
                  fontWeight: 600,
                  color: "var(--subtext0)",
                }}
              >
                Dilution Mode:
              </span>
              <div
                role="group"
                aria-labelledby="serial-dilution-mode-label"
                style={{
                  display: "flex",
                  gap: "8px",
                  backgroundColor: "var(--surface0)",
                  padding: "4px",
                  borderRadius: "var(--radius-pill)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <button
                  type="button"
                  aria-pressed={dilutionDirection === "dilution"}
                  onClick={(): void => setDilutionDirection("dilution")}
                  style={{
                    flex: 1,
                    padding: "6px 12px",
                    borderRadius: "var(--radius-pill)",
                    fontSize: "0.76rem",
                    cursor: "pointer",
                    border: "none",
                    backgroundColor:
                      dilutionDirection === "dilution"
                        ? "var(--surface2)"
                        : "transparent",
                    color:
                      dilutionDirection === "dilution"
                        ? "var(--text)"
                        : "var(--subtext0)",
                    fontWeight: dilutionDirection === "dilution" ? 700 : 500,
                    transition: "all 0.18s ease",
                  }}
                >
                  Serial Dilution (÷ factor)
                </button>
                <button
                  type="button"
                  aria-pressed={dilutionDirection === "serial"}
                  onClick={(): void => setDilutionDirection("serial")}
                  style={{
                    flex: 1,
                    padding: "6px 12px",
                    borderRadius: "var(--radius-pill)",
                    fontSize: "0.76rem",
                    cursor: "pointer",
                    border: "none",
                    backgroundColor:
                      dilutionDirection === "serial"
                        ? "var(--surface2)"
                        : "transparent",
                    color:
                      dilutionDirection === "serial"
                        ? "var(--text)"
                        : "var(--subtext0)",
                    fontWeight: dilutionDirection === "serial" ? 700 : 500,
                    transition: "all 0.18s ease",
                  }}
                >
                  Multiplication (× factor)
                </button>
              </div>
            </div>
          </div>
          <div className="modal-footer">
            <button
              type="button"
              className="action-btn-pill"
              onClick={onClose}
              style={{ padding: "8px 16px", borderRadius: "var(--radius-pill)" }}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="action-btn-pill"
              style={{
                backgroundColor: "var(--indigo)",
                color: "#ffffff",
                borderColor: "transparent",
                padding: "8px 18px",
                borderRadius: "var(--radius-pill)",
                fontWeight: 700,
                boxShadow: "0 2px 10px rgba(99, 102, 241, 0.35)",
              }}
            >
              Generate Series
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

/**
 * Props for the `Sidebar` component managing plot axes, multi-curve series selection,
 * replicate calibration data entry, and automated quality diagnostics.
 */
export interface SidebarProps {
  seriesList: AssaySeries[];
  activeSeriesId: string;
  setActiveSeriesId: (id: string) => void;
  onAddSeries: () => void;
  onRemoveSeries: (id: string) => void;
  onToggleSeriesVisibility: (id: string) => void;
  onUpdateSeriesName: (id: string, name: string) => void;

  plotTitle: string;
  setPlotTitle: (val: string) => void;
  xAxisLabel: string;
  setXAxisLabel: (val: string) => void;
  yAxisLabel: string;
  setYAxisLabel: (val: string) => void;

  blankSignals: string;
  setBlankSignals: (val: string) => void;
  standardRows: StandardRow[];
  setStandardRows: React.Dispatch<React.SetStateAction<StandardRow[]>>;
  updateRow: (id: string, field: "conc" | "signals", value: string) => void;
  onAddRow: () => void;
  onRemoveRow: (id: string) => void;

  hoveredPoint: HoveredPointData | null;
  setTableHoveredRowId: (id: string | null) => void;
  results: AdvancedLoDResult | null;
  qualityChecks: string[] | null;
  isCollapsed?: boolean;

  onPasteParsedData?: (parsed: ParsedCSVResult) => void;
  weightingMode?: WeightingMode;
  setWeightingMode?: (mode: WeightingMode) => void;
  fitError?: string | null;
}

/**
 * Collapsible left sidebar providing plot axis customization, curve series management,
 * tabular concentration/replicate input with spreadsheet paste support, serial dilution
 * generation, and assay quality diagnostics.
 */
export const Sidebar: React.FC<SidebarProps> = ({
  seriesList,
  activeSeriesId,
  setActiveSeriesId,
  onAddSeries,
  onRemoveSeries,
  onToggleSeriesVisibility,
  onUpdateSeriesName,

  plotTitle,
  setPlotTitle,
  xAxisLabel,
  setXAxisLabel,
  yAxisLabel,
  setYAxisLabel,

  blankSignals,
  setBlankSignals,
  standardRows,
  setStandardRows,
  updateRow,
  onAddRow,
  onRemoveRow,

  hoveredPoint,
  setTableHoveredRowId,
  results,
  qualityChecks,
  isCollapsed = false,

  onPasteParsedData,
  weightingMode = "unweighted",
  setWeightingMode,
  fitError = null,
}: SidebarProps): React.ReactElement => {
  const activeSeries =
    seriesList.find((series) => series.id === activeSeriesId) || seriesList[0];
  const activeSeriesDisplayName =
    activeSeries?.name.trim() || "Untitled Curve";

  const asideRef = useRef<HTMLElement>(null);
  const autoDiluteBtnRef = useRef<HTMLButtonElement>(null);
  const pendingFocusRowIndexRef = useRef<number | null>(null);

  // Serial Dilution Generator State
  const [isDilutionModalOpen, setIsDilutionModalOpen] =
    useState<boolean>(false);
  const [dilutionStartConc, setDilutionStartConc] = useState<string>(
    _DEFAULT_DILUTION_START
  );
  const [dilutionFactor, setDilutionFactor] = useState<string>(
    _DEFAULT_DILUTION_FACTOR
  );
  const [dilutionSteps, setDilutionSteps] = useState<number | string>(
    _DEFAULT_DILUTION_STEPS
  );
  const [dilutionDirection, setDilutionDirection] = useState<
    "dilution" | "serial"
  >("dilution");
  const [dilutionError, setDilutionError] = useState<string | null>(null);

  useEffect((): void => {
    if (asideRef.current) {
      asideRef.current.inert = isCollapsed;
    }
  }, [isCollapsed]);

  useEffect((): void => {
    pendingFocusRowIndexRef.current = null;
  }, [activeSeriesId]);

  useEffect((): void => {
    const targetIndex = pendingFocusRowIndexRef.current;
    if (
      targetIndex !== null &&
      targetIndex >= 0 &&
      targetIndex < standardRows.length
    ) {
      pendingFocusRowIndexRef.current = null;
      document.getElementById(`conc-input-${targetIndex}`)?.focus();
    }
  }, [standardRows]);

  const handleCloseDilutionModal = useCallback((): void => {
    setIsDilutionModalOpen(false);
    setDilutionError(null);
    requestAnimationFrame((): void => {
      autoDiluteBtnRef.current?.focus();
    });
  }, []);

  const handleGenerateDilution = (): void => {
    const startTrimmed = dilutionStartConc.trim();
    const factorTrimmed = dilutionFactor.trim();
    const stepsTrimmed = String(dilutionSteps).trim();

    const startConcentration = _parseStrictFiniteNumber(startTrimmed);
    const factor = _parseStrictFiniteNumber(factorTrimmed);
    const steps = _STRICT_INTEGER_REGEX.test(stepsTrimmed)
      ? Number(stepsTrimmed)
      : NaN;

    if (!Number.isFinite(startConcentration) || startConcentration <= 0) {
      setDilutionError(
        "Starting concentration must be a finite number greater than 0."
      );
      return;
    }

    if (!Number.isFinite(factor) || factor <= 1) {
      setDilutionError(
        "Dilution factor must be a finite number strictly greater than 1."
      );
      return;
    }

    if (
      !Number.isInteger(steps) ||
      steps < _MIN_DILUTION_STEPS ||
      steps > _MAX_DILUTION_STEPS
    ) {
      setDilutionError(
        `Number of steps must be an integer between ${_MIN_DILUTION_STEPS} and ${_MAX_DILUTION_STEPS}.`
      );
      return;
    }

    try {
      const newRows = generateSerialDilutionRows({
        startConcentration,
        dilutionFactor: factor,
        steps,
        direction: dilutionDirection,
      });
      setStandardRows(newRows);
      handleCloseDilutionModal();
    } catch (err: unknown) {
      setDilutionError(
        err instanceof Error
          ? err.message
          : "Unable to generate serial dilution with these parameters."
      );
    }
  };

  const handleConcKeyDown = (
    rowIndex: number,
    event: React.KeyboardEvent<HTMLInputElement>
  ): void => {
    if (event.key === "Enter") {
      event.preventDefault();
      document.getElementById(`signals-input-${rowIndex}`)?.focus();
    }
  };

  const handleSignalKeyDown = (
    rowIndex: number,
    event: React.KeyboardEvent<HTMLInputElement>
  ): void => {
    if (event.key === "Enter") {
      event.preventDefault();
      if (rowIndex >= standardRows.length - 1) {
        pendingFocusRowIndexRef.current = standardRows.length;
        onAddRow();
      } else {
        document.getElementById(`conc-input-${rowIndex + 1}`)?.focus();
      }
    }
  };

  const handleBlankEnter = (): void => {
    if (standardRows.length === 0) {
      pendingFocusRowIndexRef.current = 0;
      onAddRow();
    } else {
      document.getElementById("conc-input-0")?.focus();
    }
  };

  const _applyParsedTableData = (parsed: ParsedCSVResult): void => {
    if (onPasteParsedData) {
      onPasteParsedData(parsed);
      return;
    }
    // Safe atomic fallback when onPasteParsedData is not provided (never retain stale blanks)
    if (parsed.standards.length > 0) {
      setBlankSignals(parsed.blankSignals);
      setStandardRows(parsed.standards);
    } else if (parsed.blankSignals) {
      setBlankSignals(parsed.blankSignals);
    }
  };

  const handleTablePaste = (
    event: React.ClipboardEvent<HTMLDivElement>
  ): void => {
    if (event.defaultPrevented) return;
    const text = event.clipboardData.getData("text");
    if (!text) return;

    if (/[\t\r\n]/.test(text)) {
      const parsed = parseCSVData(text);
      if (_hasParsedCSVData(parsed)) {
        event.preventDefault();
        _applyParsedTableData(parsed);
      }
    }
  };

  const _handleReplicateCellPaste = (
    event: React.ClipboardEvent<HTMLInputElement>,
    onUpdateSignals: (formattedSignals: string) => void
  ): void => {
    const text = event.clipboardData.getData("text");
    if (!text) return;

    if (_isFullTablePaste(text)) {
      const parsed = parseCSVData(text);
      if (_hasParsedCSVData(parsed)) {
        event.preventDefault();
        event.stopPropagation();
        _applyParsedTableData(parsed);
        return;
      }
    }

    if (/[\t\r\n;]/.test(text)) {
      const numbers = _extractStrictReplicateNumbers(text);
      if (numbers.length > 0) {
        event.preventDefault();
        event.stopPropagation();
        onUpdateSignals(numbers.join(", "));
      }
    }
  };

  const blankStats = computeReplicateStats(blankSignals);

  const validStandardPointCount = useMemo((): number => {
    return standardRows.reduce((count, row) => {
      const conc = _parseStrictFiniteNumber(row.conc);
      if (!Number.isFinite(conc) || conc <= 0) return count;
      const stats = computeReplicateStats(row.signals);
      return stats && stats.n > 0 ? count + 1 : count;
    }, 0);
  }, [standardRows]);

  return (
    <>
      <aside
        ref={asideRef}
        className={`sidebar ${isCollapsed ? "collapsed" : ""}`}
        aria-hidden={isCollapsed || undefined}
      >
        {/* SECTION: PLOT AXES & TITLE */}
        <section
          className="sidebar-section"
          style={{
            margin: 0,
            paddingBottom: "12px",
            borderBottom: "1px solid var(--border-subtle)",
          }}
        >
          <details style={{ margin: 0, fontSize: "0.8rem" }}>
            <summary
              style={{
                cursor: "pointer",
                fontWeight: 600,
                color: "var(--subtext0)",
                userSelect: "none",
                display: "flex",
                alignItems: "center",
                gap: "6px",
                padding: "4px 0",
              }}
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
              <span>Plot Axes & Title</span>
            </summary>
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "8px",
                marginTop: "10px",
              }}
            >
              <input
                type="text"
                className="text-input"
                aria-label="Chart title"
                placeholder="Chart Title"
                value={plotTitle}
                onChange={(event: React.ChangeEvent<HTMLInputElement>): void =>
                  setPlotTitle(event.target.value)
                }
              />
              <div style={{ display: "flex", gap: "8px" }}>
                <input
                  type="text"
                  className="text-input"
                  aria-label="X axis label"
                  placeholder="X Axis (Conc)"
                  value={xAxisLabel}
                  onChange={(
                    event: React.ChangeEvent<HTMLInputElement>
                  ): void => setXAxisLabel(event.target.value)}
                  style={{ flex: 1, minWidth: 0 }}
                />
                <input
                  type="text"
                  className="text-input"
                  aria-label="Y axis label"
                  placeholder="Y Axis (Signal)"
                  value={yAxisLabel}
                  onChange={(
                    event: React.ChangeEvent<HTMLInputElement>
                  ): void => setYAxisLabel(event.target.value)}
                  style={{ flex: 1, minWidth: 0 }}
                />
              </div>
            </div>
          </details>
        </section>

        {/* SECTION: CURVES & CONDITIONS */}
        <section
          className="sidebar-section"
          style={{
            margin: 0,
            paddingBottom: "12px",
            borderBottom: "1px solid var(--border-subtle)",
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: "4px",
            }}
          >
            <span className="section-title">Curves & Conditions</span>
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              flexWrap: "wrap",
              paddingBottom: "4px",
            }}
          >
            {seriesList.map((series): React.ReactElement => {
              const isActive = series.id === activeSeriesId;
              const seriesDisplayName =
                series.name.trim() || "Untitled Curve";
              return (
                <div
                  key={series.id}
                  className={`curve-pill series-pill ${isActive ? "active" : ""}`}
                  style={{
                    boxShadow: isActive ? `0 0 0 1.5px ${series.color}` : "none",
                    borderColor: isActive ? "transparent" : undefined,
                  }}
                >
                  <button
                    type="button"
                    onClick={(): void => setActiveSeriesId(series.id)}
                    aria-pressed={isActive}
                    title={`Select ${seriesDisplayName} to edit`}
                    style={{
                      background: "none",
                      border: "none",
                      padding: 0,
                      margin: 0,
                      color: "inherit",
                      font: "inherit",
                      cursor: "pointer",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "6px",
                      minWidth: 0,
                    }}
                  >
                    <span
                      aria-hidden="true"
                      style={{
                        width: "8px",
                        height: "8px",
                        borderRadius: "50%",
                        backgroundColor: series.color,
                        display: "inline-block",
                        flexShrink: 0,
                      }}
                    />
                    <span
                      style={{
                        maxWidth: "105px",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {seriesDisplayName}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={(): void => onToggleSeriesVisibility(series.id)}
                    aria-label={
                      series.visible
                        ? `Hide ${seriesDisplayName} on plot`
                        : `Show ${seriesDisplayName} on plot`
                    }
                    aria-pressed={series.visible}
                    style={{
                      background: "none",
                      border: "none",
                      padding: 0,
                      cursor: "pointer",
                      opacity: series.visible ? 1 : 0.35,
                      color: "inherit",
                      display: "flex",
                      alignItems: "center",
                    }}
                    title={
                      series.visible
                        ? "Hide curve on plot"
                        : "Show curve on plot"
                    }
                  >
                    {series.visible ? (
                      <svg
                        width="12"
                        height="12"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                        <circle cx="12" cy="12" r="3" />
                      </svg>
                    ) : (
                      <svg
                        width="12"
                        height="12"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
                        <line x1="1" y1="1" x2="23" y2="23" />
                      </svg>
                    )}
                  </button>
                  {seriesList.length > 1 && (
                    <button
                      type="button"
                      onClick={(): void => onRemoveSeries(series.id)}
                      aria-label={`Delete ${seriesDisplayName}`}
                      style={{
                        background: "none",
                        border: "none",
                        padding: 0,
                        cursor: "pointer",
                        color: "var(--subtext0)",
                        fontSize: "0.85rem",
                        lineHeight: 1,
                      }}
                      title="Delete this curve"
                    >
                      ×
                    </button>
                  )}
                </div>
              );
            })}

            <button
              type="button"
              onClick={onAddSeries}
              className="curve-pill"
              style={{
                backgroundColor: "transparent",
                borderStyle: "dashed",
                borderColor: "var(--border-hover)",
                color: "var(--indigo)",
                fontWeight: 600,
              }}
              title="Overlay a new curve series onto the plot"
            >
              <span style={{ fontSize: "0.85rem" }} aria-hidden="true">+</span> Add Curve
            </button>
          </div>

          {/* Active Curve Rename Input */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              marginTop: "4px",
            }}
          >
            <label
              htmlFor="curve-label-input"
              style={{
                fontSize: "0.72rem",
                color: "var(--subtext0)",
                whiteSpace: "nowrap",
              }}
            >
              Curve Label:
            </label>
            <input
              id="curve-label-input"
              type="text"
              className="text-input"
              value={activeSeries.name}
              onChange={(event: React.ChangeEvent<HTMLInputElement>): void =>
                onUpdateSeriesName(activeSeries.id, event.target.value)
              }
              style={{
                flex: 1,
                padding: "5px 10px",
                fontSize: "0.75rem",
                height: "28px",
              }}
              placeholder="Series Name"
            />
          </div>
        </section>

        {/* UNIFIED DATA ENTRY TABLE */}
        <section
          className="sidebar-section"
          style={{
            margin: 0,
            display: "flex",
            flexDirection: "column",
            flex: 1,
            minHeight: 0,
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: "4px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "6px", minWidth: 0 }}>
              <span
                aria-hidden="true"
                style={{
                  width: "8px",
                  height: "8px",
                  borderRadius: "50%",
                  backgroundColor: activeSeries.color,
                  flexShrink: 0,
                }}
              />
              <span
                className="section-title"
                style={{
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
                title={
                  seriesList.length > 1
                    ? `${activeSeriesDisplayName} Data`
                    : "Calibration Data"
                }
              >
                {seriesList.length > 1
                  ? `${activeSeriesDisplayName} Data`
                  : "Calibration Data"}
              </span>
            </div>
            <span
              className="curve-badge"
              title="Valid populated standard concentration points (excluding blank)"
            >
              {validStandardPointCount}{" "}
              {validStandardPointCount === 1 ? "pt" : "pts"}
            </span>
          </div>

          {/* Table Column Headers */}
          <div
            style={{
              display: "flex",
              gap: "6px",
              alignItems: "center",
              paddingRight: "6px",
              marginBottom: "4px",
            }}
          >
            <span
              style={{
                width: "62px",
                fontSize: "0.68rem",
                fontWeight: 700,
                color: "var(--subtext0)",
                textAlign: "center",
                letterSpacing: "0.04em",
                userSelect: "none",
              }}
            >
              CONC
            </span>
            <span
              style={{
                flex: 1,
                fontSize: "0.68rem",
                fontWeight: 700,
                color: "var(--subtext0)",
                paddingLeft: "6px",
                letterSpacing: "0.04em",
                userSelect: "none",
              }}
            >
              REPLICATES (SIGNALS)
            </span>
            <span style={{ width: "38px", minWidth: "38px", flexShrink: 0 }} />
          </div>

          <div
            className="rows-container"
            onPaste={handleTablePaste}
            style={{
              flex: 1,
              overflowY: "auto",
              marginBottom: "8px",
              paddingRight: "6px",
            }}
          >
            {/* Blank Row (Conc = 0) */}
            <_BlankSignalRow
              activeSeriesId={activeSeriesId}
              blankSignals={blankSignals}
              blankStats={blankStats}
              hoveredPoint={hoveredPoint}
              setBlankSignals={setBlankSignals}
              onPaste={(
                event: React.ClipboardEvent<HTMLInputElement>
              ): void => _handleReplicateCellPaste(event, setBlankSignals)}
              onBlankEnter={handleBlankEnter}
              setTableHoveredRowId={setTableHoveredRowId}
            />

            {/* Standard Concentration Rows */}
            {standardRows.map(
              (
                standardRow: StandardRow,
                rowIndex: number
              ): React.ReactElement => {
                const parsedConc = _parseStrictFiniteNumber(standardRow.conc);
                const stats = computeReplicateStats(standardRow.signals);
                const hasHighCV = hasHighReplicateCV(
                  standardRow.signals,
                  STANDARD_CV_WARNING_THRESHOLD,
                  parsedConc
                );
                const isRowHovered =
                  (hoveredPoint?.seriesId
                    ? hoveredPoint.seriesId === activeSeriesId
                    : true) &&
                  (hoveredPoint?.rowId === standardRow.id ||
                    hoveredPoint?.id === standardRow.id);
                const repHighlightIndex = isRowHovered
                  ? hoveredPoint?.repIndex
                  : undefined;
                const rowTooltip = stats
                  ? `Conc: ${standardRow.conc || "—"} | n=${stats.n}, Mean=${formatAdaptiveNumber(stats.mean, 4)}, SD=${formatAdaptiveNumber(stats.sd, 4)}, CV=${stats.cv.toFixed(1)}%${hasHighCV ? " (⚠️ High Variance)" : ""}`
                  : undefined;
                const isOnlyEmptyRow =
                  standardRows.length <= 1 &&
                  !standardRow.conc.trim() &&
                  !standardRow.signals.trim();

                return (
                  <div
                    key={standardRow.id}
                    className={`data-row ${isRowHovered ? "row-hovered" : ""} ${hasHighCV ? "has-warning" : ""}`}
                    onMouseEnter={(): void =>
                      setTableHoveredRowId(standardRow.id)
                    }
                    onMouseLeave={(): void => setTableHoveredRowId(null)}
                    title={rowTooltip}
                  >
                    <input
                      id={`conc-input-${rowIndex}`}
                      type="text"
                      className="conc-input"
                      placeholder="Conc"
                      aria-label={`Concentration for standard row ${rowIndex + 1}`}
                      value={standardRow.conc}
                      onChange={(
                        event: React.ChangeEvent<HTMLInputElement>
                      ): void =>
                        updateRow(standardRow.id, "conc", event.target.value)
                      }
                      onKeyDown={(
                        event: React.KeyboardEvent<HTMLInputElement>
                      ): void => handleConcKeyDown(rowIndex, event)}
                    />
                    <HighlightedSignalsInput
                      id={`signals-input-${rowIndex}`}
                      placeholder="Replicates (e.g. 0.15, 0.17, 0.16)"
                      ariaLabel={`Replicate signals for standard row ${rowIndex + 1}`}
                      value={standardRow.signals}
                      onChange={(
                        event: React.ChangeEvent<HTMLInputElement>
                      ): void =>
                        updateRow(standardRow.id, "signals", event.target.value)
                      }
                      onPaste={(
                        event: React.ClipboardEvent<HTMLInputElement>
                      ): void =>
                        _handleReplicateCellPaste(
                          event,
                          (formattedSignals: string): void =>
                            updateRow(
                              standardRow.id,
                              "signals",
                              formattedSignals
                            )
                        )
                      }
                      onKeyDown={(
                        event: React.KeyboardEvent<HTMLInputElement>
                      ): void => handleSignalKeyDown(rowIndex, event)}
                      highlightRepIndex={repHighlightIndex}
                      title={rowTooltip}
                    />
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "2px",
                        width: "38px",
                        minWidth: "38px",
                        flexShrink: 0,
                        justifyContent: "flex-end",
                      }}
                    >
                      {hasHighCV && stats && (
                        <span
                          title={`High Variance: CV is ${stats.cv.toFixed(1)}% (>${STANDARD_CV_WARNING_THRESHOLD}%)`}
                          style={{
                            fontSize: "0.8rem",
                            cursor: "help",
                            lineHeight: 1,
                            flexShrink: 0,
                          }}
                        >
                          ⚠️
                        </span>
                      )}
                      <button
                        type="button"
                        className="remove-row-btn"
                        disabled={isOnlyEmptyRow}
                        onClick={(): void => {
                          if (standardRows.length <= 1) {
                            updateRow(standardRow.id, "conc", "");
                            updateRow(standardRow.id, "signals", "");
                            return;
                          }
                          onRemoveRow(standardRow.id);
                        }}
                        aria-label={
                          standardRows.length <= 1
                            ? `Clear standard row ${rowIndex + 1}`
                            : `Delete standard row ${rowIndex + 1}`
                        }
                        title={
                          standardRows.length <= 1
                            ? "Clear row"
                            : "Delete row"
                        }
                      >
                        ×
                      </button>
                    </div>
                  </div>
                );
              }
            )}
          </div>

          <div
            style={{
              display: "flex",
              gap: "8px",
              width: "100%",
              marginTop: "4px",
            }}
          >
            <button
              type="button"
              onClick={onAddRow}
              className="action-btn-pill"
              style={{
                flex: 1,
                padding: "8px 12px",
                borderRadius: "var(--radius-sm)",
                backgroundColor: "var(--surface0)",
                color: "var(--indigo)",
                fontWeight: 600,
                border: "1px dashed var(--border-hover)",
                fontSize: "0.8rem",
              }}
              title="Add a new standard concentration point (or press Enter)"
            >
              <span style={{ fontSize: "0.9rem" }} aria-hidden="true">+</span> Add Point
            </button>

            <button
              ref={autoDiluteBtnRef}
              type="button"
              onClick={(): void => {
                setDilutionError(null);
                setIsDilutionModalOpen(true);
              }}
              className="action-btn-pill"
              style={{
                flex: 1,
                padding: "8px 12px",
                borderRadius: "var(--radius-sm)",
                backgroundColor: "var(--surface0)",
                color: "var(--yellow)",
                fontWeight: 600,
                border: "1px dashed var(--border-hover)",
                fontSize: "0.8rem",
              }}
              title="Auto-generate a serial dilution series"
            >
              <span aria-hidden="true">⚡</span> Auto-Dilute
            </button>
          </div>
        </section>

        {/* SECTION: REGRESSION WEIGHTING MODE (STAT-02) */}
        {setWeightingMode && (
          <section
            className="sidebar-section"
            style={{
              margin: 0,
              borderTop: "1px solid var(--border-subtle)",
              paddingTop: "12px",
              gap: "6px",
            }}
          >
            <span className="section-title">Regression Weighting</span>
            <div
              className="weighting-toggle-group"
              role="group"
              aria-label="Regression Weighting Mode"
            >
              <button
                type="button"
                className={`weighting-toggle-btn ${weightingMode === "unweighted" ? "active" : ""}`}
                aria-pressed={weightingMode === "unweighted"}
                onClick={(): void => setWeightingMode("unweighted")}
                title="Unweighted OLS regression with global pooled standard deviation (Holstein et al. 2015)"
              >
                Holstein (OLS)
              </button>
              <button
                type="button"
                className={`weighting-toggle-btn ${weightingMode === "heteroscedastic" ? "active" : ""}`}
                aria-pressed={weightingMode === "heteroscedastic"}
                onClick={(): void => setWeightingMode("heteroscedastic")}
                title="1/y² iteratively reweighted least squares with low-concentration pooled SD (CLSI EP17-A2)"
              >
                Heteroscedastic (1/y²)
              </button>
            </div>
          </section>
        )}

        {/* SECTION 4: ASSAY DIAGNOSTICS */}
        {(results || fitError) && (
          <section
            className="sidebar-section"
            style={{
              margin: 0,
              borderTop: "1px solid var(--border-subtle)",
              paddingTop: "12px",
            }}
          >
            <span
              className="section-title"
              style={{
                color: "var(--subtext0)",
                display: "block",
                marginBottom: "4px",
              }}
            >
              {activeSeriesDisplayName} Diagnostics
            </span>
            {fitError && (
              <div
                role="alert"
                style={{
                  fontSize: "0.74rem",
                  color: "var(--red)",
                  backgroundColor:
                    "color-mix(in srgb, var(--red) 10%, var(--surface0))",
                  borderRadius: "var(--radius-sm)",
                  border:
                    "1px solid color-mix(in srgb, var(--red) 28%, transparent)",
                  display: "flex",
                  alignItems: "flex-start",
                  gap: "8px",
                  padding: "8px 12px",
                }}
              >
                <span
                  aria-hidden="true"
                  style={{ fontSize: "0.85rem", lineHeight: 1 }}
                >
                  ⛔
                </span>
                <span style={{ lineHeight: 1.4 }}>{fitError}</span>
              </div>
            )}
            {results && qualityChecks && qualityChecks.length > 0 ? (
              <div
                style={{ display: "flex", flexDirection: "column", gap: "6px" }}
              >
                {qualityChecks.map(
                  (warning: string, warningIndex: number): React.ReactElement => (
                    <div
                      key={warningIndex}
                      style={{
                        fontSize: "0.74rem",
                        color: "var(--text)",
                        backgroundColor:
                          "color-mix(in srgb, var(--peach) 8%, var(--surface0))",
                        borderRadius: "var(--radius-sm)",
                        border:
                          "1px solid color-mix(in srgb, var(--peach) 25%, transparent)",
                        display: "flex",
                        alignItems: "flex-start",
                        gap: "8px",
                        padding: "8px 12px",
                      }}
                    >
                      <span
                        aria-hidden="true"
                        style={{ fontSize: "0.85rem", lineHeight: 1 }}
                      >
                        ⚠️
                      </span>
                      <span style={{ lineHeight: 1.4 }}>{warning}</span>
                    </div>
                  )
                )}
              </div>
            ) : results && !fitError ? (
              <div
                style={{
                  fontSize: "0.74rem",
                  color: "var(--green)",
                  backgroundColor:
                    "color-mix(in srgb, var(--green) 8%, var(--surface0))",
                  borderRadius: "var(--radius-sm)",
                  padding: "8px 12px",
                  border:
                    "1px solid color-mix(in srgb, var(--green) 25%, transparent)",
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                }}
              >
                <span aria-hidden="true" style={{ fontWeight: "bold" }}>
                  ✓
                </span>
                <span>All quality metrics within expected ranges.</span>
              </div>
            ) : null}
          </section>
        )}
      </aside>

      {/* SERIAL DILUTION GENERATOR MODAL (Portaled to document.body — UI-01) */}
      {isDilutionModalOpen &&
        createPortal(
          <_SerialDilutionModal
            dilutionStartConc={dilutionStartConc}
            setDilutionStartConc={(val: string): void => {
              setDilutionStartConc(val);
              if (dilutionError) setDilutionError(null);
            }}
            dilutionFactor={dilutionFactor}
            setDilutionFactor={(val: string): void => {
              setDilutionFactor(val);
              if (dilutionError) setDilutionError(null);
            }}
            dilutionSteps={dilutionSteps}
            setDilutionSteps={(val: number | string): void => {
              setDilutionSteps(val);
              if (dilutionError) setDilutionError(null);
            }}
            dilutionDirection={dilutionDirection}
            setDilutionDirection={setDilutionDirection}
            error={dilutionError}
            onClose={handleCloseDilutionModal}
            onGenerate={handleGenerateDilution}
          />,
          document.body
        )}
    </>
  );
};
