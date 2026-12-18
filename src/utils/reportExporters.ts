import { APP_VERSION, type AssaySeries } from "../constants";
import { type AdvancedLoDResult } from "./calculations";
import {
  formatAdaptiveNumber,
  formatCIRange,
  formatParameterValue,
  formatScientificUnicode,
  parseReplicateTokens,
  type ReplicateToken,
} from "./formatters";

/** Fallback width (in pixels) when exporting an SVG whose bounding rect and attributes have no positive width. */
const _DEFAULT_EXPORT_WIDTH_PX = 800;

/** Fallback height (in pixels) when exporting an SVG whose bounding rect and attributes have no positive height. */
const _DEFAULT_EXPORT_HEIGHT_PX = 500;

/** Fallback canvas background color when the `--base` CSS custom property is unavailable. */
const _DEFAULT_EXPORT_BG_COLOR = "#141824";

/** Fallback primary text color for exported SVG titles. */
const _DEFAULT_EXPORT_TEXT_COLOR = "#f8fafc";

/** Fallback secondary text color for exported SVG legend labels. */
const _DEFAULT_EXPORT_SUBTEXT_COLOR = "#cbd5e1";

/** Fallback border color for the exported SVG header divider. */
const _DEFAULT_EXPORT_BORDER_COLOR = "rgba(255, 255, 255, 0.08)";

/** Target print-grade resolution (dots per inch) for raster PNG exports. */
const _PNG_EXPORT_DPI = 300;

/** Standard CSS pixel reference resolution (dots per inch). */
const _STANDARD_SCREEN_DPI = 96;

/** Delay before revoking Blob object URLs so browsers can finish initiating file downloads. */
const _OBJECT_URL_REVOKE_DELAY_MS = 1000;

/** Fractional digits used for exponential LOD/CI values in CSV audit reports. */
const _CSV_EXPONENTIAL_DIGITS = 6;

/** Decimal places used for R² metrics in CSV audit reports. */
const _CSV_R2_DECIMALS = 6;

/** Decimal places used for AICc metrics in CSV and Markdown audit reports. */
const _CSV_AICC_DECIMALS = 2;

/** Significant digits used for LOD and CI columns in the Markdown leaderboard table. */
const _MARKDOWN_LEADERBOARD_LOD_PRECISION = 3;

/** Decimal places used for R² in the Markdown leaderboard table. */
const _MARKDOWN_LEADERBOARD_R2_DECIMALS = 4;

/** Significant digits used for the active curve's LOD and CI in Markdown reports. */
const _MARKDOWN_ACTIVE_LOD_PRECISION = 4;

/** Decimal places used for the active curve's R² in Markdown reports. */
const _MARKDOWN_ACTIVE_R2_DECIMALS = 5;

/** Decimal places used for fixed-point statistical limits and fitted parameters in Markdown reports. */
const _MARKDOWN_PARAM_DECIMALS = 4;

/** Font stack embedded into exported standalone SVG chart files. */
const _CHART_EXPORT_FONT_FAMILY =
  "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/** System font stack used for SVG-as-`<img>` PNG rasterization where external webfonts are blocked. */
const _PNG_EXPORT_FONT_FAMILY =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

const _SVG_NAMESPACE = "http://www.w3.org/2000/svg";

const _STRICT_SIGNED_FINITE_NUMBER_REGEX =
  /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const _CSV_FORMULA_START_REGEX = /^[=+\-@\t\r]/;
const _NEGATIVE_ZERO_STRING_REGEX = /^-0(?:\.0+)?$/;
const _CSS_VAR_NAME_REGEX = /^--[\w-]+$/;
const _RGBA_COMMA_REGEX =
  /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d*(?:\.\d+)?%?)\s*\)$/i;
const _RGBA_SPACE_REGEX =
  /^rgba?\(\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s*\/\s*(\d*(?:\.\d+)?%?)\s*\)$/i;

const _SVG_PRESENTATION_COLOR_ATTRS: readonly string[] = [
  "fill",
  "stroke",
  "color",
  "stop-color",
  "flood-color",
  "lighting-color",
];

const _COLOR_ATTR_TO_OPACITY_ATTR: Readonly<Record<string, string>> = {
  fill: "fill-opacity",
  stroke: "stroke-opacity",
  "stop-color": "stop-opacity",
  "flood-color": "flood-opacity",
};

/** Fallback dark theme CSS custom properties matching `src/App.css`. */
const _FALLBACK_DARK_THEME_VARS: Readonly<Record<string, string>> = {
  "--blue": "#4f46e5",
  "--indigo": "#6366f1",
  "--primary": "#6366f1",
  "--sapphire": "#3b82f6",
  "--sky": "#38bdf8",
  "--teal": "#0d9488",
  "--green": "#10b981",
  "--yellow": "#f59e0b",
  "--amber": "#f59e0b",
  "--peach": "#f97316",
  "--red": "#f43f5e",
  "--pink": "#ec4899",
  "--mauve": "#8b5cf6",
  "--lavender": "#a78bfa",
  "--rosewater": "#d97706",
  "--flamingo": "#f472b6",
  "--maroon": "#e11d48",
  "--crust": "#090b10",
  "--mantle": "#0f121b",
  "--base": "#141824",
  "--surface0": "#1a2030",
  "--surface1": "#232b40",
  "--surface2": "#2f3a56",
  "--overlay0": "#4a5676",
  "--overlay1": "#68779d",
  "--overlay2": "#8f9fc5",
  "--subtext0": "#94a3b8",
  "--subtext1": "#cbd5e1",
  "--text": "#f8fafc",
  "--border-subtle": "rgba(255, 255, 255, 0.08)",
  "--border-hover": "rgba(255, 255, 255, 0.16)",
  "--border-active": "rgba(99, 102, 241, 0.5)",
  "--card-bg": "rgba(20, 24, 36, 0.85)",
  "--card-glass": "rgba(26, 32, 48, 0.75)",
  "--radius-xs": "8px",
  "--radius-sm": "12px",
  "--radius-md": "16px",
  "--radius-lg": "20px",
  "--radius-xl": "24px",
  "--radius-pill": "9999px",
};

