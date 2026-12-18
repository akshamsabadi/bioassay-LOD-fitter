import {
  useState,
  useMemo,
  useEffect,
  useRef,
  useCallback,
  useDeferredValue,
} from "react";
import type React from "react";
import {
  calculateAdvancedLoD,
  computeSensitivityFoldChange,
  computeAssayQualityChecks,
  parseSignalNumbers,
  type LoDCalculationOptions,
  type StandardData,
  type AdvancedLoDResult,
} from "./utils/calculations";
import {
  parseCSVData,
  type ParsedCSVResult,
  type SingleSeriesParseResult,
} from "./utils/csvParser";
import {
  computeGlobalLogXAxisLayout,
  computeGlobalLinearYAxisLayout,
} from "./utils/zoom";
import { extractUnitFromAxisLabel } from "./utils/formatters";
import {
  buildMultiCurveCSVReport,
  buildMultiCurveTemplateCSV,
  buildMarkdownAuditReport,
  downloadTextFile,
} from "./utils/reportExporters";
import { Header } from "./components/Header";
import { Sidebar } from "./components/Sidebar";
import {
  ChartCard,
  type ChartCurvePoint,
  type MultiCurvePlotSeries,
  type ChartScatterPoint,
  type HoveredPointData,
} from "./components/ChartCard";
import {
  ResultsPanel,
  type SeriesLeaderboardItem,
} from "./components/ResultsPanel";
import {
  DEMO_PRESETS,
  SERIES_COLORS,
  APP_VERSION,
  type AssaySeries,
  type FitMethod,
  type StandardRow,
  type WeightingMode,
} from "./constants";
import "./App.css";

/** Namespaced LocalStorage key used to persist the user's color theme preference. */
const _THEME_STORAGE_KEY = "bioassay-lod-fitter:theme";

/** Legacy LocalStorage key consulted once when the namespaced key is absent. */
const _LEGACY_THEME_STORAGE_KEY = "app-theme";

/** Sub-theme attribute value applied when dark mode is active. */
const _DARK_SUBTHEME = "obsidian";

/** Sub-theme attribute value applied when light mode is active. */
const _LIGHT_SUBTHEME = "porcelain";

/** Browser UI theme color synchronized to `<meta name="theme-color">` in dark mode. */
const _DARK_THEME_COLOR = "#0f1117";

/** Browser UI theme color synchronized to `<meta name="theme-color">` in light mode. */
const _LIGHT_THEME_COLOR = "#f8fafc";

/** Default label displayed along the horizontal concentration axis. */
const _DEFAULT_X_AXIS_LABEL = "Concentration (mM)";

/** Default label displayed along the vertical signal readout axis. */
const _DEFAULT_Y_AXIS_LABEL = "Signal Intensity";

/** Default starter concentrations pre-populated when adding a new assay series. */
const _DEFAULT_NEW_SERIES_CONCENTRATIONS = ["0.01", "0.1", "1.0"] as const;

/** Minimum number of valid blank replicates required to compute Currie/Holstein LOD. */
const _MIN_REQUIRED_BLANKS = 2;

/** Minimum number of distinct positive standard concentrations required to fit a calibration curve. */
const _MIN_REQUIRED_STANDARDS = 3;

/** Number of log-spaced grid intervals generated across the left (zero-break) chart segment. */
const _LEFT_SEGMENT_GRID_STEPS = 25;

/** Number of log-spaced grid intervals generated across the right (calibration curve) chart segment. */
const _RIGHT_SEGMENT_GRID_STEPS = 120;

/** Maximum allowed file upload size in bytes (10 MB) to guard against client-side DoS. */
const _MAX_IMPORT_BYTES = 10 * 1024 * 1024;

/** Maximum number of curve series accepted from a single CSV/TSV import or paste. */
const _MAX_IMPORT_SERIES = 50;

/** Maximum number of standard concentration rows accepted per series from a single import or paste. */
const _MAX_IMPORT_ROWS_PER_SERIES = 5000;

/** Auto-dismiss timeout in milliseconds for non-blocking workspace toast notifications. */
const _TOAST_AUTO_DISMISS_MS = 4500;

/** Auto-dismiss timeout in milliseconds for inline copy-status confirmation in `ResultsPanel`. */
const _COPY_STATUS_DISMISS_MS = 3000;

/** Strict full-token finite numeric literal matcher (rejects `"Infinity"`, hex, and trailing garbage). */
const _STRICT_FINITE_NUMBER_REGEX =
  /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/** Excel binary workbook extensions that require copy-paste or CSV/TSV export before import. */
const _EXCEL_BINARY_EXTENSIONS: ReadonlySet<string> = new Set([
  ".xlsx",
  ".xls",
  ".xlsm",
  ".xlsb",
]);

/** Non-text binary file extensions rejected prior to FileReader ingestion. */
const _BINARY_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  ".xlsx",
  ".xls",
  ".xlsm",
  ".xlsb",
  ".pdf",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".zip",
  ".gz",
  ".tar",
  ".7z",
  ".rar",
  ".doc",
  ".docx",
  ".ppt",
  ".pptx",
  ".exe",
  ".dmg",
  ".wasm",
]);

/** Plain-text tabular extensions prioritized when multiple files are dropped at once. */
const _PREFERRED_TEXT_EXTENSIONS: ReadonlySet<string> = new Set([
  ".csv",
  ".tsv",
  ".txt",
]);

/** Human-readable format labels for multi-series import confirmation toasts. */
const _MULTI_SERIES_FORMAT_LABELS: Readonly<Record<string, string>> = {
  blocks: "blocks",
  wide: "wide",
  stacked: "stacked",
};

/** Pure regression fit and diagnostic outcome computed for a single series. */
interface _ComputedFitOutcome {
  results: AdvancedLoDResult | null;
  qualityChecks: string[];
  error: string | null;
}

/** Evaluated regression fit, quality diagnostics, and validation error for a single assay curve series. */
interface _SeriesFitMapItem extends _ComputedFitOutcome {
  series: AssaySeries;
}

/** Non-blocking application notification banner payload. */
interface _AppToast {
  id: number;
  message: string;
  variant: "info" | "warning" | "error";
}

/** Monotonic sequence counter guaranteeing collision-free row and series identifiers. */
let _uniqueIdSequence = 0;

/** Pure WeakMap memoization cache avoiding redundant LM refits for unchanged series arrays. */
const _seriesFitCache = new WeakMap<
  readonly StandardRow[],
  Map<string, _ComputedFitOutcome>
>();

/**
 * Generates a collision-free identifier prefixed with `prefix`.
 *
 * @param prefix - Identifier namespace prefix (e.g. `"series"` or `"row"`).
 * @returns Unique string identifier.
 */
function _createUniqueId(prefix: string): string {
  _uniqueIdSequence += 1;
  return `${prefix}-${Date.now().toString(36)}-${_uniqueIdSequence}-${Math.random().toString(36).substring(2, 6)}`;
}

/**
 * Safely reads the persisted theme preference from `localStorage` with one-time
 * migration from the legacy `"app-theme"` key and strict `"dark" | "light"` validation.
 */