/** Fallback light theme CSS custom properties matching `src/App.css`. */
const _FALLBACK_LIGHT_THEME_VARS: Readonly<Record<string, string>> = {
  ..._FALLBACK_DARK_THEME_VARS,
  "--crust": "#eef2f7",
  "--mantle": "#f5f8fc",
  "--base": "#ffffff",
  "--surface0": "#f8fafc",
  "--surface1": "#eef2f7",
  "--surface2": "#e0e7f1",
  "--overlay0": "#cbd5e1",
  "--overlay1": "#94a3b8",
  "--overlay2": "#64748b",
  "--subtext0": "#64748b",
  "--subtext1": "#334155",
  "--text": "#0f172a",
  "--border-subtle": "rgba(15, 23, 42, 0.08)",
  "--border-hover": "rgba(15, 23, 42, 0.16)",
  "--border-active": "rgba(79, 70, 229, 0.5)",
  "--card-bg": "rgba(255, 255, 255, 0.95)",
  "--card-glass": "rgba(255, 255, 255, 0.85)",
};

/**
 * Represents a single curve entry in the comparative sensitivity leaderboard.
 */
export interface SeriesLeaderboardEntry {
  id: string;
  name: string;
  color: string;
  isActive: boolean;
  visible?: boolean;
  results: AdvancedLoDResult;
  foldChangeVsRef: string;
}

/**
 * Supported sort columns for the multi-curve sensitivity leaderboard.
 */
export type LeaderboardSortField = "name" | "model" | "lod" | "r2" | "fold";

/**
 * Legend swatch entry rendered into exported standalone SVG/PNG charts.
 */
export interface ChartExportLegendItem {
  label: string;
  color: string;
  kind?: "curve" | "scatter" | "ci" | "lc" | "ld" | "lod";
}

/**
 * Optional title and legend metadata injected into exported standalone SVG/PNG charts.
 */
export interface ChartExportMetadata {
  title?: string;
  legendItems?: readonly ChartExportLegendItem[];
}

/**
 * Checks whether a trimmed string represents a valid finite number (including signed/scientific notation).
 */
function _isValidFiniteNumericString(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || !_STRICT_SIGNED_FINITE_NUMBER_REGEX.test(trimmed)) {
    return false;
  }
  return Number.isFinite(Number(trimmed));
}

/**
 * Escapes a single CSV cell per RFC 4180 while neutralizing spreadsheet formula injection (CWE-1236).
 * Valid signed finite numbers (e.g., `-1.23e-4`) are preserved without a leading apostrophe.
 */