function _readInitialTheme(): "dark" | "light" {
  try {
    const stored = window.localStorage.getItem(_THEME_STORAGE_KEY);
    if (stored !== null) {
      return stored === "dark" || stored === "light" ? stored : "light";
    }
    const legacy = window.localStorage.getItem(_LEGACY_THEME_STORAGE_KEY);
    if (legacy === "dark" || legacy === "light") {
      try {
        window.localStorage.setItem(_THEME_STORAGE_KEY, legacy);
      } catch {
        // Ignore storage write errors in restricted environments
      }
      return legacy;
    }
  } catch {
    // Ignore SecurityError or unavailable storage in sandboxed contexts
  }
  return "light";
}

/**
 * Strictly parses a finite, strictly positive concentration string.
 * Rejects `0`, negative numbers, `"Infinity"`, overflow (`1e309`), and non-numeric suffixes.
 */
function _parsePositiveConcentration(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed || !_STRICT_FINITE_NUMBER_REGEX.test(trimmed)) {
    return NaN;
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0) {
    return NaN;
  }
  return value;
}

/**
 * Extracts a normalized lowercase file extension (including leading dot), or `""` if none.
 */
function _getFileExtension(fileName: string): string {
  const trimmed = fileName.trim().toLowerCase();
  const lastDot = trimmed.lastIndexOf(".");
  return lastDot >= 0 ? trimmed.slice(lastDot) : "";
}

/**
 * Checks whether a browser drag event carries external files (ignoring text selections).
 */
function _hasDraggedFiles(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer || !dataTransfer.types) return false;
  return Array.from(dataTransfer.types).includes("Files");
}

/**
 * Selects the lowest unused `"Sample N"` name (or `"Ref"` if empty) for a newly added series.
 */
function _pickNextSeriesName(existingSeries: readonly AssaySeries[]): string {
  if (existingSeries.length === 0) {
    return "Ref";
  }
  const usedNames = new Set(
    existingSeries.map((series) => series.name.trim().toLowerCase())
  );
  let sampleNumber = 1;
  while (usedNames.has(`sample ${sampleNumber}`)) {
    sampleNumber += 1;
  }
  return `Sample ${sampleNumber}`;
}

/**
 * Selects the lowest-index unused color from `SERIES_COLORS`, or the least-used palette color
 * when every color is already assigned.
 */
function _pickNextSeriesColor(existingSeries: readonly AssaySeries[]): string {
  const usedColors = new Set(
    existingSeries.map((series) => series.color.toLowerCase())
  );
  const unusedColor = SERIES_COLORS.find(
    (color) => !usedColors.has(color.toLowerCase())
  );
  if (unusedColor) {
    return unusedColor;
  }

  const usageCounts = new Map<string, number>();
  for (const color of SERIES_COLORS) {
    usageCounts.set(color.toLowerCase(), 0);
  }
  for (const series of existingSeries) {
    const key = series.color.toLowerCase();
    if (usageCounts.has(key)) {
      usageCounts.set(key, (usageCounts.get(key) ?? 0) + 1);
    }
  }

  let bestColor = SERIES_COLORS[0];
  let minCount = Infinity;
  for (const color of SERIES_COLORS) {
    const count = usageCounts.get(color.toLowerCase()) ?? 0;
    if (count < minCount) {
      minCount = count;
      bestColor = color;
    }
  }
  return bestColor;
}

/**
 * Maps the UI `WeightingMode` toggle to `calculateAdvancedLoD` statistical options.
 */
function _resolveLoDOptions(
  weightingMode: WeightingMode
): LoDCalculationOptions {
  if (weightingMode === "heteroscedastic") {
    return { weighting: "1/y2", sdPooling: "low-conc" };
  }
  return { weighting: "none", sdPooling: "all" };
}

/**
 * Evaluates validation, Currie/Holstein LOD fitting, and assay QC checks for a single series,
 * memoized by immutable `standardRows` reference + fit inputs so visibility/name edits and
 * sibling curve edits avoid redundant nonlinear optimization.
 */
function _computeSeriesFit(
  series: AssaySeries,
  weightingMode: WeightingMode
): _ComputedFitOutcome {
  const cacheKey = `${series.fitMethod}\u0000${weightingMode}\u0000${series.blankSignals}`;
  let byKey = _seriesFitCache.get(series.standardRows);
  const cached = byKey?.get(cacheKey);
  if (cached) {
    return cached;
  }

  let outcome: _ComputedFitOutcome;
  try {
    const blanks = parseSignalNumbers(series.blankSignals);
    const distinctConcKeys = new Set<number>();
    const standards: StandardData[] = [];
    let invalidConcCount = 0;

    for (let i = 0; i < series.standardRows.length; i++) {
      const row = series.standardRows[i];
      const rawConc = row.conc.trim();
      const rawSignals = row.signals.trim();
      if (!rawConc && !rawSignals) continue;

      const concentration = _parsePositiveConcentration(rawConc);
      if (!Number.isFinite(concentration) || concentration <= 0) {
        if (rawConc) {
          invalidConcCount += 1;
        }
        continue;
      }

      const rowSignals = parseSignalNumbers(row.signals);
      if (rowSignals.length === 0) {
        continue;
      }

      distinctConcKeys.add(Number(concentration.toPrecision(12)));
      for (let j = 0; j < rowSignals.length; j++) {
        standards.push({ concentration, readout: rowSignals[j] });
      }
    }

    const distinctCount = distinctConcKeys.size;
    if (
      blanks.length < _MIN_REQUIRED_BLANKS ||
      distinctCount < _MIN_REQUIRED_STANDARDS
    ) {
      let validationError: string | null = null;
      if (
        invalidConcCount > 0 &&
        distinctCount < _MIN_REQUIRED_STANDARDS
      ) {
        validationError = `Ignored ${invalidConcCount} invalid or non-positive concentration ${invalidConcCount === 1 ? "entry" : "entries"}. Provide at least ${_MIN_REQUIRED_STANDARDS} distinct positive concentrations (> 0).`;
      } else if (
        blanks.length < _MIN_REQUIRED_BLANKS &&
        (distinctCount > 0 || blanks.length > 0)
      ) {
        validationError = `At least ${_MIN_REQUIRED_BLANKS} blank replicates are required to compute L_C, L_D, and LOD (currently ${blanks.length}).`;
      } else if (
        distinctCount > 0 &&
        distinctCount < _MIN_REQUIRED_STANDARDS
      ) {
        validationError = `At least ${_MIN_REQUIRED_STANDARDS} distinct positive standard concentrations are required to fit a curve (currently ${distinctCount}).`;
      }
      outcome = { results: null, qualityChecks: [], error: validationError };
    } else {
      const lodOptions = _resolveLoDOptions(weightingMode);
      const results = calculateAdvancedLoD(
        blanks,
        standards,
        series.fitMethod,
        0.05,
        0.05,
        lodOptions
      );
      const qualityChecks = computeAssayQualityChecks(
        results,
        series.standardRows,
        series.blankSignals
      );
      outcome = { results, qualityChecks, error: null };
    }
  } catch (err: unknown) {
    const message =
      err instanceof Error && err.message
        ? err.message
        : "Unexpected numerical error while fitting this calibration curve.";
    outcome = { results: null, qualityChecks: [], error: message };
  }

  if (!byKey) {
    byKey = new Map<string, _ComputedFitOutcome>();
    _seriesFitCache.set(series.standardRows, byKey);
  }
  byKey.set(cacheKey, outcome);
  return outcome;
}

/**
 * Copies text to the system clipboard using the async Clipboard API when available,
 * falling back to a temporary off-screen `<textarea>` + `document.execCommand("copy")`
 * for non-HTTPS or restricted contexts.
 */
async function _copyTextToClipboard(text: string): Promise<boolean> {
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === "function"
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }

  if (typeof document === "undefined" || !document.body) {
    return false;
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.top = "-9999px";
  textarea.style.left = "-9999px";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);

  const activeElement =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;

  try {
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    document.body.removeChild(textarea);
    activeElement?.focus();
  }
}

/**
 * Builds the Recharts plot series payloads (left/right trend grids, confidence bands,
 * replicate scatter points, and horizontal $L_C$/$L_D$ reference segments) for all visible fitted curves.
 *
 * @param visibleFittedSeries - Visible series items that have valid fitted `results`.
 * @param xDomain - Global logarithmic X-axis `[zeroX, maxAxisValue]` domain.
 * @param breakStart - Lower concentration bound of the X-axis zero-break gap.
 * @param breakEnd - Upper concentration bound of the X-axis zero-break gap.
 * @param highlightedSeriesId - ID of the currently active/displayed series.
 * @returns Array of `MultiCurvePlotSeries` ready for `ChartCard`.
 */
function _buildMultiCurvePlotSeries(
  visibleFittedSeries: readonly _SeriesFitMapItem[],
  xDomain: [number, number],
  breakStart: number,
  breakEnd: number,
  highlightedSeriesId: string
): MultiCurvePlotSeries[] {
  const [zeroX, maxAxisValue] = xDomain;
  if (
    visibleFittedSeries.length === 0 ||
    !Number.isFinite(zeroX) ||
    !Number.isFinite(maxAxisValue) ||
    !Number.isFinite(breakStart) ||
    !Number.isFinite(breakEnd) ||
    zeroX <= 0 ||
    breakStart <= zeroX ||
    breakEnd <= breakStart ||
    maxAxisValue <= breakEnd
  ) {
    return [];
  }

  // Unified X coordinate grids for left (zero break) and right (main curve).
  // Including all standard calibrator concentrations, LOD values, and fine log-spaced intervals
  // ensures that Recharts findEntryInArray never returns undefined at any hovered X position.
  const logMinLeft = Math.log10(zeroX);
  const logMaxLeft = Math.log10(breakStart);
  const logMinRight = Math.log10(breakEnd);
  const logMaxRight = Math.log10(maxAxisValue);
  if (
    !Number.isFinite(logMinLeft) ||
    !Number.isFinite(logMaxLeft) ||
    !Number.isFinite(logMinRight) ||
    !Number.isFinite(logMaxRight)
  ) {
    return [];
  }

  const leftXSet = new Set<number>();
  for (let i = 0; i <= _LEFT_SEGMENT_GRID_STEPS; i++) {
    const val = Math.pow(
      10,
      logMinLeft + (i * (logMaxLeft - logMinLeft)) / _LEFT_SEGMENT_GRID_STEPS
    );
    if (Number.isFinite(val) && val > 0) {
      leftXSet.add(val);
    }
  }
  leftXSet.add(zeroX);
  leftXSet.add(breakStart);
  const leftXGrid = Array.from(leftXSet).sort((a, b) => a - b);

  const rightXSet = new Set<number>();
  for (let i = 0; i <= _RIGHT_SEGMENT_GRID_STEPS; i++) {
    const val = Math.pow(
      10,
      logMinRight +
        (i * (logMaxRight - logMinRight)) / _RIGHT_SEGMENT_GRID_STEPS
    );
    if (Number.isFinite(val) && val > 0) {
      rightXSet.add(val);
    }
  }
  rightXSet.add(breakEnd);
  rightXSet.add(maxAxisValue);

  visibleFittedSeries.forEach((item) => {
    item.series.standardRows.forEach((row) => {
      const concentration = _parsePositiveConcentration(row.conc);
      if (
        Number.isFinite(concentration) &&
        concentration >= breakEnd &&
        concentration <= maxAxisValue
      ) {
        rightXSet.add(concentration);
      }
    });
    const lod = item.results?.lodConc;
    if (
      lod !== undefined &&
      Number.isFinite(lod) &&
      lod >= breakEnd &&
      lod <= maxAxisValue
    ) {
      rightXSet.add(lod);
    }
  });

  const rightXGrid = Array.from(rightXSet).sort((a, b) => a - b);

  return visibleFittedSeries.map((item): MultiCurvePlotSeries => {
    const results = item.results!;
    const series = item.series;
    const isActive = series.id === highlightedSeriesId;

    // Hoist x = 0 baseline prediction & CI outside the left-segment grid loop
    const zeroPred = results.fit.predict(0);
    const zeroCI = results.fit.getCI(0);
    const zeroCIRange: [number, number] | undefined =
      Number.isFinite(zeroCI.low) && Number.isFinite(zeroCI.high)
        ? [zeroCI.low, zeroCI.high]
        : undefined;

    const leftChartData: ChartCurvePoint[] = [];
    if (Number.isFinite(zeroPred)) {
      for (let i = 0; i < leftXGrid.length; i++) {
        const xVal = leftXGrid[i];
        if (!Number.isFinite(xVal) || xVal <= 0) continue;
        leftChartData.push(
          zeroCIRange
            ? { x: xVal, trend: zeroPred, ciRange: zeroCIRange }
            : { x: xVal, trend: zeroPred }
        );
      }
    }

    const rightChartData: ChartCurvePoint[] = [];
    for (let i = 0; i < rightXGrid.length; i++) {
      const xVal = rightXGrid[i];
      if (!Number.isFinite(xVal) || xVal <= 0) continue;
      const pred = results.fit.predict(xVal);
      if (!Number.isFinite(pred)) continue;
      const ci = results.fit.getCI(xVal);
      const hasFiniteCI = Number.isFinite(ci.low) && Number.isFinite(ci.high);
      rightChartData.push(
        hasFiniteCI
          ? { x: xVal, trend: pred, ciRange: [ci.low, ci.high] }
          : { x: xVal, trend: pred }
      );
    }

    const scatterData: ChartScatterPoint[] = [];
    parseSignalNumbers(series.blankSignals).forEach((repValue, repIndex) => {
      if (!Number.isFinite(repValue)) return;
      scatterData.push({
        x: zeroX,
        y: repValue,
        actualX: 0,
        id: `${series.id}-blank`,
        pointId: `${series.id}-blank-rep-${repIndex}`,
        rowId: "blank",
        repIndex,
        repValue,
        seriesId: series.id,
        seriesName: series.name,
        color: series.color,
      });
    });

    series.standardRows.forEach((row) => {
      const concentration = _parsePositiveConcentration(row.conc);
      if (!Number.isFinite(concentration) || concentration <= 0) return;
      parseSignalNumbers(row.signals).forEach((repValue, repIndex) => {
        if (!Number.isFinite(repValue)) return;
        scatterData.push({
          x: concentration,
          y: repValue,
          actualX: concentration,
          id: row.id,
          pointId: `${series.id}-${row.id}-rep-${repIndex}`,
          rowId: row.id,
          repIndex,
          repValue,
          seriesId: series.id,
          seriesName: series.name,
          color: series.color,
        });
      });
    });

    const hasFiniteLc = Number.isFinite(results.lc);
    const hasFiniteLd = Number.isFinite(results.ld);

    return {
      id: series.id,
      name: series.name,
      color: series.color,
      visible: series.visible,
      isActive,
      results,
      leftChartData,
      rightChartData,
      scatterData,
      lcLeftData: hasFiniteLc
        ? [
            { x: zeroX, y: results.lc },
            { x: breakStart, y: results.lc },
          ]
        : [],
      lcRightData: hasFiniteLc
        ? [
            { x: breakEnd, y: results.lc },
            { x: maxAxisValue, y: results.lc },
          ]
        : [],
      ldLeftData: hasFiniteLd
        ? [
            { x: zeroX, y: results.ld },
            { x: breakStart, y: results.ld },
          ]
        : [],
      ldRightData: hasFiniteLd
        ? [
            { x: breakEnd, y: results.ld },
            { x: maxAxisValue, y: results.ld },
          ]
        : [],
    };
  });
}