function _escapeCsvCell(value: string): string {
  let sanitized = value;
  const trimmedStart = sanitized.trimStart();
  if (
    (_CSV_FORMULA_START_REGEX.test(sanitized) || _CSV_FORMULA_START_REGEX.test(trimmedStart)) &&
    !_isValidFiniteNumericString(sanitized)
  ) {
    sanitized = `'${sanitized}`;
  }
  if (/[",\r\n]/.test(sanitized)) {
    return `"${sanitized.replaceAll('"', '""')}"`;
  }
  return sanitized;
}

/**
 * Strips CR/LF newlines from `# ...` CSV comment header values and applies a fallback when empty.
 */
function _sanitizeCommentValue(raw: string, fallback: string): string {
  const cleaned = raw.replace(/\r\n|\r|\n/g, " ").trim();
  return cleaned || fallback;
}

/**
 * Formats a numeric value in exponential notation for CSV export, returning `"N/A"` for non-finite values.
 */
function _formatCsvExponential(value: number, digits: number = _CSV_EXPONENTIAL_DIGITS): string {
  if (!Number.isFinite(value)) {
    return "N/A";
  }
  const normalized = Object.is(value, -0) ? 0 : value;
  return normalized.toExponential(digits);
}

/**
 * Formats a numeric value in fixed-point notation for CSV export, returning `"N/A"` for non-finite values.
 */
function _formatCsvFixed(value: number, decimals: number): string {
  if (!Number.isFinite(value)) {
    return "N/A";
  }
  const formatted = value.toFixed(decimals);
  return _NEGATIVE_ZERO_STRING_REGEX.test(formatted) ? formatted.slice(1) : formatted;
}

/**
 * Extracts normalized, clean finite numeric signal strings from raw replicate input
 * (stripping semicolons, tabs, and non-numeric tokens for corruption-free CSV round-trips).
 */
function _extractCleanSignalTokens(rawSignals: string): string[] {
  return parseReplicateTokens(rawSignals)
    .filter(
      (token): token is ReplicateToken & { numericValue: number } =>
        token.isReplicate && typeof token.numericValue === "number" && Number.isFinite(token.numericValue)
    )
    .map((token) => {
      const normalized = _NEGATIVE_ZERO_STRING_REGEX.test(token.text)
        ? token.text.slice(1)
        : token.text;
      return normalized;
    });
}

/**
 * Escapes Markdown table and inline formatting characters (`\`, `|`, `*`, `_`, `` ` ``, `<`, `>`, `[`, `]`)
 * and collapses newlines so user-supplied names cannot break tables or inject headings/HTML.
 */
function _escapeMarkdownCell(value: string): string {
  return value
    .replace(/\r\n|\r|\n/g, " ")
    .replace(/([\\|*_`<>[\]])/g, "\\$1");
}

/**
 * Returns a new array of leaderboard items sorted by the specified column and direction.
 * Invalid/non-finite entries (or `<= 0` for `lod`/`fold`) are ALWAYS pinned to the bottom
 * regardless of `isAscending`, and two invalid entries compare equal (`0`) to guarantee
 * strict comparator transitivity.
 *
 * For `"fold"` (relative sensitivity vs Ref), higher sensitivity corresponds to lower LOD (`1 / lod`),
 * so `isAscending = true` orders lowest sensitivity first and `isAscending = false` orders highest
 * sensitivity (lowest LOD) first.
 *
 * @param items - Readonly array of leaderboard entries to sort.
 * @param sortField - Column to sort by, or `null` to preserve input order.
 * @param isAscending - Whether to sort in ascending (`true`) or descending (`false`) order.
 * @returns Newly allocated sorted array of leaderboard entries.
 */
export function sortLeaderboardItems<T extends SeriesLeaderboardEntry>(
  items: readonly T[],
  sortField: LeaderboardSortField | null,
  isAscending: boolean
): T[] {
  if (!sortField) return [...items];

  return [...items].sort((a, b) => {
    if (sortField === "name") {
      const cmp = a.name.localeCompare(b.name);
      return isAscending ? cmp : -cmp;
    }

    if (sortField === "model") {
      const cmp = a.results.fit.method.localeCompare(b.results.fit.method);
      return isAscending ? cmp : -cmp;
    }

    if (sortField === "lod" || sortField === "fold") {
      const aValid = Number.isFinite(a.results.lodConc) && a.results.lodConc > 0;
      const bValid = Number.isFinite(b.results.lodConc) && b.results.lodConc > 0;
      if (!aValid && !bValid) return 0;
      if (!aValid) return 1;
      if (!bValid) return -1;

      const aLod = a.results.lodConc;
      const bLod = b.results.lodConc;
      // For "lod": ascending = smaller LOD first.
      // For "fold" (sensitivity = 1 / LOD): ascending = smaller sensitivity (larger LOD) first.
      const cmp =
        sortField === "lod"
          ? aLod < bLod
            ? -1
            : aLod > bLod
              ? 1
              : 0
          : aLod > bLod
            ? -1
            : aLod < bLod
              ? 1
              : 0;
      return isAscending ? cmp : -cmp;
    }

    if (sortField === "r2") {
      const aValid = Number.isFinite(a.results.fit.metrics.r2);
      const bValid = Number.isFinite(b.results.fit.metrics.r2);
      if (!aValid && !bValid) return 0;
      if (!aValid) return 1;
      if (!bValid) return -1;

      const aR2 = a.results.fit.metrics.r2;
      const bR2 = b.results.fit.metrics.r2;
      const cmp = aR2 < bR2 ? -1 : aR2 > bR2 ? 1 : 0;
      return isAscending ? cmp : -cmp;
    }

    return 0;
  });
}

/**
 * Builds the complete multi-curve CSV audit report containing metadata, comparative
 * leaderboard metrics (when multiple curves are present), and normalized raw replicate data per series.
 *
 * @param seriesList - List of all assay curve series in the workspace.
 * @param leaderboardItems - Comparative sensitivity leaderboard entries.
 * @param appVersion - Application semantic version string (defaults to `APP_VERSION`).
 * @returns Formatted CSV string ready for file export.
 */
export function buildMultiCurveCSVReport(
  seriesList: readonly AssaySeries[],
  leaderboardItems: readonly SeriesLeaderboardEntry[],
  appVersion: string = APP_VERSION
): string {
  const safeVersion = _sanitizeCommentValue(appVersion, APP_VERSION);
  const seriesNameById = new Map<string, string>();
  seriesList.forEach((s, index) => {
    seriesNameById.set(s.id, _sanitizeCommentValue(s.name, `Untitled Series ${index + 1}`));
  });

  const csvRows: string[] = [];
  csvRows.push("# ===================================================");
  csvRows.push(`# BIOASSAY LOD FITTER - MULTI-CURVE AUDIT REPORT (v${safeVersion})`);
  csvRows.push("# ===================================================");
  csvRows.push(`App Version,${_escapeCsvCell(`v${safeVersion}`)}`);
  csvRows.push(`Total Curves,${seriesList.length}`);
  csvRows.push("");

  if (leaderboardItems.length > 1) {
    csvRows.push("# ===================================================");
    csvRows.push("# COMPARATIVE SENSITIVITY LEADERBOARD");
    csvRows.push("# ===================================================");
    csvRows.push(
      "Curve Name,Fitted Model,LOD (Conc),LOD 95% CI Low,LOD 95% CI High,R2,AICc,Sensitivity vs Ref"
    );
    leaderboardItems.forEach((item, index) => {
      const displayName =
        item.name.trim() ||
        seriesNameById.get(item.id) ||
        `Untitled Series ${index + 1}`;
      const hasValidCI =
        Number.isFinite(item.results.lodCI.low) && Number.isFinite(item.results.lodCI.high);
      const ciLowStr = hasValidCI ? _formatCsvExponential(item.results.lodCI.low) : "N/A";
      const ciHighStr = hasValidCI ? _formatCsvExponential(item.results.lodCI.high) : "N/A";

      csvRows.push(
        [
          _escapeCsvCell(displayName),
          _escapeCsvCell(item.results.fit.method.toUpperCase()),
          _formatCsvExponential(item.results.lodConc),
          ciLowStr,
          ciHighStr,
          _formatCsvFixed(item.results.fit.metrics.r2, _CSV_R2_DECIMALS),
          _formatCsvFixed(item.results.fit.metrics.aicc, _CSV_AICC_DECIMALS),
          _escapeCsvCell(item.foldChangeVsRef),
        ].join(",")
      );
    });
    csvRows.push("");
  }

  seriesList.forEach((s, index) => {
    const safeSeriesName =
      seriesNameById.get(s.id) ?? _sanitizeCommentValue(s.name, `Untitled Series ${index + 1}`);
    const safeFitMethod = _sanitizeCommentValue(String(s.fitMethod ?? "auto"), "auto");

    const cleanBlanks = _extractCleanSignalTokens(s.blankSignals);
    const cleanStandards: Array<{ conc: string; signals: string[] }> = [];
    for (const row of s.standardRows) {
      const concTrimmed = row.conc.trim();
      if (!_isValidFiniteNumericString(concTrimmed)) {
        continue;
      }
      const parsedConc = Number(concTrimmed);
      if (parsedConc < 0) {
        continue;
      }
      const signals = _extractCleanSignalTokens(row.signals);
      if (signals.length === 0) {
        continue;
      }
      const normalizedConc = parsedConc === 0 ? "0" : concTrimmed;
      cleanStandards.push({ conc: normalizedConc, signals });
    }

    let maxReps = cleanBlanks.length;
    for (const row of cleanStandards) {
      if (row.signals.length > maxReps) {
        maxReps = row.signals.length;
      }
    }

    const headerCols =
      maxReps > 0
        ? ["Concentration", ...Array.from({ length: maxReps }, (_, i) => `Rep${i + 1}`)]
        : ["Concentration", "Signals"];

    csvRows.push("# ===================================================");
    csvRows.push(`# SERIES: ${safeSeriesName}`);
    csvRows.push(`# FitMethod: ${safeFitMethod}`);
    csvRows.push("# ===================================================");
    csvRows.push(headerCols.join(","));
    if (cleanBlanks.length > 0) {
      csvRows.push(["0", ...cleanBlanks].join(","));
    }
    for (const row of cleanStandards) {
      csvRows.push([row.conc, ...row.signals].join(","));
    }
    csvRows.push("");
  });

  return csvRows.join("\n");
}

/**
 * Builds a multi-curve CSV import template demonstrating the commented `# Series:` header format.
 *
 * @returns Multi-curve template CSV string.
 */
export function buildMultiCurveTemplateCSV(): string {
  const csvRows = [
    "# ===================================================",
    "# BIOASSAY LOD FITTER - MULTI-CURVE IMPORT TEMPLATE",
    "# ===================================================",
    "# Series: Synthetic Ref (Construct A)",
    "Concentration,Replicate1,Replicate2,Replicate3",
    "0,0.06,0.09,0.07",
    "0.001,0.08,0.09,0.08",
    "0.01,0.19,0.22,0.18",
    "0.1,0.85,0.92,0.81",
    "1,3.20,3.42,3.10",
    "10,4.75,4.90,4.68",
    "",
    "# Series: Synthetic Construct B (Low Potency)",
    "Concentration,Replicate1,Replicate2,Replicate3",
    "0,0.07,0.10,0.08",
    "0.003,0.09,0.10,0.09",
    "0.03,0.18,0.20,0.17",
    "0.3,0.82,0.89,0.78",
    "3,3.05,3.25,2.95",
    "30,4.70,4.85,4.62",
  ];
  return csvRows.join("\n");
}

/**
 * Generates a Markdown-formatted analytical audit report for clipboard export.
 *
 * @param targetSeries - Active or displayed assay curve series.
 * @param targetResults - Calculated LOD and regression results for `targetSeries`.
 * @param leaderboardItems - Comparative sensitivity leaderboard entries.
 * @param appVersion - Application semantic version string (defaults to `APP_VERSION`).
 * @param generatedDate - Human-readable date stamp (defaults to `new Date().toLocaleDateString()`).
 * @param concentrationUnit - Optional concentration unit appended to LOD/CI values and headers.
 * @returns Markdown audit report string.
 */
export function buildMarkdownAuditReport(
  targetSeries: AssaySeries,
  targetResults: AdvancedLoDResult,
  leaderboardItems: readonly SeriesLeaderboardEntry[],
  appVersion: string = APP_VERSION,
  generatedDate: string = new Date().toLocaleDateString(),
  concentrationUnit?: string
): string {
  const safeVersion = _escapeMarkdownCell(appVersion.trim() || APP_VERSION);
  const safeDate = _escapeMarkdownCell(generatedDate.trim());
  const rawUnit = concentrationUnit?.trim() ?? "";
  const safeUnit = rawUnit ? _escapeMarkdownCell(rawUnit) : "";
  const safeTargetName = _escapeMarkdownCell(targetSeries.name.trim() || "Untitled Series");

  const formatCIWithUnit = (low: number, high: number, precision: number): string => {
    const range = formatCIRange(low, high, precision);
    if (!safeUnit || range === "N/A") {
      return range;
    }
    return `${range} ${safeUnit}`;
  };

  let leaderboardMarkdown = "";
  if (leaderboardItems.length > 1) {
    const lodHeader = safeUnit ? `LOD (${safeUnit})` : "LOD (Concentration)";
    const ciHeader = safeUnit ? `95% CI (${safeUnit})` : "95% CI";
    leaderboardMarkdown = `#### 🏆 Multi-Curve Sensitivity Comparison
| Curve | Model | ${lodHeader} | ${ciHeader} | R² | vs Ref |
| :--- | :--- | :--- | :--- | :--- | :--- |
`;
    leaderboardItems.forEach((item, index) => {
      const safeItemName = _escapeMarkdownCell(
        item.name.trim() || `Untitled Series ${index + 1}`
      );
      const safeMethod = _escapeMarkdownCell(item.results.fit.method.toUpperCase());
      const lodStr = formatScientificUnicode(
        item.results.lodConc,
        _MARKDOWN_LEADERBOARD_LOD_PRECISION,
        safeUnit || undefined
      );
      const ciStr = formatCIWithUnit(
        item.results.lodCI.low,
        item.results.lodCI.high,
        _MARKDOWN_LEADERBOARD_LOD_PRECISION
      );
      const r2Str = formatAdaptiveNumber(
        item.results.fit.metrics.r2,
        _MARKDOWN_LEADERBOARD_R2_DECIMALS
      );
      const foldStr = _escapeMarkdownCell(item.foldChangeVsRef);

      leaderboardMarkdown += `| **${safeItemName}** | ${safeMethod} | **${lodStr}** | ${ciStr} | ${r2Str} | ${foldStr} |
`;
    });
    leaderboardMarkdown += "\n";
  }

  let fitParamsText = "";
  Object.entries(targetResults.fit.parameters).forEach(([p, val]) => {
    const safeParamName = _escapeMarkdownCell(p);
    const formattedVal = formatParameterValue(
      val,
      _MARKDOWN_LEADERBOARD_LOD_PRECISION,
      _MARKDOWN_PARAM_DECIMALS
    );
    fitParamsText += `| **${safeParamName}** | ${formattedVal} |
`;
  });

  const activeLodStr = formatScientificUnicode(
    targetResults.lodConc,
    _MARKDOWN_ACTIVE_LOD_PRECISION,
    safeUnit || undefined
  );
  const activeCiStr = formatCIWithUnit(
    targetResults.lodCI.low,
    targetResults.lodCI.high,
    _MARKDOWN_ACTIVE_LOD_PRECISION
  );
  const activeMethodStr = _escapeMarkdownCell(targetResults.fit.method.toUpperCase());
  const activeR2Str = formatAdaptiveNumber(
    targetResults.fit.metrics.r2,
    _MARKDOWN_ACTIVE_R2_DECIMALS
  );
  const activeAiccStr = formatAdaptiveNumber(
    targetResults.fit.metrics.aicc,
    _CSV_AICC_DECIMALS
  );

  return `### 🔬 Bioassay LOD Fitter Multi-Curve Report (v${safeVersion})
Generated: ${safeDate}

${leaderboardMarkdown}#### 📈 Active Curve: ${safeTargetName}
| Parameter | Value |
| :--- | :--- |
| **Limit of Detection (LOD)** | **${activeLodStr}** |
| **95% Confidence Interval** | ${activeCiStr} |
| **Model Fitted** | ${activeMethodStr} |
| **R² (Coefficient of Determination)** | ${activeR2Str} |
| **AICc Score** | ${activeAiccStr} |

#### 🧪 Statistical Limits (Currie 1968 / Holstein et al. 2015)
| Parameter | Value | Description |
| :--- | :--- | :--- |
| **Blank Mean** | ${formatAdaptiveNumber(targetResults.meanBlank, _MARKDOWN_PARAM_DECIMALS)} | Average background signal |
| **Blank SD** | ${formatAdaptiveNumber(targetResults.sdBlank, _MARKDOWN_PARAM_DECIMALS)} | Background standard deviation |
| **Pooled SD** | ${formatAdaptiveNumber(targetResults.sdPooled, _MARKDOWN_PARAM_DECIMALS)} | Standards pooled standard deviation |
| **L_C (Decision Limit)** | ${formatAdaptiveNumber(targetResults.lc, _MARKDOWN_PARAM_DECIMALS)} | Critical signal threshold (α=0.05) |
| **L_D (Detection Limit)** | ${formatAdaptiveNumber(targetResults.ld, _MARKDOWN_PARAM_DECIMALS)} | Minimal detectable signal level (β=0.05) |

#### ⚙️ Fitted Parameters (${safeTargetName})
| Parameter | Value |
| :--- | :--- |
${fitParamsText}`;
}

/**
 * Triggers a browser file download for a text payload using a temporary object URL,
 * deferring `URL.revokeObjectURL` so Safari/Firefox can reliably initiate the download.
 *
 * @param content - Text content to write to the downloaded file.
 * @param filename - Suggested filename for the download.
 * @param mimeType - MIME type string (defaults to `"text/csv;charset=utf-8;"`).
 */
export function downloadTextFile(
  content: string,
  filename: string,
  mimeType: string = "text/csv;charset=utf-8;"
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.setAttribute("download", filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, _OBJECT_URL_REVOKE_DELAY_MS);
}

/**
 * Locates the primary Recharts chart `<svg>` inside `chartContainer`,
 * preferring `svg.recharts-surface` over auxiliary icon `<svg>` elements.
 */
function _findChartSvgElement(chartContainer: HTMLElement | null): SVGSVGElement | null {
  if (!chartContainer) return null;
  return (
    chartContainer.querySelector<SVGSVGElement>("svg.recharts-surface") ??
    chartContainer.querySelector<SVGSVGElement>("svg")
  );
}

/**
 * Parses a positive finite pixel length attribute (ignoring percentages and invalid strings).
 */
function _parsePositiveSvgLength(raw: string | null): number {
  if (!raw) return 0;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.endsWith("%")) {
    return 0;
  }
  const parsed = parseFloat(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/**
 * Resolves export dimensions for an `<svg>` element, falling back to explicit `width`/`height`
 * and `viewBox` attributes when `getBoundingClientRect()` returns `0×0`.
 */
function _resolveSvgDimensions(svgElement: SVGSVGElement): { width: number; height: number } {
  const rect = typeof svgElement.getBoundingClientRect === "function"
    ? svgElement.getBoundingClientRect()
    : null;
  let width = rect && Number.isFinite(rect.width) && rect.width > 0 ? rect.width : 0;
  let height = rect && Number.isFinite(rect.height) && rect.height > 0 ? rect.height : 0;

  if (!width) {
    width = _parsePositiveSvgLength(svgElement.getAttribute("width"));
  }
  if (!height) {
    height = _parsePositiveSvgLength(svgElement.getAttribute("height"));
  }

  if (!width || !height) {
    const viewBoxAttr = svgElement.getAttribute("viewBox");
    if (viewBoxAttr) {
      const parts = viewBoxAttr.trim().split(/[\s,]+/).map(Number);
      if (parts.length === 4) {
        if (!width && Number.isFinite(parts[2]) && parts[2] > 0) {
          width = parts[2];
        }
        if (!height && Number.isFinite(parts[3]) && parts[3] > 0) {
          height = parts[3];
        }
      }
    }
  }

  return {
    width: width || _DEFAULT_EXPORT_WIDTH_PX,
    height: height || _DEFAULT_EXPORT_HEIGHT_PX,
  };
}

/**
 * Creates a CSS variable resolver backed by live computed root styles with a complete
 * theme-aware fallback dictionary.
 */
function _createCssVariableLookup(): (varName: string) => string {
  const docEl = typeof document !== "undefined" ? document.documentElement : null;
  const isLightTheme = docEl?.getAttribute?.("data-theme") === "light";
  const fallbackMap = isLightTheme ? _FALLBACK_LIGHT_THEME_VARS : _FALLBACK_DARK_THEME_VARS;
  const docStyle =
    docEl && typeof getComputedStyle === "function" ? getComputedStyle(docEl) : null;

  return (varName: string): string => {
    const computed = docStyle?.getPropertyValue?.(varName)?.trim() ?? "";
    if (computed) {
      return computed;
    }
    return Object.hasOwn(fallbackMap, varName) ? fallbackMap[varName] : "";
  };
}

/**
 * Linearly resolves all `var(--name)` and `var(--name, fallback)` expressions in a CSS value
 * string, supporting nested parentheses in fallbacks (e.g., `var(--x, rgba(0, 0, 0, 0.5))`).
 */
function _resolveCssVariables(
  rawValue: string,
  lookupVar: (varName: string) => string,
  depth: number = 0
): string {
  if (!rawValue || !rawValue.includes("var(") || depth > 4) {
    return rawValue;
  }

  let result = "";
  let cursor = 0;

  while (cursor < rawValue.length) {
    const varStart = rawValue.indexOf("var(", cursor);
    if (varStart === -1) {
      result += rawValue.slice(cursor);
      break;
    }
    result += rawValue.slice(cursor, varStart);

    // Find matching closing ')' accounting for nested parentheses.
    let parenDepth = 1;
    let i = varStart + 4;
    let commaIndex = -1;
    while (i < rawValue.length && parenDepth > 0) {
      const ch = rawValue[i];
      if (ch === "(") {
        parenDepth++;
      } else if (ch === ")") {
        parenDepth--;
      } else if (ch === "," && parenDepth === 1 && commaIndex === -1) {
        commaIndex = i;
      }
      i++;
    }

    if (parenDepth !== 0) {
      // Unclosed var( — emit remainder verbatim.
      result += rawValue.slice(varStart);
      break;
    }

    const innerEnd = i - 1;
    const varName =
      commaIndex === -1
        ? rawValue.slice(varStart + 4, innerEnd).trim()
        : rawValue.slice(varStart + 4, commaIndex).trim();
    const fallbackExpr =
      commaIndex === -1 ? "" : rawValue.slice(commaIndex + 1, innerEnd).trim();

    if (_CSS_VAR_NAME_REGEX.test(varName)) {
      const lookedUp = lookupVar(varName);
      if (lookedUp) {
        result += _resolveCssVariables(lookedUp, lookupVar, depth + 1);
      } else if (fallbackExpr) {
        result += _resolveCssVariables(fallbackExpr, lookupVar, depth + 1);
      } else {
        result += rawValue.slice(varStart, i);
      }
    } else {
      result += rawValue.slice(varStart, i);
    }

    cursor = i;
  }

  return result;
}

/**
 * Parses an `rgba(r, g, b, a)` or `rgb(r g b / a)` color string into SVG 1.1-safe `rgb(r, g, b)` + alpha.
 */
function _parseRgbaColor(colorValue: string): { rgb: string; alpha: number } | null {
  const trimmed = colorValue.trim();
  const match = trimmed.match(_RGBA_COMMA_REGEX) ?? trimmed.match(_RGBA_SPACE_REGEX);
  if (!match) {
    return null;
  }
  const r = Math.round(Number(match[1]));
  const g = Math.round(Number(match[2]));
  const b = Math.round(Number(match[3]));
  const rawAlpha = match[4];
  const parsedAlpha = rawAlpha.endsWith("%")
    ? parseFloat(rawAlpha.slice(0, -1)) / 100
    : parseFloat(rawAlpha);

  if (
    !Number.isFinite(r) ||
    !Number.isFinite(g) ||
    !Number.isFinite(b) ||
    !Number.isFinite(parsedAlpha)
  ) {
    return null;
  }

  return {
    rgb: `rgb(${r}, ${g}, ${b})`,
    alpha: Math.max(0, Math.min(1, parsedAlpha)),
  };
}

/**
 * Applies a resolved color value to an SVG presentation attribute (`fill`, `stroke`, `stop-color`),
 * converting `rgba()` to `rgb()` + corresponding `*-opacity` attribute for SVG 1.1 compatibility.
 */
function _applySvg11ColorAttribute(
  element: Element,
  attrName: string,
  resolvedValue: string
): void {
  const parsedRgba = _parseRgbaColor(resolvedValue);
  if (parsedRgba && Object.hasOwn(_COLOR_ATTR_TO_OPACITY_ATTR, attrName)) {
    element.setAttribute(attrName, parsedRgba.rgb);
    if (parsedRgba.alpha < 1) {
      const opacityAttr = _COLOR_ATTR_TO_OPACITY_ATTR[attrName];
      const existingRaw = element.getAttribute(opacityAttr);
      const existingOpacity = existingRaw !== null ? parseFloat(existingRaw) : NaN;
      const effectiveOpacity = Number.isFinite(existingOpacity)
        ? Math.max(0, Math.min(1, existingOpacity * parsedRgba.alpha))
        : parsedRgba.alpha;
      element.setAttribute(opacityAttr, Number(effectiveOpacity.toFixed(4)).toString());
    }
    return;
  }
  element.setAttribute(attrName, resolvedValue);
}

/**
 * Walks only DOM presentation attributes (`fill`, `stroke`, `color`, `stop-color`, `style`,
 * `font-family`) across the cloned SVG tree, resolving CSS variables, converting `rgba()` to
 * SVG 1.1 `rgb()` + opacity, and stripping unsupported CSS `filter: drop-shadow(...)` rules.
 * Text node contents are never modified.
 */
function _sanitizeAndResolveSvgDomAttributes(
  rootSvg: SVGSVGElement,
  lookupVar: (varName: string) => string,
  useSystemFontFallback: boolean
): void {
  const elements: Element[] = [rootSvg, ...Array.from(rootSvg.querySelectorAll("*"))];

  for (const el of elements) {
    for (const attrName of _SVG_PRESENTATION_COLOR_ATTRS) {
      const rawAttr = el.getAttribute(attrName);
      if (rawAttr === null) {
        continue;
      }
      const resolved = _resolveCssVariables(rawAttr, lookupVar);
      if (resolved !== rawAttr || _parseRgbaColor(resolved) !== null) {
        _applySvg11ColorAttribute(el, attrName, resolved);
      }
    }

    if (useSystemFontFallback && el !== rootSvg && el.getAttribute("font-family")) {
      el.setAttribute("font-family", _PNG_EXPORT_FONT_FAMILY);
    }

    const rawStyle = el.getAttribute("style");
    if (rawStyle) {
      const declarations = rawStyle.split(";");
      const cleanedDeclarations: string[] = [];

      for (const decl of declarations) {
        const colonIndex = decl.indexOf(":");
        if (colonIndex === -1) {
          continue;
        }
        const prop = decl.slice(0, colonIndex).trim();
        const rawPropVal = decl.slice(colonIndex + 1).trim();
        if (!prop || !rawPropVal) {
          continue;
        }

        const lowerProp = prop.toLowerCase();
        const resolvedPropVal = _resolveCssVariables(rawPropVal, lookupVar);

        // Strip CSS drop-shadow filters unsupported in standalone SVG 1.1 editors.
        if (lowerProp === "filter" && resolvedPropVal.toLowerCase().includes("drop-shadow")) {
          continue;
        }

        if (useSystemFontFallback && lowerProp === "font-family") {
          cleanedDeclarations.push(`${prop}: ${_PNG_EXPORT_FONT_FAMILY}`);
          continue;
        }

        if (Object.hasOwn(_COLOR_ATTR_TO_OPACITY_ATTR, lowerProp)) {
          const parsedRgba = _parseRgbaColor(resolvedPropVal);
          if (parsedRgba) {
            cleanedDeclarations.push(`${prop}: ${parsedRgba.rgb}`);
            if (parsedRgba.alpha < 1) {
              const opacityProp = _COLOR_ATTR_TO_OPACITY_ATTR[lowerProp];
              cleanedDeclarations.push(
                `${opacityProp}: ${Number(parsedRgba.alpha.toFixed(4)).toString()}`
              );
            }
            continue;
          }
        }

        cleanedDeclarations.push(`${prop}: ${resolvedPropVal}`);
      }

      if (cleanedDeclarations.length > 0) {
        el.setAttribute("style", cleanedDeclarations.join("; "));
      } else {
        el.removeAttribute("style");
      }
    }
  }
}

/**
 * Builds a native SVG `<g>` header containing an optional title and wrapped legend bar
 * so standalone SVG and PNG exports preserve chart title and series legend context.
 */
function _buildSvgExportHeaderGroup(
  width: number,
  metadata: ChartExportMetadata | undefined,
  fontFamily: string,
  lookupVar: (varName: string) => string
): { headerGroup: SVGGElement; headerHeight: number } | null {
  const cleanTitle = metadata?.title?.trim() ?? "";
  const legendItems = (metadata?.legendItems ?? []).filter(
    (item) => Boolean(item.label?.trim())
  );

  if (!cleanTitle && legendItems.length === 0) {
    return null;
  }

  const headerGroup = document.createElementNS(_SVG_NAMESPACE, "g") as SVGGElement;
  headerGroup.setAttribute("class", "export-chart-header");

  const padX = 24;
  const maxContentWidth = Math.max(120, width - padX * 2);
  let cursorY = 16;

  const titleColor = lookupVar("--text") || _DEFAULT_EXPORT_TEXT_COLOR;
  const legendTextColor = lookupVar("--subtext1") || _DEFAULT_EXPORT_SUBTEXT_COLOR;
  const borderColor = lookupVar("--border-subtle") || _DEFAULT_EXPORT_BORDER_COLOR;

  if (cleanTitle) {
    const titleEl = document.createElementNS(_SVG_NAMESPACE, "text");
    titleEl.setAttribute("x", String(padX));
    titleEl.setAttribute("y", String(cursorY + 15));
    titleEl.setAttribute("font-size", "16");
    titleEl.setAttribute("font-weight", "700");
    titleEl.setAttribute("font-family", fontFamily);
    _applySvg11ColorAttribute(titleEl, "fill", titleColor);
    titleEl.textContent = cleanTitle;
    headerGroup.appendChild(titleEl);
    cursorY += 26;
  }

  if (legendItems.length > 0) {
    if (cleanTitle) {
      cursorY += 6;
    }

    const legendGroup = document.createElementNS(_SVG_NAMESPACE, "g") as SVGGElement;
    legendGroup.setAttribute("class", "export-chart-legend");

    const rowHeight = 20;
    const swatchWidth = 18;
    const swatchLabelGap = 6;
    const itemGap = 16;

    let cursorX = padX;
    let rowCenterY = cursorY + 8;

    for (const item of legendItems) {
      const labelText = item.label.trim();
      const estimatedLabelWidth = Math.max(24, labelText.length * 6.8);
      const itemWidth = swatchWidth + swatchLabelGap + estimatedLabelWidth + itemGap;

      if (cursorX > padX && cursorX + itemWidth - itemGap > padX + maxContentWidth) {
        cursorX = padX;
        rowCenterY += rowHeight;
      }

      const resolvedColor = _resolveCssVariables(item.color || titleColor, lookupVar) || titleColor;
      const kind = item.kind ?? "curve";

      if (kind === "scatter") {
        const dot = document.createElementNS(_SVG_NAMESPACE, "circle");
        dot.setAttribute("cx", String(cursorX + swatchWidth / 2));
        dot.setAttribute("cy", String(rowCenterY));
        dot.setAttribute("r", "4");
        _applySvg11ColorAttribute(dot, "fill", resolvedColor);
        legendGroup.appendChild(dot);
      } else if (kind === "ci" || kind === "lod") {
        const box = document.createElementNS(_SVG_NAMESPACE, "rect");
        box.setAttribute("x", String(cursorX));
        box.setAttribute("y", String(rowCenterY - 5));
        box.setAttribute("width", String(swatchWidth));
        box.setAttribute("height", "10");
        box.setAttribute("rx", "2");
        box.setAttribute("fill-opacity", kind === "ci" ? "0.25" : "0.3");
        _applySvg11ColorAttribute(box, "fill", resolvedColor);
        _applySvg11ColorAttribute(box, "stroke", resolvedColor);
        box.setAttribute("stroke-width", kind === "ci" ? "1" : "1.2");
        if (kind === "ci") {
          box.setAttribute("stroke-dasharray", "3 2");
        }
        legendGroup.appendChild(box);
      } else {
        const line = document.createElementNS(_SVG_NAMESPACE, "line");
        line.setAttribute("x1", String(cursorX));
        line.setAttribute("y1", String(rowCenterY));
        line.setAttribute("x2", String(cursorX + swatchWidth));
        line.setAttribute("y2", String(rowCenterY));
        _applySvg11ColorAttribute(line, "stroke", resolvedColor);
        line.setAttribute("stroke-width", kind === "curve" ? "2.5" : "2");
        if (kind === "lc") {
          line.setAttribute("stroke-dasharray", "4 3");
        } else if (kind === "ld") {
          line.setAttribute("stroke-dasharray", "2 2");
        } else {
          line.setAttribute("stroke-linecap", "round");
        }
        legendGroup.appendChild(line);
      }

      const labelEl = document.createElementNS(_SVG_NAMESPACE, "text");
      labelEl.setAttribute("x", String(cursorX + swatchWidth + swatchLabelGap));
      labelEl.setAttribute("y", String(rowCenterY + 4));
      labelEl.setAttribute("font-size", "11.5");
      labelEl.setAttribute("font-weight", "600");
      labelEl.setAttribute("font-family", fontFamily);
      _applySvg11ColorAttribute(labelEl, "fill", legendTextColor);
      labelEl.textContent = labelText;
      legendGroup.appendChild(labelEl);

      cursorX += itemWidth;
    }

    headerGroup.appendChild(legendGroup);
    cursorY = rowCenterY + 12;
  }

  const headerHeight = Math.ceil(cursorY + 8);
  const divider = document.createElementNS(_SVG_NAMESPACE, "line");
  divider.setAttribute("x1", String(padX));
  divider.setAttribute("y1", String(headerHeight - 4));
  divider.setAttribute("x2", String(Math.max(padX, width - padX)));
  divider.setAttribute("y2", String(headerHeight - 4));
  _applySvg11ColorAttribute(divider, "stroke", borderColor);
  divider.setAttribute("stroke-width", "1");
  headerGroup.appendChild(divider);

  return { headerGroup, headerHeight };
}

/**
 * Clones an SVG element, resolves all presentation-attribute CSS custom properties and `rgba()`
 * colors, optionally injects a native SVG title and legend header, and serializes a standalone SVG.
 */
function _serializeStandaloneChartSvg(
  svgElement: SVGSVGElement,
  includeBackgroundRect: boolean,
  metadata?: ChartExportMetadata,
  useSystemFontFallback: boolean = false
): { svgString: string; width: number; height: number; backgroundColor: string } {
  const { width, height: baseHeight } = _resolveSvgDimensions(svgElement);
  const lookupVar = _createCssVariableLookup();
  const fontFamily = useSystemFontFallback ? _PNG_EXPORT_FONT_FAMILY : _CHART_EXPORT_FONT_FAMILY;

  const clone = svgElement.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", _SVG_NAMESPACE);
  clone.setAttribute("xmlns:xlink", "http://www.w3.org/1999/xlink");
  clone.setAttribute("font-family", fontFamily);

  // Resolve CSS vars & SVG 1.1 color/filter compatibility ONLY on presentation attributes.
  _sanitizeAndResolveSvgDomAttributes(clone, lookupVar, useSystemFontFallback);

  const rawBackgroundColor = lookupVar("--base") || _DEFAULT_EXPORT_BG_COLOR;
  const parsedBg = _parseRgbaColor(rawBackgroundColor);
  const backgroundColor = parsedBg ? parsedBg.rgb : rawBackgroundColor;

  const headerInfo = _buildSvgExportHeaderGroup(width, metadata, fontFamily, lookupVar);
  const headerHeight = headerInfo?.headerHeight ?? 0;
  const totalHeight = baseHeight + headerHeight;

  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(totalHeight));
  clone.setAttribute("viewBox", `0 0 ${width} ${totalHeight}`);

  if (headerInfo && headerHeight > 0) {
    const bodyGroup = document.createElementNS(_SVG_NAMESPACE, "g") as SVGGElement;
    bodyGroup.setAttribute("class", "export-chart-body");
    bodyGroup.setAttribute("transform", `translate(0, ${headerHeight})`);

    const existingChildren = Array.from(clone.childNodes);
    for (const child of existingChildren) {
      const tagName = (child as Element).tagName?.toLowerCase?.();
      if (tagName === "defs") {
        continue;
      }
      bodyGroup.appendChild(child);
    }

    clone.appendChild(headerInfo.headerGroup);
    clone.appendChild(bodyGroup);
  }

  if (includeBackgroundRect) {
    const bgRect = document.createElementNS(_SVG_NAMESPACE, "rect");
    bgRect.setAttribute("width", "100%");
    bgRect.setAttribute("height", "100%");
    _applySvg11ColorAttribute(bgRect, "fill", rawBackgroundColor);
    clone.insertBefore(bgRect, clone.firstChild);
  } else if (clone.style) {
    clone.style.backgroundColor = "transparent";
  }

  const serializer = new XMLSerializer();
  const svgString = serializer.serializeToString(clone);

  return { svgString, width, height: totalHeight, backgroundColor };
}

/**
 * Exports the `<svg>` inside `chartContainer` as a standalone vector `.svg` file.
 *
 * @param chartContainer - Container HTML element holding the rendered Recharts `<svg>`.
 * @param filename - Target `.svg` download filename.
 * @param metadata - Optional chart title and legend items rendered natively in the exported SVG.
 */
export function downloadChartAsSVG(
  chartContainer: HTMLElement | null,
  filename: string = `bioassay_plot_v${APP_VERSION}.svg`,
  metadata?: ChartExportMetadata
): void {
  const svgElement = _findChartSvgElement(chartContainer);
  if (!svgElement) return;

  const { svgString } = _serializeStandaloneChartSvg(svgElement, true, metadata, false);
  downloadTextFile(svgString, filename, "image/svg+xml;charset=utf-8");
}

/**
 * Rasterizes the `<svg>` inside `chartContainer` at 300 DPI onto an HTML5 `<canvas>`
 * and triggers a `.png` file download.
 *
 * @param chartContainer - Container HTML element holding the rendered Recharts `<svg>`.
 * @param filename - Target `.png` download filename.
 * @param metadata - Optional chart title and legend items rendered natively in the exported PNG.
 */
export function downloadChartAsPNG(
  chartContainer: HTMLElement | null,
  filename: string = `bioassay_plot_v${APP_VERSION}.png`,
  metadata?: ChartExportMetadata
): void {
  const svgElement = _findChartSvgElement(chartContainer);
  if (!svgElement) return;

  const { svgString, width, height, backgroundColor } = _serializeStandaloneChartSvg(
    svgElement,
    false,
    metadata,
    true
  );
  const svgBlob = new Blob([svgString], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(svgBlob);

  const img = new Image();
  img.onload = () => {
    try {
      const canvas = document.createElement("canvas");
      const scale = _PNG_EXPORT_DPI / _STANDARD_SCREEN_DPI;
      const scaledWidth = Math.max(1, Math.round(width * scale));
      const scaledHeight = Math.max(1, Math.round(height * scale));
      canvas.width = scaledWidth;
      canvas.height = scaledHeight;

      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.scale(scaledWidth / width, scaledHeight / height);
        ctx.fillStyle = backgroundColor;
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);

        const pngUrl = canvas.toDataURL("image/png");
        const downloadLink = document.createElement("a");
        downloadLink.href = pngUrl;
        downloadLink.download = filename;
        document.body.appendChild(downloadLink);
        downloadLink.click();
        document.body.removeChild(downloadLink);
      }
    } finally {
      URL.revokeObjectURL(url);
    }
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
  };
  img.src = url;
}