/**
 * Root application component coordinating multi-curve bioassay calibration state,
 * Currie (1968) / Holstein et al. (2015) LOD regression fitting, interactive chart layout,
 * and CSV/Markdown report exports.
 *
 * @returns Rendered application workspace element.
 */
function App(): React.ReactElement {
  const [theme, setTheme] = useState<"dark" | "light">(_readInitialTheme);

  const [seriesList, setSeriesList] = useState<AssaySeries[]>(() => {
    return structuredClone(DEMO_PRESETS[0].series);
  });
  const [activeSeriesId, setActiveSeriesId] = useState<string>(() => {
    return DEMO_PRESETS[0].series[0].id;
  });
  const [selectedPresetIndex, setSelectedPresetIndex] = useState<number | null>(
    0
  );
  const [weightingMode, setWeightingMode] =
    useState<WeightingMode>("unweighted");
  const [plotTitle, setPlotTitle] = useState<string>(DEMO_PRESETS[0].plotTitle);
  const [xAxisLabel, setXAxisLabel] = useState<string>(_DEFAULT_X_AXIS_LABEL);
  const [yAxisLabel, setYAxisLabel] = useState<string>(_DEFAULT_Y_AXIS_LABEL);
  const [hoveredPoint, setHoveredPoint] = useState<HoveredPointData | null>(
    null
  );
  const [tableHoveredRowId, setTableHoveredRowId] = useState<string | null>(
    null
  );
  const [hoveredSeriesId, setHoveredSeriesId] = useState<string | null>(null);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(false);
  const [isDraggingFile, setIsDraggingFile] = useState<boolean>(false);
  const [toast, setToast] = useState<_AppToast | null>(null);
  const [copyStatusMessage, setCopyStatusMessage] = useState<string | null>(
    null
  );

  const dragCounterRef = useRef<number>(0);
  const toastIdRef = useRef<number>(0);
  const activeSeriesIdRef = useRef<string>(DEMO_PRESETS[0].series[0].id);

  const activeSeries = useMemo((): AssaySeries => {
    return (
      seriesList.find((series) => series.id === activeSeriesId) || seriesList[0]
    );
  }, [seriesList, activeSeriesId]);

  useEffect((): void => {
    activeSeriesIdRef.current = activeSeries.id;
  }, [activeSeries.id]);

  useEffect((): void => {
    document.documentElement.setAttribute("data-theme", theme);
    document.documentElement.setAttribute(
      "data-subtheme",
      theme === "dark" ? _DARK_SUBTHEME : _LIGHT_SUBTHEME
    );
    const metaThemeColor = document.querySelector<HTMLMetaElement>(
      'meta[name="theme-color"]'
    );
    if (metaThemeColor) {
      metaThemeColor.setAttribute(
        "content",
        theme === "dark" ? _DARK_THEME_COLOR : _LIGHT_THEME_COLOR
      );
    }
    try {
      window.localStorage.setItem(_THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore SecurityError / QuotaExceededError in sandboxed contexts
    }
  }, [theme]);

  useEffect((): (() => void) => {
    const resetDragState = (): void => {
      dragCounterRef.current = 0;
      setIsDraggingFile(false);
    };
    window.addEventListener("dragend", resetDragState);
    window.addEventListener("blur", resetDragState);
    return (): void => {
      window.removeEventListener("dragend", resetDragState);
      window.removeEventListener("blur", resetDragState);
    };
  }, []);

  useEffect((): (() => void) | undefined => {
    if (!toast) return undefined;
    const activeToastId = toast.id;
    const timerId = window.setTimeout((): void => {
      setToast((current) => (current?.id === activeToastId ? null : current));
    }, _TOAST_AUTO_DISMISS_MS);
    return (): void => window.clearTimeout(timerId);
  }, [toast]);

  useEffect((): (() => void) | undefined => {
    if (!copyStatusMessage) return undefined;
    const timerId = window.setTimeout((): void => {
      setCopyStatusMessage(null);
    }, _COPY_STATUS_DISMISS_MS);
    return (): void => window.clearTimeout(timerId);
  }, [copyStatusMessage]);

  const showToast = useCallback(
    (
      message: string,
      variant: "info" | "warning" | "error" = "info"
    ): void => {
      toastIdRef.current += 1;
      setToast({ id: toastIdRef.current, message, variant });
    },
    []
  );

  const handleSelectSeries = useCallback((id: string): void => {
    activeSeriesIdRef.current = id;
    setActiveSeriesId(id);
    setHoveredPoint(null);
    setTableHoveredRowId(null);
  }, []);

  const toggleTheme = (): void => {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  };

  const updateActiveSeriesField = <K extends keyof AssaySeries>(
    field: K,
    value: AssaySeries[K]
  ): void => {
    const targetId = activeSeriesIdRef.current;
    setSeriesList((prev) =>
      prev.map((series) =>
        series.id === targetId ? { ...series, [field]: value } : series
      )
    );
  };

  const handleSetBlankSignals = (value: string): void => {
    updateActiveSeriesField("blankSignals", value);
    setSelectedPresetIndex(null);
  };

  const handleSetStandardRows: React.Dispatch<
    React.SetStateAction<StandardRow[]>
  > = (updater): void => {
    const targetId = activeSeriesIdRef.current;
    setSeriesList((prev) =>
      prev.map((series) => {
        if (series.id !== targetId) return series;
        const nextRows =
          typeof updater === "function"
            ? updater(series.standardRows)
            : updater;
        return { ...series, standardRows: nextRows };
      })
    );
    setSelectedPresetIndex(null);
  };

  const handleAddSeries = (): void => {
    const prevActiveId = activeSeriesIdRef.current;
    const newId = _createUniqueId("series");
    const starterRows: StandardRow[] = _DEFAULT_NEW_SERIES_CONCENTRATIONS.map(
      (concentration): StandardRow => ({
        id: _createUniqueId("row"),
        conc: concentration,
        signals: "",
      })
    );
    setSeriesList((prev) => {
      const currentActive =
        prev.find((series) => series.id === prevActiveId) ?? prev[0];
      const newSeries: AssaySeries = {
        id: newId,
        name: _pickNextSeriesName(prev),
        color: _pickNextSeriesColor(prev),
        visible: true,
        fitMethod: "auto",
        blankSignals: currentActive?.blankSignals ?? "",
        standardRows: starterRows,
      };
      return [...prev, newSeries];
    });
    setSelectedPresetIndex(null);
    setHoveredSeriesId(null);
    handleSelectSeries(newId);
  };

  const handleRemoveSeries = (id: string): void => {
    if (seriesList.length <= 1) return;
    const nextList = seriesList.filter((series) => series.id !== id);
    if (nextList.length === 0) return;
    setSeriesList(nextList);
    if (activeSeries.id === id) {
      activeSeriesIdRef.current = nextList[0].id;
      setActiveSeriesId(nextList[0].id);
    }
    setSelectedPresetIndex(null);
    setHoveredPoint(null);
    setHoveredSeriesId(null);
    setTableHoveredRowId(null);
  };

  const handleToggleSeriesVisibility = (id: string): void => {
    setSeriesList((prev) =>
      prev.map((series) =>
        series.id === id ? { ...series, visible: !series.visible } : series
      )
    );
    setHoveredPoint(null);
    setHoveredSeriesId(null);
  };

  const handleShowSeries = (id: string): void => {
    const fallbackActiveId = activeSeriesIdRef.current;
    setSeriesList((prev) => {
      const matched = prev.find((series) => series.id === id);
      const targetId =
        matched && !matched.visible ? matched.id : fallbackActiveId;
      return prev.map((series) =>
        series.id === targetId ? { ...series, visible: true } : series
      );
    });
    setHoveredPoint(null);
    setHoveredSeriesId(null);
  };

  const handleShowAllSeries = (): void => {
    setSeriesList((prev) =>
      prev.map((series) =>
        series.visible ? series : { ...series, visible: true }
      )
    );
    setHoveredPoint(null);
    setHoveredSeriesId(null);
  };

  const handleUpdateSeriesName = (id: string, name: string): void => {
    setSeriesList((prev) =>
      prev.map((series) => (series.id === id ? { ...series, name } : series))
    );
    setSelectedPresetIndex(null);
  };

  // Defer heavy nonlinear regression across rapid typing bursts so sidebar inputs stay responsive.
  const deferredSeriesList = useDeferredValue(seriesList);

  const seriesFitMap = useMemo((): _SeriesFitMapItem[] => {
    return deferredSeriesList.map((series): _SeriesFitMapItem => ({
      series,
      ..._computeSeriesFit(series, weightingMode),
    }));
  }, [deferredSeriesList, weightingMode]);

  const seriesErrorMap = useMemo((): Map<string, string> => {
    const map = new Map<string, string>();
    for (let i = 0; i < seriesFitMap.length; i++) {
      const item = seriesFitMap[i];
      if (item.error) {
        map.set(item.series.id, item.error);
      }
    }
    return map;
  }, [seriesFitMap]);

  const activeFitItem = useMemo((): _SeriesFitMapItem | undefined => {
    return (
      seriesFitMap.find((item) => item.series.id === activeSeries.id) ||
      seriesFitMap[0]
    );
  }, [seriesFitMap, activeSeries.id]);

  const resolvedActiveSeries = activeFitItem?.series ?? activeSeries;
  const activeResults = activeFitItem?.results ?? null;
  const activeQualityChecks = activeFitItem?.qualityChecks ?? [];
  const activeFitError = seriesErrorMap.get(resolvedActiveSeries.id) ?? null;

  const allFittedSeries = useMemo((): _SeriesFitMapItem[] => {
    return seriesFitMap.filter((item) => item.results !== null);
  }, [seriesFitMap]);

  const visibleFittedSeries = useMemo((): _SeriesFitMapItem[] => {
    return allFittedSeries.filter((item) => item.series.visible);
  }, [allFittedSeries]);

  const isActiveSeriesHidden = !resolvedActiveSeries.visible;

  // Keep ChartCard and ResultsPanel locked to the exact same visible curve.
  // If the active curve is hidden or unfitted, fall back to the first visible fitted series.
  const displayFitItem = useMemo((): _SeriesFitMapItem | undefined => {
    if (
      activeFitItem &&
      activeFitItem.series.visible &&
      activeFitItem.results !== null
    ) {
      return activeFitItem;
    }
    return visibleFittedSeries[0];
  }, [activeFitItem, visibleFittedSeries]);

  const displayResults = displayFitItem?.results ?? null;
  const displaySeries = displayFitItem?.series ?? resolvedActiveSeries;
  const highlightedSeriesId = displayFitItem
    ? displayFitItem.series.id
    : resolvedActiveSeries.id;

  const effectiveHoveredSeriesId = useMemo((): string | null => {
    if (!hoveredSeriesId) return null;
    return visibleFittedSeries.some((item) => item.series.id === hoveredSeriesId)
      ? hoveredSeriesId
      : null;
  }, [hoveredSeriesId, visibleFittedSeries]);

  const effectiveTableHoveredRowId =
    displaySeries.id === activeSeries.id ? tableHoveredRowId : null;

  const { xTicks, xDomain, breakStart, breakEnd } = useMemo(
    () =>
      computeGlobalLogXAxisLayout(
        visibleFittedSeries.map((item) => ({
          actualX: item.results!.fit.actualX,
          lodConc: item.results!.lodConc,
          lodCILow: item.results!.lodCI.low,
          lodCIHigh: item.results!.lodCI.high,
        }))
      ),
    [visibleFittedSeries]
  );

  const { yDomain, yTicks, yMajorTicks } = useMemo(
    () =>
      computeGlobalLinearYAxisLayout(
        visibleFittedSeries.map((item) => {
          const blankSignals = parseSignalNumbers(item.series.blankSignals);
          const fitY = item.results!.fit.actualY;
          const combinedY = new Array<number>(fitY.length + blankSignals.length);
          for (let i = 0; i < fitY.length; i++) {
            combinedY[i] = fitY[i];
          }
          for (let i = 0; i < blankSignals.length; i++) {
            combinedY[fitY.length + i] = blankSignals[i];
          }
          return {
            actualY: combinedY,
            lc: item.results!.lc,
            ld: item.results!.ld,
          };
        })
      ),
    [visibleFittedSeries]
  );

  const leftAxisData = useMemo((): Array<{ x: number; y: number }> => {
    if (
      visibleFittedSeries.length === 0 ||
      !Number.isFinite(xDomain[0]) ||
      !Number.isFinite(breakStart) ||
      !Number.isFinite(yDomain[0]) ||
      breakStart <= xDomain[0]
    ) {
      return [];
    }
    return [
      { x: xDomain[0], y: yDomain[0] },
      { x: breakStart, y: yDomain[0] },
    ];
  }, [visibleFittedSeries, xDomain, breakStart, yDomain]);

  const rightAxisData = useMemo((): Array<{ x: number; y: number }> => {
    if (
      visibleFittedSeries.length === 0 ||
      !Number.isFinite(breakEnd) ||
      !Number.isFinite(xDomain[1]) ||
      !Number.isFinite(yDomain[0]) ||
      xDomain[1] <= breakEnd
    ) {
      return [];
    }
    return [
      { x: breakEnd, y: yDomain[0] },
      { x: xDomain[1], y: yDomain[0] },
    ];
  }, [visibleFittedSeries, xDomain, breakEnd, yDomain]);

  const curveSeriesList = useMemo(
    (): MultiCurvePlotSeries[] =>
      _buildMultiCurvePlotSeries(
        visibleFittedSeries,
        xDomain,
        breakStart,
        breakEnd,
        highlightedSeriesId
      ),
    [visibleFittedSeries, xDomain, breakStart, breakEnd, highlightedSeriesId]
  );

  // Anchor Reference baseline and leaderboard across ALL validly fitted series (regardless of visibility)
  // so hiding Ref never promotes Sample 1 to Reference or omits Ref from CSV/Markdown reports.
  const leaderboardItems = useMemo((): SeriesLeaderboardItem[] => {
    const refItem =
      allFittedSeries.find(
        (item) =>
          Number.isFinite(item.results?.lodConc) && item.results!.lodConc > 0
      ) || allFittedSeries[0];
    const refLod =
      refItem && Number.isFinite(refItem.results?.lodConc)
        ? refItem.results!.lodConc
        : 0;

    return allFittedSeries.map((item): SeriesLeaderboardItem => {
      const series = item.series;
      const results = item.results!;
      const isRef = series.id === refItem?.series.id;
      const foldChangeVsRef = computeSensitivityFoldChange(
        results.lodConc,
        refLod,
        isRef
      );
      return {
        id: series.id,
        name: series.name,
        color: series.color,
        isActive: series.id === highlightedSeriesId,
        visible: series.visible,
        results,
        foldChangeVsRef,
      };
    });
  }, [allFittedSeries, highlightedSeriesId]);

  const updateRow = (
    id: string,
    field: "conc" | "signals",
    value: string
  ): void => {
    const targetId = activeSeriesIdRef.current;
    setSeriesList((prev) =>
      prev.map((series) => {
        if (series.id !== targetId) return series;
        return {
          ...series,
          standardRows: series.standardRows.map((row) =>
            row.id === id ? { ...row, [field]: value } : row
          ),
        };
      })
    );
    setSelectedPresetIndex(null);
  };

  const handleAddRow = (): void => {
    const targetId = activeSeriesIdRef.current;
    const newRow: StandardRow = {
      id: _createUniqueId("row"),
      conc: "",
      signals: "",
    };
    setSeriesList((prev) =>
      prev.map((series) =>
        series.id === targetId
          ? { ...series, standardRows: [...series.standardRows, newRow] }
          : series
      )
    );
    setSelectedPresetIndex(null);
  };

  const handleRemoveRow = (id: string): void => {
    const targetId = activeSeriesIdRef.current;
    setSeriesList((prev) =>
      prev.map((series) =>
        series.id === targetId
          ? {
              ...series,
              standardRows: series.standardRows.filter((row) => row.id !== id),
            }
          : series
      )
    );
    setSelectedPresetIndex(null);
    setTableHoveredRowId((current) => (current === id ? null : current));
  };

  const handleClearData = (): void => {
    const targetId = activeSeriesIdRef.current;
    const emptyRow: StandardRow = {
      id: _createUniqueId("row"),
      conc: "",
      signals: "",
    };
    setSeriesList((prev) =>
      prev.map((series) =>
        series.id === targetId
          ? {
              ...series,
              blankSignals: "",
              standardRows: [emptyRow],
            }
          : series
      )
    );
    setSelectedPresetIndex(null);
    setHoveredPoint(null);
    setTableHoveredRowId(null);
    setHoveredSeriesId(null);
  };

  const handleSelectPreset = (index: number): void => {
    if (index < 0 || index >= DEMO_PRESETS.length) return;
    const preset = DEMO_PRESETS[index];
    const clonedSeries = structuredClone(preset.series);
    setSeriesList(clonedSeries);
    activeSeriesIdRef.current = clonedSeries[0].id;
    setActiveSeriesId(clonedSeries[0].id);
    setPlotTitle(preset.plotTitle);
    setSelectedPresetIndex(index);
    setHoveredPoint(null);
    setTableHoveredRowId(null);
    setHoveredSeriesId(null);
  };

  const applyParsedCSVResult = useCallback(
    (
      parsed: ParsedCSVResult,
      targetSeriesId: string,
      source: "file" | "paste" = "file",
      extraNotice?: string
    ): void => {
      const rawSeries: SingleSeriesParseResult[] =
        Array.isArray(parsed.series) && parsed.series.length > 0
          ? parsed.series
          : parsed.blankSignals || (parsed.standards && parsed.standards.length > 0)
            ? [
                {
                  seriesName: parsed.seriesName,
                  fitMethod: parsed.fitMethod,
                  blankSignals: parsed.blankSignals ?? "",
                  standardRows: parsed.standards ?? [],
                },
              ]
            : [];

      const nonEmpty = rawSeries
        .map((item) => ({
          ...item,
          blankSignals: item.blankSignals?.trim() ?? "",
          standardRows: item.standardRows ?? item.standards ?? [],
        }))
        .filter(
          (item) => item.blankSignals.length > 0 || item.standardRows.length > 0
        );

      if (nonEmpty.length === 0) {
        showToast(
          source === "paste"
            ? "Could not find any valid concentration-signal data in the pasted text."
            : "Could not find any valid concentration-signal data in the uploaded file.",
          "warning"
        );
        return;
      }

      let wasSeriesCapped = false;
      let wasRowsCapped = false;
      const cappedSeries =
        nonEmpty.length > _MAX_IMPORT_SERIES
          ? ((wasSeriesCapped = true), nonEmpty.slice(0, _MAX_IMPORT_SERIES))
          : nonEmpty;

      const normalizedSeries = cappedSeries.map((item) => {
        if (item.standardRows.length > _MAX_IMPORT_ROWS_PER_SERIES) {
          wasRowsCapped = true;
          return {
            ...item,
            standardRows: item.standardRows.slice(
              0,
              _MAX_IMPORT_ROWS_PER_SERIES
            ),
          };
        }
        return item;
      });

      if (
        (parsed.isMultiSeries && normalizedSeries.length > 1) ||
        normalizedSeries.length >= 2
      ) {
        const importedSeries: AssaySeries[] = normalizedSeries.map(
          (item, idx): AssaySeries => ({
            id: _createUniqueId("series"),
            name: item.seriesName?.trim() || `Series ${idx + 1}`,
            color: SERIES_COLORS[idx % SERIES_COLORS.length],
            visible: true,
            fitMethod: item.fitMethod ?? "auto",
            blankSignals: item.blankSignals,
            standardRows:
              item.standardRows.length > 0
                ? item.standardRows.map(
                    (row): StandardRow => ({
                      id: row.id || _createUniqueId("row"),
                      conc: row.conc,
                      signals: row.signals,
                    })
                  )
                : [{ id: _createUniqueId("row"), conc: "", signals: "" }],
          })
        );

        setSeriesList(importedSeries);
        activeSeriesIdRef.current = importedSeries[0].id;
        setActiveSeriesId(importedSeries[0].id);
        setSelectedPresetIndex(null);
        setHoveredPoint(null);
        setHoveredSeriesId(null);
        setTableHoveredRowId(null);

        const formatName =
          parsed.detectedFormat &&
          Object.hasOwn(_MULTI_SERIES_FORMAT_LABELS, parsed.detectedFormat)
            ? _MULTI_SERIES_FORMAT_LABELS[parsed.detectedFormat]
            : null;
        const formatSuffix = formatName ? ` (${formatName} format)` : "";
        const missingBlanksCount = importedSeries.filter(
          (s) => parseSignalNumbers(s.blankSignals).length === 0
        ).length;

        const notices: string[] = [];
        if (wasSeriesCapped) {
          notices.push(`capped at ${_MAX_IMPORT_SERIES} curves`);
        }
        if (wasRowsCapped) {
          notices.push(`rows capped at ${_MAX_IMPORT_ROWS_PER_SERIES}/curve`);
        }
        if (missingBlanksCount > 0) {
          notices.push(
            `${missingBlanksCount} ${missingBlanksCount === 1 ? "curve is" : "curves are"} missing blank replicates`
          );
        }
        if (extraNotice) {
          notices.push(extraNotice);
        }

        const verb = source === "paste" ? "Pasted" : "Imported";
        const baseMessage = `${verb} ${importedSeries.length} curves${formatSuffix}.`;
        showToast(
          notices.length > 0
            ? `${baseMessage} Note: ${notices.join("; ")}.`
            : baseMessage,
          notices.length > 0 ? "warning" : "info"
        );
        return;
      }

      // Single-series atomic update: always replace BOTH blankSignals and standardRows
      // so stale blanks from the previous curve never contaminate a new dataset.
      const single = normalizedSeries[0];
      const nextBlankSignals = single.blankSignals;
      const nextStandardRows: StandardRow[] =
        single.standardRows.length > 0
          ? single.standardRows.map(
              (row): StandardRow => ({
                id: row.id || _createUniqueId("row"),
                conc: row.conc,
                signals: row.signals,
              })
            )
          : [{ id: _createUniqueId("row"), conc: "", signals: "" }];
      const explicitName = single.seriesName?.trim() || "";
      const explicitFitMethod = single.fitMethod;

      setSeriesList((prev) => {
        const resolvedTargetId = prev.some((s) => s.id === targetSeriesId)
          ? targetSeriesId
          : prev[0]?.id;
        return prev.map((series) => {
          if (series.id !== resolvedTargetId) return series;
          return {
            ...series,
            ...(explicitName ? { name: explicitName } : {}),
            ...(explicitFitMethod ? { fitMethod: explicitFitMethod } : {}),
            blankSignals: nextBlankSignals,
            standardRows: nextStandardRows,
          };
        });
      });
      setSelectedPresetIndex(null);
      setHoveredPoint(null);
      setHoveredSeriesId(null);
      setTableHoveredRowId(null);

      const blankCount = parseSignalNumbers(nextBlankSignals).length;
      const standardRowCount = single.standardRows.length;
      const verb = source === "paste" ? "Pasted" : "Imported";
      const notices: string[] = [];

      if (blankCount === 0 && standardRowCount > 0) {
        notices.push(
          `previous blanks cleared — add at least ${_MIN_REQUIRED_BLANKS} blank replicates to compute LOD`
        );
      } else if (blankCount > 0 && standardRowCount === 0) {
        notices.push(
          `no standard rows found — add at least ${_MIN_REQUIRED_STANDARDS} distinct standards`
        );
      }
      if (wasRowsCapped) {
        notices.push(`rows capped at ${_MAX_IMPORT_ROWS_PER_SERIES}`);
      }
      if (extraNotice) {
        notices.push(extraNotice);
      }

      const targetLabel = explicitName ? `"${explicitName}"` : "current curve";
      const baseMessage =
        standardRowCount > 0
          ? `${verb} ${standardRowCount} standard ${standardRowCount === 1 ? "row" : "rows"} into ${targetLabel}.`
          : `${verb} blank replicates into ${targetLabel}.`;
      showToast(
        notices.length > 0
          ? `${baseMessage} Note: ${notices.join("; ")}.`
          : baseMessage,
        notices.length > 0 ? "warning" : "info"
      );
    },
    [showToast]
  );

  const handlePasteParsedData = useCallback(
    (parsed: ParsedCSVResult): void => {
      applyParsedCSVResult(parsed, activeSeriesIdRef.current, "paste");
    },
    [applyParsedCSVResult]
  );

  const handleProcessFile = (file: File, extraNotice?: string): void => {
    const ext = _getFileExtension(file.name);
    if (_EXCEL_BINARY_EXTENSIONS.has(ext)) {
      showToast(
        `Excel binary files (${ext}) cannot be imported directly — please copy-paste cells or save as CSV/TSV.`,
        "error"
      );
      return;
    }
    if (_BINARY_FILE_EXTENSIONS.has(ext)) {
      showToast(
        `Binary files (${ext}) are not supported — please upload a plain-text CSV, TSV, or TXT file.`,
        "error"
      );
      return;
    }
    if (file.size === 0) {
      showToast(
        `The file "${file.name}" is empty (0 bytes).`,
        "warning"
      );
      return;
    }
    if (file.size > _MAX_IMPORT_BYTES) {
      const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
      showToast(
        `File "${file.name}" is too large (${sizeMb} MB). Maximum supported size is 10 MB.`,
        "error"
      );
      return;
    }

    const reader = new FileReader();
    reader.onerror = (): void => {
      showToast(
        `Failed to read "${file.name}". Please check file permissions and try again.`,
        "error"
      );
    };
    reader.onload = (event: ProgressEvent<FileReader>): void => {
      const text = event.target?.result;
      if (typeof text !== "string" || !text.trim()) {
        showToast(
          `The file "${file.name}" contains no readable text data.`,
          "warning"
        );
        return;
      }
      if (text.includes("\0")) {
        showToast(
          `Binary content detected in "${file.name}" — please upload a plain-text CSV or TSV file.`,
          "error"
        );
        return;
      }
      try {
        const parsed = parseCSVData(text);
        applyParsedCSVResult(
          parsed,
          activeSeriesIdRef.current,
          "file",
          extraNotice
        );
      } catch (err: unknown) {
        const reason =
          err instanceof Error && err.message
            ? err.message
            : "unexpected parser error";
        showToast(
          `Failed to parse "${file.name}": ${reason}.`,
          "error"
        );
      }
    };
    reader.readAsText(file);
  };

  const handleImportCSV = (
    event: React.ChangeEvent<HTMLInputElement>
  ): void => {
    const file = event.target.files?.[0];
    if (!file) return;
    handleProcessFile(file);
    event.target.value = "";
  };

  const handleDragEnter = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!_hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragCounterRef.current += 1;
    setIsDraggingFile(true);
  };

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!_hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
  };

  const handleDragLeave = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!_hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragCounterRef.current -= 1;
    if (dragCounterRef.current <= 0) {
      dragCounterRef.current = 0;
      setIsDraggingFile(false);
    }
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>): void => {
    if (!_hasDraggedFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragCounterRef.current = 0;
    setIsDraggingFile(false);

    const files = Array.from(event.dataTransfer.files ?? []);
    if (files.length === 0) return;

    if (files.length === 1) {
      handleProcessFile(files[0]);
      return;
    }

    const selectedFile =
      files.find((f) =>
        _PREFERRED_TEXT_EXTENSIONS.has(_getFileExtension(f.name))
      ) ??
      files.find(
        (f) => !_BINARY_FILE_EXTENSIONS.has(_getFileExtension(f.name))
      ) ??
      files[0];

    handleProcessFile(
      selectedFile,
      `${files.length} files dropped — imported "${selectedFile.name}" only`
    );
  };

  const handleExportCSV = (): void => {
    if (!displayResults) return;
    const csvContent = buildMultiCurveCSVReport(
      seriesList,
      leaderboardItems,
      APP_VERSION
    );
    const dateStamp = new Date().toISOString().slice(0, 10);
    downloadTextFile(
      csvContent,
      `bioassay_multi_curve_report_v${APP_VERSION}_${dateStamp}.csv`
    );
  };

  const handleDownloadTemplate = (): void => {
    const templateContent = buildMultiCurveTemplateCSV();
    downloadTextFile(templateContent, "bioassay_multi_curve_template.csv");
  };

  const handleCopyMetrics = async (): Promise<void> => {
    if (!displayResults) return;
    const concentrationUnit = extractUnitFromAxisLabel(xAxisLabel);
    const report = buildMarkdownAuditReport(
      displaySeries,
      displayResults,
      leaderboardItems,
      APP_VERSION,
      undefined,
      concentrationUnit
    );
    const copied = await _copyTextToClipboard(report);
    if (copied) {
      setCopyStatusMessage("Copied Markdown report!");
      showToast(
        "Comparative Multi-Curve Report copied to clipboard as Markdown.",
        "info"
      );
    } else {
      setCopyStatusMessage("Copy failed — clipboard unavailable.");
      showToast(
        "Could not copy to clipboard. Check browser permissions or use Export CSV.",
        "error"
      );
    }
  };

  const handleSetDisplayFitMethod = (method: FitMethod): void => {
    const targetId = displaySeries.id;
    setSeriesList((prev) =>
      prev.map((series) =>
        series.id === targetId ? { ...series, fitMethod: method } : series
      )
    );
  };

  const resolvedActiveLabel =
    resolvedActiveSeries.name.trim() || "Untitled Curve";

  return (
    <div
      className="app-wrapper"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDraggingFile && (
        <div className="drag-drop-overlay">
          <div className="drag-drop-modal">
            <span style={{ fontSize: "3rem" }}>📂</span>
            <h2 style={{ margin: "0.5rem 0", color: "var(--text)" }}>
              Drop CSV / TSV File Here
            </h2>
            <p
              style={{ margin: 0, color: "var(--subtext1)", fontSize: "0.9rem" }}
            >
              Instant multi-curve & replicate data import
            </p>
          </div>
        </div>
      )}
      {toast && (
        <div
          className={`app-toast${
            toast.variant === "error"
              ? " app-toast-error"
              : toast.variant === "warning"
                ? " app-toast-warning"
                : ""
          }`}
          role={toast.variant === "error" ? "alert" : "status"}
          aria-live={toast.variant === "error" ? "assertive" : "polite"}
        >
          <span>{toast.message}</span>
          <button
            type="button"
            onClick={(): void => setToast(null)}
            aria-label="Dismiss notification"
            style={{
              background: "transparent",
              border: "none",
              color: "inherit",
              cursor: "pointer",
              padding: "0 2px",
              fontSize: "1.05rem",
              lineHeight: 1,
              opacity: 0.75,
              flexShrink: 0,
            }}
          >
            ×
          </button>
        </div>
      )}
      <Header
        theme={theme}
        toggleTheme={toggleTheme}
        handleClearData={handleClearData}
        presets={DEMO_PRESETS}
        selectedPresetIndex={selectedPresetIndex}
        onSelectPreset={handleSelectPreset}
        handleImportCSV={handleImportCSV}
        handleDownloadTemplate={handleDownloadTemplate}
      />
      <main className="main-container">
        <button
          type="button"
          className={`sidebar-toggle-btn ${isSidebarCollapsed ? "collapsed" : ""}`}
          onClick={(): void => setIsSidebarCollapsed((prev) => !prev)}
          title={isSidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-label={
            isSidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"
          }
          aria-expanded={!isSidebarCollapsed}
        >
          <svg
            className="sidebar-toggle-icon"
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <polyline points="15 18 9 12 15 6" />
          </svg>
        </button>
        <Sidebar
          isCollapsed={isSidebarCollapsed}
          seriesList={seriesList}
          activeSeriesId={activeSeries.id}
          setActiveSeriesId={handleSelectSeries}
          onAddSeries={handleAddSeries}
          onRemoveSeries={handleRemoveSeries}
          onToggleSeriesVisibility={handleToggleSeriesVisibility}
          onUpdateSeriesName={handleUpdateSeriesName}
          plotTitle={plotTitle}
          setPlotTitle={setPlotTitle}
          xAxisLabel={xAxisLabel}
          setXAxisLabel={setXAxisLabel}
          yAxisLabel={yAxisLabel}
          setYAxisLabel={setYAxisLabel}
          blankSignals={activeSeries.blankSignals}
          setBlankSignals={handleSetBlankSignals}
          standardRows={activeSeries.standardRows}
          setStandardRows={handleSetStandardRows}
          updateRow={updateRow}
          onAddRow={handleAddRow}
          onRemoveRow={handleRemoveRow}
          hoveredPoint={hoveredPoint}
          setTableHoveredRowId={setTableHoveredRowId}
          results={activeResults}
          qualityChecks={activeQualityChecks}
          onPasteParsedData={handlePasteParsedData}
          weightingMode={weightingMode}
          setWeightingMode={setWeightingMode}
          fitError={activeFitError}
        />
        <section className="content-area">
          {visibleFittedSeries.length > 0 && displayResults ? (
            <div className="dashboard-grid">
              <ChartCard
                plotTitle={plotTitle}
                activeResults={displayResults}
                activeSeriesName={displaySeries.name}
                curveSeriesList={curveSeriesList}
                xAxisLabel={xAxisLabel}
                yAxisLabel={yAxisLabel}
                breakStart={breakStart}
                breakEnd={breakEnd}
                xTicks={xTicks}
                xDomain={xDomain}
                yDomain={yDomain}
                yTicks={yTicks}
                yMajorTicks={yMajorTicks}
                leftAxisData={leftAxisData}
                rightAxisData={rightAxisData}
                hoveredPoint={hoveredPoint}
                setHoveredPoint={setHoveredPoint}
                tableHoveredRowId={effectiveTableHoveredRowId}
                hoveredSeriesId={effectiveHoveredSeriesId}
                setHoveredSeriesId={setHoveredSeriesId}
                onSelectSeries={handleSelectSeries}
              />
              <ResultsPanel
                activeSeries={displaySeries}
                activeResults={displayResults}
                pendingSeriesName={
                  !activeResults &&
                  !isActiveSeriesHidden &&
                  seriesList.length > 1
                    ? resolvedActiveLabel
                    : undefined
                }
                hiddenActiveSeriesName={
                  isActiveSeriesHidden ? resolvedActiveLabel : undefined
                }
                isActiveSeriesHidden={isActiveSeriesHidden}
                onShowSeries={handleShowSeries}
                copyStatusMessage={copyStatusMessage}
                leaderboardItems={leaderboardItems}
                onSelectSeries={handleSelectSeries}
                xAxisLabel={xAxisLabel}
                fitMethod={displaySeries.fitMethod}
                setFitMethod={handleSetDisplayFitMethod}
                handleCopyMetrics={handleCopyMetrics}
                handleExportCSV={handleExportCSV}
              />
            </div>
          ) : seriesList.length > 0 && allFittedSeries.length > 0 ? (
            <div className="empty-prompt">
              <h3>All curves are currently hidden</h3>
              <p>
                {allFittedSeries.length === 1
                  ? "1 fitted curve is hidden from the chart."
                  : `${allFittedSeries.length} fitted curves are hidden from the chart.`}{" "}
                Toggle curve visibility in the sidebar or restore all curves
                below.
              </p>
              <button
                type="button"
                className="action-btn-pill"
                onClick={handleShowAllSeries}
              >
                Show All Curves
              </button>
            </div>
          ) : (
            <div className="empty-prompt">
              <h3>Insufficient Data to Fit Calibration Curve</h3>
              <p>
                Please provide at least {_MIN_REQUIRED_BLANKS} blank replicates
                and {_MIN_REQUIRED_STANDARDS} distinct positive concentration
                standards to calculate the Limit of Detection (LOD).
              </p>
              {activeFitError && <p>{activeFitError}</p>}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

export default App;
