/**
 * RFC 4180-compliant CSV and TSV parser for single-series and multi-series bioassay calibration data.
 * Supports:
 * - Comma, semicolon, and tab delimiters detected consistently at block/file level (outside quotes).
 * - `\r\n`, `\r`, and `\n` line endings, UTF-8 BOM stripping, escaped `""` quotes, and multiline quoted cells.
 * - European decimal commas in semicolon/tab/quoted cells, European dot-thousands (`1.000,50`),
 *   and English comma-thousands (`"1,000"`, `"1,250.50"`).
 * - Strict full-token finite numeric validation and unambiguous zero/negative-control blank detection.
 * - All 3 multi-series formats: `# Series:` comment blocks (with `# FitMethod:` & leaderboard skipping),
 *   wide replicate-suffixed/repeated columns, and stacked/long tables with a series identifier column.
 */
import {
  SERIES_COLORS,
  type AssaySeries,
  type FitMethod,
  type StandardRow,
} from "../constants";

/**
 * Result returned when parsing a single calibration curve series.
 */
export interface SingleSeriesParseResult {
  /** Extracted curve/series name when available. */
  seriesName?: string;
  /** Optional explicit fit method parsed from `# FitMethod: <method>`. */
  fitMethod?: FitMethod;
  /** Comma-separated blank replicate signals. */
  blankSignals: string;
  /** Concentration-sorted calibration standard rows. */
  standardRows: StandardRow[];
  /** Backwards-compatible alias for `standardRows`. */
  standards?: StandardRow[];
}

/**
 * Complete result returned by `parseCSVData` across single-series or multi-series text inputs.
 */
export interface ParsedCSVResult {
  /** True when two or more non-empty calibration series were detected. */
  isMultiSeries: boolean;
  /** All parsed non-empty calibration series in document order. */
  series: SingleSeriesParseResult[];
  /** Multi-series or single-series layout detected from the input. */
  detectedFormat?: "single" | "blocks" | "wide" | "stacked";
  /** Comma-separated blank replicate signals for the primary/first series. */
  blankSignals: string;
  /** Concentration-sorted calibration standard rows for the primary/first series. */
  standards: StandardRow[];
  /** Populated when two or more series are present in the input. */
  multiSeries?: AssaySeries[];
  /** Series name extracted for the primary/first series when present. */
  seriesName?: string;
  /** Explicit fit method extracted for the primary/first series when present. */
  fitMethod?: FitMethod;
}

type _Delimiter = "\t" | ";" | ",";

interface _ParsedCell {
  value: string;
  wasQuoted: boolean;
}

interface _StrictNumber {
  value: number;
  normalizedStr: string;
}

interface _SeriesBlock {
  name?: string;
  fitMethod?: FitMethod;
  records: string[];
  fromExplicitHeader: boolean;
}

interface _SeriesAccumulator {
  blanks: number[];
  standardMap: Map<number, { concStr: string; signals: number[] }>;
}

interface _StackedColumns {
  seriesColIdx: number;
  concColIdx: number;
  signalColIndices: number[];
}

interface _WideSeriesMapping {
  name: string;
  colIndices: number[];
}

const _CANDIDATE_DELIMITERS: readonly _Delimiter[] = ["\t", ";", ","];
const _COMMENT_PREFIX = "#";
const _DELIMITER_SAMPLE_LIMIT = 50;

const _SERIES_HEADER_REGEX = /^#\s*series\s*:\s*(.*)$/i;
const _FIT_METHOD_HEADER_REGEX =
  /^#\s*fit[\s_-]*method\s*:\s*(auto|linear|langmuir|4pl|5pl)\s*$/i;
const _DECORATIVE_COMMENT_REGEX = /^#\s*[=\-*_~]{3,}\s*$/;
const _LEADERBOARD_COMMENT_REGEX =
  /^#\s*comparative\s+sensitivity\s+leaderboard\b/i;

const _STRICT_STD_NUM_REGEX =
  /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const _ENGLISH_THOUSANDS_DECIMAL_REGEX =
  /^[+-]?[1-9]\d{0,2}(?:,\d{3})+\.\d+(?:[eE][+-]?\d+)?$/;
const _ENGLISH_THOUSANDS_MULTI_GROUP_REGEX =
  /^[+-]?[1-9]\d{0,2}(?:,\d{3}){2,}(?:[eE][+-]?\d+)?$/;
const _ENGLISH_THOUSANDS_SINGLE_GROUP_REGEX = /^[+-]?[1-9]\d{0,2},\d{3}$/;
const _EUROPEAN_DOT_THOUSANDS_DECIMAL_REGEX =
  /^[+-]?[1-9]\d{0,2}(?:\.\d{3})+,\d+(?:[eE][+-]?\d+)?$/;
const _EUROPEAN_DOT_THOUSANDS_MULTI_GROUP_REGEX =
  /^[+-]?[1-9]\d{0,2}(?:\.\d{3}){2,}(?:[eE][+-]?\d+)?$/;
const _EUROPEAN_DECIMAL_COMMA_REGEX = /^[+-]?\d+,\d+(?:[eE][+-]?\d+)?$/;
const _UNAMBIGUOUS_EUROPEAN_COMMA_REGEX =
  /^[+-]?(?:0,\d+|[1-9]\d*,\d{1,2}|[1-9]\d*,\d{4,}|[1-9]\d{3,},\d+|[1-9]\d{0,2}(?:\.\d{3})+,\d+)(?:[eE][+-]?\d+)?$/;
const _UNAMBIGUOUS_ENGLISH_DOT_REGEX =
  /^[+-]?\d+\.\d+(?:[eE][+-]?\d+)?$/;

const _BLANK_BUFFER_PATTERN =
  "(?:pbs|buffer|vehicle|solvent|diluent|media|medium|matrix|water|h2o|dmso|bsa|assay[\\s_-]*buffer)";
const _BLANK_ROLE_PATTERN =
  "(?:ctrl|control|std|standard|cal|calibrator|sample|well|rep|replicate)";

/**
 * Linear-time (ReDoS-safe) blank / negative-control label matcher.
 * Explicitly rejects bare `"ctrl"`, `"control"`, `"Ctrl_10uM"`, `"Control_Pos"`,
 * `"Control 100"`, `"Controller_A"`, `"Positive Control"`, `"Pos_Ctrl"`, and `"0h"`.
 */
const _BLANK_LABEL_WORD_REGEX = new RegExp(
  "^(?:" +
    `(?:blanks?|blk|zero|background|bkg|bg|${_BLANK_BUFFER_PATTERN}|unstimulated|untreated|no[\\s_-]*(?:analyte|target|antigen|template|protein)|ntc)` +
    `(?:[\\s_;:/-]+(?:${_BLANK_BUFFER_PATTERN}|${_BLANK_ROLE_PATTERN}|neg(?:ative)?|blank|zero|0(?!\\d)))?` +
    "|" +
    `neg(?:ative)?(?:[\\s_-]*(?:${_BLANK_ROLE_PATTERN}|blank|zero|0(?!\\d)))?(?:[\\s_;:/-]+${_BLANK_BUFFER_PATTERN})?` +
    "|" +
    `(?:ctrl|control)[\\s_-]*(?:neg(?:ative)?|blank|zero|0(?!\\d))(?:[\\s_;:/-]+${_BLANK_BUFFER_PATTERN})?` +
    `)(?:\\s*\\(\\s*(?:${_BLANK_BUFFER_PATTERN}|#?\\d+)\\s*\\))?(?:[\\s_-]*#?\\d+)?$`,
  "i"
);

const _ZERO_WITH_CONC_UNIT_REGEX =
  /^0+(?:[.,]0+)?\s*(?:[fpnuµμm]m|mol\/l|[fpnuµμm]mol\/l|(?:[fpnuµμm]?g|i?u|copies)\/(?:m?l|µl|μl|ul))$/i;
const _ZERO_WITH_MOLAR_UNIT_REGEX = /^0+(?:[.,]0+)?\s+M$/;

const _TRAILING_UNIT_BRACKET_REGEX = /\s*(?:\([^()]*\)|\[[^[\]]*\])\s*$/;
const _CONC_HEADER_REGEX =
  /^(?:conc(?:entration)?|dose|dilution|x(?:[\s_-]*val(?:ue)?)?|amount|level|standard|std(?:[\s_-]*conc)?)(?:[\s_-]*(?:[fpnuµμm]m|ng\/ml|pg\/ml|ug\/ml|µg\/ml|μg\/ml|mg\/ml))?$/i;
const _SERIES_ID_HEADER_REGEX =
  /^(?:(?:series|sample|assay|curve|group|construct|analyte|condition|variant|clone)(?:[\s_-]*(?:name|id|label))?|name|label|id)$/i;
const _EXPLICIT_SIGNAL_HEADER_REGEX =
  /^(?:signals?|response|readout|values?|od\d*|rfu|rlu|abs(?:orbance)?|fluor(?:escence)?|lum(?:inescence)?|intensity|y(?:[\s_-]*val(?:ue)?)?|measurements?|readings?)$/i;
const _AUX_METADATA_COL_HEADER_REGEX =
  /^(?:well|plate|row|col(?:umn)?|rep(?:licate)?(?:[\s_-]*(?:id|no|num|number|#))?|notes?|comments?|date|time|units?)$/i;

const _WIDE_BRACKET_REP_REGEX =
  /^(.+?)\s*[\(\[]\s*(?:rep(?:licate)?|r)[\s_#-]*\d+\s*[\)\]]$/i;
const _WIDE_SUFFIX_REP_REGEX =
  /^(.+?)[\s_-]+(?:rep(?:licate)?|r)[\s_#-]*\d+$/i;
const _WIDE_NUMERIC_SUFFIX_REGEX = /^(.+?)[\s_-]+#?\d+$/;

const _GENERIC_SINGLE_SERIES_HEADERS: ReadonlySet<string> = new Set([
  "signal",
  "signals",
  "rep",
  "reps",
  "replicate",
  "replicates",
  "r",
  "response",
  "responses",
  "readout",
  "readouts",
  "value",
  "values",
  "od",
  "rfu",
  "rlu",
  "abs",
  "absorbance",
  "y",
  "data",
  "measurement",
  "measurements",
  "reading",
  "readings",
  "well",
  "col",
  "column",
  "plate",
  "conc",
  "concentration",
  "dose",
]);

let _importBatchCounter = 0;

/**
 * Allocates a monotonically increasing import batch number so row and series IDs
 * remain unique both within a multi-series import and across sequential imports.
 */
function _nextBatchId(): number {
  _importBatchCounter += 1;
  return _importBatchCounter;
}

/**
 * Generates a deterministic, collision-free row identifier scoped by batch and series.
 */
function _createRowId(
  batchId: number,
  seriesIndex: number,
  rowIndex: number
): string {
  return `csv-${batchId}-s${seriesIndex}-r${rowIndex}`;
}

/**
 * Generates a unique identifier for an imported multi-series curve.
 */
function _createSeriesId(batchId: number, seriesIndex: number): string {
  return `imported-series-${batchId}-${seriesIndex + 1}`;
}

/**
 * Strips a leading UTF-8 BOM (`\uFEFF`) if present.
 */
function _stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Iteratively appends numbers to a target array without spread syntax (`push(...arr)`),
 * preventing `RangeError: Maximum call stack size exceeded` on 150k+ replicate rows.
 */
function _appendNumbers(target: number[], values: readonly number[]): void {
  for (let i = 0; i < values.length; i += 1) {
    target.push(values[i]);
  }
}

/**
 * Normalizes embedded newlines and collapses consecutive whitespace for series labels.
 */
function _normalizeSeriesLabel(raw: string): string {
  return raw.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Splits raw CSV/TSV text into RFC 4180 quote-aware logical records.
 * Handles `\r\n`, `\r`, and `\n` line endings, preserves multiline quoted fields,
 * treats `#` lines outside quotes as single-line comments (immune to unmatched quotes),
 * and gracefully recovers if an unclosed quote reaches EOF.
 */
function _splitLogicalLines(rawText: string): string[] {
  const text = _stripBom(rawText);
  if (!text) {
    return [];
  }

  const records: string[] = [];
  const len = text.length;
  let recordStart = 0;
  let inQuotes = false;
  let inComment = false;
  let atLineLead = true;
  let canStartQuote = true;

  for (let i = 0; i < len; i += 1) {
    const ch = text[i];

    if (inComment) {
      if (ch === "\r" || ch === "\n") {
        records.push(text.slice(recordStart, i));
        if (ch === "\r" && i + 1 < len && text[i + 1] === "\n") {
          i += 1;
        }
        recordStart = i + 1;
        inComment = false;
        atLineLead = true;
        canStartQuote = true;
      }
      continue;
    }

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < len && text[i + 1] === '"') {
          i += 1;
        } else {
          inQuotes = false;
        }
      }
      continue;
    }

    // Outside quotes and comments
    if (atLineLead) {
      if (ch === " ") {
        continue;
      }
      if (ch === _COMMENT_PREFIX) {
        inComment = true;
        atLineLead = false;
        continue;
      }
      atLineLead = false;
    }

    if (ch === '"' && canStartQuote) {
      inQuotes = true;
      canStartQuote = false;
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      records.push(text.slice(recordStart, i));
      if (ch === "\r" && i + 1 < len && text[i + 1] === "\n") {
        i += 1;
      }
      recordStart = i + 1;
      atLineLead = true;
      canStartQuote = true;
      continue;
    }

    if (ch === "," || ch === ";" || ch === "\t") {
      canStartQuote = true;
    } else if (ch !== " ") {
      canStartQuote = false;
    }
  }

  if (recordStart < len) {
    const tail = text.slice(recordStart);
    if (inQuotes) {
      // Unclosed quote at EOF: fall back to splitting remainder by line endings so later rows survive.
      const fallbackLines = tail.split(/\r\n|\r|\n/);
      for (let j = 0; j < fallbackLines.length; j += 1) {
        records.push(fallbackLines[j]);
      }
    } else {
      records.push(tail);
    }
  }

  return records;
}

/**
 * Parses a single RFC 4180 logical record into cell values using the specified delimiter.
 * Unescapes `""` -> `"` inside double-quoted fields, normalizes embedded `\r\n`/`\r` to `\n`,
 * and strips matching outer single quotes on unquoted cells (without altering apostrophes).
 */
function _parseRFC4180Record(
  record: string,
  delimiter: _Delimiter
): _ParsedCell[] {
  const cells: _ParsedCell[] = [];
  const len = record.length;
  let i = 0;

  while (true) {
    let start = i;
    while (start < len && record[start] === " ") {
      start += 1;
    }

    if (start < len && record[start] === '"') {
      i = start + 1;
      let value = "";
      while (i < len) {
        const ch = record[i];
        if (ch === '"') {
          if (i + 1 < len && record[i + 1] === '"') {
            value += '"';
            i += 2;
          } else {
            i += 1;
            break;
          }
        } else if (ch === "\r") {
          value += "\n";
          if (i + 1 < len && record[i + 1] === "\n") {
            i += 2;
          } else {
            i += 1;
          }
        } else {
          value += ch;
          i += 1;
        }
      }

      let trailing = "";
      while (i < len && record[i] !== delimiter) {
        trailing += record[i];
        i += 1;
      }
      const trimmedTrailing = trailing.trim();
      const finalValue = trimmedTrailing
        ? `${value}${trimmedTrailing}`.trim()
        : value.trim();
      cells.push({ value: finalValue, wasQuoted: true });
    } else {
      const fieldStart = i;
      while (i < len && record[i] !== delimiter) {
        i += 1;
      }
      let trimmed = record.slice(fieldStart, i).trim();
      let wasQuoted = false;
      if (
        trimmed.length >= 2 &&
        trimmed.startsWith("'") &&
        trimmed.endsWith("'")
      ) {
        trimmed = trimmed.slice(1, -1).trim();
        wasQuoted = true;
      }
      cells.push({ value: trimmed, wasQuoted });
    }

    if (i < len && record[i] === delimiter) {
      i += 1;
      continue;
    }
    break;
  }

  return cells;
}

/**
 * Cleans a validated ASCII numeric literal (strips leading `+`, normalizes `.5` -> `0.5`
 * and `1.` -> `1`, and removes redundant leading integer zeros while preserving decimal precision).
 */
function _cleanAsciiNumericLiteral(ascii: string): string {
  const expIdx = ascii.search(/[eE]/);
  let mantissa = expIdx >= 0 ? ascii.slice(0, expIdx) : ascii;
  const exponent = expIdx >= 0 ? ascii.slice(expIdx) : "";

  let sign = "";
  if (mantissa.startsWith("+")) {
    mantissa = mantissa.slice(1);
  } else if (mantissa.startsWith("-")) {
    sign = "-";
    mantissa = mantissa.slice(1);
  }

  if (mantissa.startsWith(".")) {
    mantissa = `0${mantissa}`;
  }
  if (mantissa.endsWith(".")) {
    mantissa = mantissa.slice(0, -1);
  }
  mantissa = mantissa.replace(/^0+(?=\d)/, "");

  return `${sign}${mantissa}${exponent}`;
}

/**
 * Validates and normalizes a numeric string into standard ASCII float syntax.
 * Returns `null` for any non-numeric, partial-numeric, unit-suffixed, hex, or malformed token.
 */
function _normalizeNumericString(
  raw: string,
  allowLocaleComma: boolean,
  preferEuropeanComma: boolean
): string | null {
  const s = raw.trim();
  if (!s) {
    return null;
  }

  if (_STRICT_STD_NUM_REGEX.test(s)) {
    return _cleanAsciiNumericLiteral(s);
  }

  if (!allowLocaleComma) {
    return null;
  }

  // English thousands with decimal part: "1,250.50", "1,000,000.25"
  if (_ENGLISH_THOUSANDS_DECIMAL_REGEX.test(s)) {
    return _cleanAsciiNumericLiteral(s.replaceAll(",", ""));
  }

  // English thousands with 2+ groups: "1,000,000"
  if (_ENGLISH_THOUSANDS_MULTI_GROUP_REGEX.test(s)) {
    return _cleanAsciiNumericLiteral(s.replaceAll(",", ""));
  }

  // European dot-thousands with comma-decimal: "1.000,50", "1.000.000,25"
  if (_EUROPEAN_DOT_THOUSANDS_DECIMAL_REGEX.test(s)) {
    return _cleanAsciiNumericLiteral(s.replaceAll(".", "").replace(",", "."));
  }

  // European dot-thousands with 2+ groups: "1.000.000"
  if (_EUROPEAN_DOT_THOUSANDS_MULTI_GROUP_REGEX.test(s)) {
    return _cleanAsciiNumericLiteral(s.replaceAll(".", ""));
  }

  // Ambiguous single 3-digit comma group: "1,000" / "1,250"
  if (_ENGLISH_THOUSANDS_SINGLE_GROUP_REGEX.test(s)) {
    return _cleanAsciiNumericLiteral(
      preferEuropeanComma ? s.replace(",", ".") : s.replace(",", "")
    );
  }

  // Strict European decimal comma: "0,05", "0,001", "1,5", "1,5e-3"
  if (_EUROPEAN_DECIMAL_COMMA_REGEX.test(s)) {
    return _cleanAsciiNumericLiteral(s.replace(",", "."));
  }

  return null;
}

/**
 * Strictly parses a full-token finite number, rejecting overflow (`Infinity`),
 * non-zero underflow-to-zero (`1e-500`), hex (`0x10`), dates (`2026-12-18`),
 * and unit-suffixed strings (`10 nM`, `0h`, `4PL R2`).
 */
function _parseStrictNumber(
  raw: string,
  allowLocaleComma: boolean,
  preferEuropeanComma: boolean
): _StrictNumber | null {
  const normalized = _normalizeNumericString(
    raw,
    allowLocaleComma,
    preferEuropeanComma
  );
  if (normalized === null) {
    return null;
  }

  const num = Number(normalized);
  if (!Number.isFinite(num)) {
    return null;
  }

  if (num === 0) {
    const expIdx = normalized.search(/[eE]/);
    const mantissa = expIdx >= 0 ? normalized.slice(0, expIdx) : normalized;
    if (/[1-9]/.test(mantissa)) {
      // Non-zero magnitude underflowed to 0 (e.g. "1e-500") -> reject!
      return null;
    }
    return { value: 0, normalizedStr: "0" };
  }

  return { value: num, normalizedStr: normalized };
}

/**
 * Determines whether the concentration/label cell identifies an assay blank or zero negative control.
 * Matches strict numeric zero (`0`, `0.0`, `0e0`, `0,0`) as well as unambiguous zero/negative labels
 * (`Blank`, `Blanks`, `Blank 1`, `Blank; PBS`, `Zero`, `Background`, `Bkg`, `PBS`, `Buffer`,
 * `Neg`, `Neg_Ctrl`, `Negative Control`, `Ctrl_Neg`, `Ctrl_0`, `0 nM`).
 * Explicitly rejects bare `Ctrl`, `Control`, `Ctrl_10uM`, `Control_Pos`, `Control 100`, `Controller_A`,
 * `Positive Control`, `Pos_Ctrl`, `0h`, and underflowed `1e-500`.
 */
function _isBlankRowIdentifier(
  rawCellValue: string,
  allowLocaleComma: boolean,
  preferEuropeanComma: boolean
): boolean {
  const normalized = rawCellValue.replace(/[\r\n]+/g, " ").trim();
  if (!normalized) {
    return false;
  }

  const numeric = _parseStrictNumber(
    normalized,
    allowLocaleComma,
    preferEuropeanComma
  );
  if (numeric !== null) {
    return numeric.value === 0;
  }

  if (
    _ZERO_WITH_CONC_UNIT_REGEX.test(normalized) ||
    _ZERO_WITH_MOLAR_UNIT_REGEX.test(normalized)
  ) {
    return true;
  }

  return _BLANK_LABEL_WORD_REGEX.test(normalized);
}

/**
 * Parses all valid strict finite numeric signal values from a list of cells.
 */
function _parseNumericSignals(
  cells: readonly _ParsedCell[],
  delimiter: _Delimiter,
  preferEuropeanComma: boolean
): number[] {
  const signals: number[] = [];
  for (let i = 0; i < cells.length; i += 1) {
    const cell = cells[i];
    const allowLocaleComma = delimiter !== "," || cell.wasQuoted;
    const parsed = _parseStrictNumber(
      cell.value,
      allowLocaleComma,
      preferEuropeanComma
    );
    if (parsed !== null) {
      signals.push(parsed.value);
    }
  }
  return signals;
}

/**
 * Detects whether a block's records use European decimal commas (`preferEuropeanComma`).
 */
function _detectEuropeanCommaConvention(
  parsedRows: readonly _ParsedCell[][],
  delimiter: _Delimiter
): boolean {
  if (delimiter === ";") {
    return true;
  }
  if (delimiter === ",") {
    return false;
  }

  // Tab-delimited files can be either US/UK Excel or European Excel.
  let europeanHits = 0;
  let englishDotHits = 0;
  const limit = Math.min(parsedRows.length, _DELIMITER_SAMPLE_LIMIT);
  for (let r = 0; r < limit; r += 1) {
    const row = parsedRows[r];
    for (let c = 0; c < row.length; c += 1) {
      const val = row[c].value;
      if (!val) continue;
      if (_UNAMBIGUOUS_EUROPEAN_COMMA_REGEX.test(val)) {
        europeanHits += 1;
      } else if (_UNAMBIGUOUS_ENGLISH_DOT_REGEX.test(val)) {
        englishDotHits += 1;
      }
    }
  }
  return europeanHits > englishDotHits;
}

/**
 * Detects the column delimiter ONCE at block/file level by scoring multi-column coverage,
 * numeric cleanliness, and column-count consistency across non-comment lines outside quotes.
 */
function _detectBlockDelimiter(records: readonly string[]): _Delimiter {
  const sampled: string[] = [];
  for (
    let i = 0;
    i < records.length && sampled.length < _DELIMITER_SAMPLE_LIMIT;
    i += 1
  ) {
    const trimmed = records[i].trim();
    if (!trimmed || trimmed.startsWith(_COMMENT_PREFIX)) {
      continue;
    }
    sampled.push(records[i]);
  }

  if (sampled.length === 0) {
    return ",";
  }

  let bestDelimiter: _Delimiter = ",";
  let bestScore = -1;

  for (let dIdx = 0; dIdx < _CANDIDATE_DELIMITERS.length; dIdx += 1) {
    const delimiter = _CANDIDATE_DELIMITERS[dIdx];
    const colCounts = new Map<number, number>();
    let multiColRows = 0;
    let totalMultiColCells = 0;
    let validDataCells = 0;

    for (let r = 0; r < sampled.length; r += 1) {
      const cells = _parseRFC4180Record(sampled[r], delimiter);
      if (cells.length < 2) {
        continue;
      }
      multiColRows += 1;
      colCounts.set(cells.length, (colCounts.get(cells.length) ?? 0) + 1);

      const preferEuro = delimiter !== ",";
      for (let c = 0; c < cells.length; c += 1) {
        const cell = cells[c];
        if (!cell.value) continue;
        totalMultiColCells += 1;
        const allowLocaleComma = delimiter !== "," || cell.wasQuoted;
        if (
          _parseStrictNumber(cell.value, allowLocaleComma, preferEuro) !==
            null ||
          _isBlankRowIdentifier(cell.value, allowLocaleComma, preferEuro)
        ) {
          validDataCells += 1;
        }
      }
    }

    if (multiColRows === 0) {
      continue;
    }

    let modeFreq = 0;
    for (const freq of colCounts.values()) {
      if (freq > modeFreq) {
        modeFreq = freq;
      }
    }

    const coverage = multiColRows / sampled.length;
    const consistency = modeFreq / sampled.length;
    const numericRatio =
      totalMultiColCells > 0 ? validDataCells / totalMultiColCells : 0;

    const score = coverage * 3 + numericRatio * 3 + consistency * 1.5;
    if (score > bestScore + 1e-9) {
      bestScore = score;
      bestDelimiter = delimiter;
    }
  }

  return bestDelimiter;
}

/**
 * Checks whether a parsed row is an exported Comparative Sensitivity Leaderboard header row.
 */
function _isLeaderboardHeaderRow(cells: readonly _ParsedCell[]): boolean {
  if (cells.length < 4) {
    return false;
  }
  const lowered = cells.map((c) => c.value.trim().toLowerCase());
  const hasCurveName = lowered[0] === "curve name" || lowered[0] === "curve";
  const hasLeaderboardMetric = lowered.some(
    (col) =>
      col === "fitted model" ||
      col.startsWith("lod (") ||
      col === "lod" ||
      col === "aicc" ||
      col === "sensitivity vs ref"
  );
  return hasCurveName && hasLeaderboardMetric;
}

/**
 * Filters out exported report `# COMPARATIVE SENSITIVITY LEADERBOARD` tables
 * so re-importing an exported audit CSV never ingests leaderboard metrics as replicate data.
 */
function _stripLeaderboardSections(
  records: readonly string[],
  delimiter: _Delimiter
): string[] {
  const filtered: string[] = [];
  let inLeaderboard = false;
  let sawLeaderboardRow = false;

  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    const trimmed = record.trim();

    if (_SERIES_HEADER_REGEX.test(trimmed)) {
      inLeaderboard = false;
      sawLeaderboardRow = false;
      filtered.push(record);
      continue;
    }

    if (_LEADERBOARD_COMMENT_REGEX.test(trimmed)) {
      inLeaderboard = true;
      sawLeaderboardRow = false;
      continue;
    }

    if (inLeaderboard) {
      if (!trimmed) {
        if (sawLeaderboardRow) {
          inLeaderboard = false;
          sawLeaderboardRow = false;
        }
        continue;
      }
      if (trimmed.startsWith(_COMMENT_PREFIX)) {
        if (!_DECORATIVE_COMMENT_REGEX.test(trimmed)) {
          inLeaderboard = false;
          sawLeaderboardRow = false;
          filtered.push(record);
        }
        continue;
      }
      sawLeaderboardRow = true;
      continue;
    }

    if (trimmed && !trimmed.startsWith(_COMMENT_PREFIX)) {
      const cells = _parseRFC4180Record(record, delimiter);
      if (_isLeaderboardHeaderRow(cells)) {
        inLeaderboard = true;
        sawLeaderboardRow = true;
        continue;
      }
    }

    filtered.push(record);
  }

  return filtered;
}

/**
 * Extracts `# Series:` blocks from logical records while preserving any data rows
 * appearing before the first `# Series:` header, supporting empty series names,
 * capturing `# FitMethod:` annotations, and skipping exported leaderboard sections.
 */
function _extractSeriesBlocks(records: readonly string[]): {
  hasSeriesHeaders: boolean;
  blocks: _SeriesBlock[];
} {
  let hasSeriesHeaders = false;
  for (let i = 0; i < records.length; i += 1) {
    if (_SERIES_HEADER_REGEX.test(records[i].trim())) {
      hasSeriesHeaders = true;
      break;
    }
  }
  if (!hasSeriesHeaders) {
    return { hasSeriesHeaders: false, blocks: [] };
  }

  const blocks: _SeriesBlock[] = [];
  let currentBlock: _SeriesBlock = {
    records: [],
    fromExplicitHeader: false,
  };
  let inLeaderboard = false;
  let sawLeaderboardRow = false;

  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    const trimmed = record.trim();

    const seriesMatch = trimmed.match(_SERIES_HEADER_REGEX);
    if (seriesMatch) {
      if (currentBlock.records.length > 0 || currentBlock.fromExplicitHeader) {
        blocks.push(currentBlock);
      }
      const rawName = _normalizeSeriesLabel(seriesMatch[1]);
      currentBlock = {
        name: rawName || undefined,
        records: [],
        fromExplicitHeader: true,
      };
      inLeaderboard = false;
      sawLeaderboardRow = false;
      continue;
    }

    if (_LEADERBOARD_COMMENT_REGEX.test(trimmed)) {
      inLeaderboard = true;
      sawLeaderboardRow = false;
      continue;
    }

    if (inLeaderboard) {
      if (!trimmed) {
        if (sawLeaderboardRow) {
          inLeaderboard = false;
          sawLeaderboardRow = false;
        }
        continue;
      }
      if (trimmed.startsWith(_COMMENT_PREFIX)) {
        if (!_DECORATIVE_COMMENT_REGEX.test(trimmed)) {
          inLeaderboard = false;
          sawLeaderboardRow = false;
        } else {
          continue;
        }
      } else {
        sawLeaderboardRow = true;
        continue;
      }
    }

    const fitMatch = trimmed.match(_FIT_METHOD_HEADER_REGEX);
    if (fitMatch) {
      currentBlock.fitMethod = fitMatch[1].toLowerCase() as FitMethod;
      continue;
    }

    if (
      !currentBlock.fromExplicitHeader &&
      trimmed &&
      !trimmed.startsWith(_COMMENT_PREFIX)
    ) {
      // Detect unlabelled leaderboard table before first `# Series:` header (any delimiter)
      const probeDelim = _detectBlockDelimiter([record]);
      const probeCells = _parseRFC4180Record(record, probeDelim);
      if (_isLeaderboardHeaderRow(probeCells)) {
        inLeaderboard = true;
        sawLeaderboardRow = true;
        continue;
      }
    }

    currentBlock.records.push(record);
  }

  if (currentBlock.records.length > 0 || currentBlock.fromExplicitHeader) {
    blocks.push(currentBlock);
  }

  return { hasSeriesHeaders: true, blocks };
}

/**
 * Strips trailing parenthesized or bracketed units from a column header label.
 */
function _stripUnitSuffix(header: string): string {
  return _normalizeSeriesLabel(header)
    .replace(_TRAILING_UNIT_BRACKET_REGEX, "")
    .trim();
}

/**
 * Checks whether a header cell names a concentration/dose column.
 */
function _isConcentrationHeader(header: string): boolean {
  const base = _stripUnitSuffix(header);
  return Boolean(base) && _CONC_HEADER_REGEX.test(base);
}

/**
 * Checks whether a header cell names a stacked series identifier column.
 */
function _isSeriesIdHeader(header: string): boolean {
  const base = _stripUnitSuffix(header);
  return Boolean(base) && _SERIES_ID_HEADER_REGEX.test(base);
}

/**
 * Finalizes an accumulated series into a `SingleSeriesParseResult` sorted by ascending concentration.
 */
function _finalizeAccumulator(
  acc: _SeriesAccumulator,
  batchId: number,
  seriesIndex: number,
  seriesName?: string,
  fitMethod?: FitMethod
): SingleSeriesParseResult {
  const entries = Array.from(acc.standardMap.entries()).sort(
    (a, b) => a[0] - b[0]
  );
  const standardRows: StandardRow[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const [, data] = entries[i];
    standardRows.push({
      id: _createRowId(batchId, seriesIndex, i),
      conc: data.concStr,
      signals: data.signals.join(", "),
    });
  }

  const result: SingleSeriesParseResult = {
    blankSignals: acc.blanks.join(", "),
    standardRows,
    standards: standardRows,
  };
  if (seriesName !== undefined) {
    result.seriesName = seriesName;
  }
  if (fitMethod !== undefined) {
    result.fitMethod = fitMethod;
  }
  return result;
}

/**
 * Adds a single concentration/blank row's parsed signals into a series accumulator.
 */
function _ingestRowIntoAccumulator(
  acc: _SeriesAccumulator,
  concCell: _ParsedCell,
  signals: readonly number[],
  delimiter: _Delimiter,
  preferEuropeanComma: boolean
): void {
  if (signals.length === 0) {
    return;
  }
  const allowLocaleComma = delimiter !== "," || concCell.wasQuoted;
  if (
    _isBlankRowIdentifier(concCell.value, allowLocaleComma, preferEuropeanComma)
  ) {
    _appendNumbers(acc.blanks, signals);
    return;
  }

  const parsedConc = _parseStrictNumber(
    concCell.value,
    allowLocaleComma,
    preferEuropeanComma
  );
  if (parsedConc === null || parsedConc.value <= 0) {
    return;
  }

  let entry = acc.standardMap.get(parsedConc.value);
  if (!entry) {
    entry = { concStr: parsedConc.normalizedStr, signals: [] };
    acc.standardMap.set(parsedConc.value, entry);
  }
  _appendNumbers(entry.signals, signals);
}

/**
 * Internal single-series record parser operating on pre-split RFC 4180 records.
 */
function _parseSingleSeriesRecords(
  records: readonly string[],
  batchId: number,
  seriesIndex: number,
  seriesName?: string,
  inheritedFitMethod?: FitMethod
): SingleSeriesParseResult {
  const delimiter = _detectBlockDelimiter(records);
  const cleanedRecords = _stripLeaderboardSections(records, delimiter);

  let fitMethod: FitMethod | undefined = inheritedFitMethod;
  const parsedRows: _ParsedCell[][] = [];

  for (let i = 0; i < cleanedRecords.length; i += 1) {
    const record = cleanedRecords[i];
    const trimmed = record.trim();
    if (!trimmed) {
      continue;
    }
    if (trimmed.startsWith(_COMMENT_PREFIX)) {
      const fitMatch = trimmed.match(_FIT_METHOD_HEADER_REGEX);
      if (fitMatch) {
        fitMethod = fitMatch[1].toLowerCase() as FitMethod;
      }
      continue;
    }
    const cells = _parseRFC4180Record(record, delimiter);
    if (cells.length >= 2) {
      parsedRows.push(cells);
    }
  }

  const preferEuropeanComma = _detectEuropeanCommaConvention(
    parsedRows,
    delimiter
  );
  const acc: _SeriesAccumulator = {
    blanks: [],
    standardMap: new Map(),
  };

  for (let r = 0; r < parsedRows.length; r += 1) {
    const cells = parsedRows[r];
    const signals = _parseNumericSignals(
      cells.slice(1),
      delimiter,
      preferEuropeanComma
    );
    _ingestRowIntoAccumulator(
      acc,
      cells[0],
      signals,
      delimiter,
      preferEuropeanComma
    );
  }

  return _finalizeAccumulator(acc, batchId, seriesIndex, seriesName, fitMethod);
}

/**
 * Attempts to detect a Stacked / Long multi-series header (`Series, Conc, Rep1, Rep2` or `Conc, Sample, Signal`).
 */
function _detectStackedColumns(
  headerCells: readonly _ParsedCell[],
  dataRows: readonly _ParsedCell[][],
  delimiter: _Delimiter,
  preferEuropeanComma: boolean
): _StackedColumns | null {
  if (headerCells.length < 3) {
    return null;
  }

  // Count trimmed header occurrences to distinguish repeated wide column names
  // (e.g., `Conc, Sample, Sample, Ref, Ref`) from a unique stacked `Sample` column.
  const headerFreq = new Map<string, number>();
  for (let i = 0; i < headerCells.length; i += 1) {
    const key = _normalizeSeriesLabel(headerCells[i].value).toLowerCase();
    if (key) {
      headerFreq.set(key, (headerFreq.get(key) ?? 0) + 1);
    }
  }

  let seriesColIdx = -1;
  let concColIdx = -1;

  for (let i = 0; i < headerCells.length; i += 1) {
    const raw = _normalizeSeriesLabel(headerCells[i].value);
    if (!raw) continue;
    const freq = headerFreq.get(raw.toLowerCase()) ?? 0;

    if (concColIdx === -1 && _isConcentrationHeader(raw)) {
      concColIdx = i;
      continue;
    }
    if (seriesColIdx === -1 && freq === 1 && _isSeriesIdHeader(raw)) {
      seriesColIdx = i;
    }
  }

  if (seriesColIdx === -1 || concColIdx === -1 || seriesColIdx === concColIdx) {
    return null;
  }

  // Identify signal columns (all columns other than seriesColIdx & concColIdx,
  // excluding auxiliary metadata/index columns like `Well` or `Replicate` when explicit signal columns exist).
  const candidateSignalCols: number[] = [];
  let hasExplicitSignalCol = false;
  for (let i = 0; i < headerCells.length; i += 1) {
    if (i === seriesColIdx || i === concColIdx) continue;
    const base = _stripUnitSuffix(headerCells[i].value);
    if (!base && i === headerCells.length - 1) continue;
    candidateSignalCols.push(i);
    if (_EXPLICIT_SIGNAL_HEADER_REGEX.test(base)) {
      hasExplicitSignalCol = true;
    }
  }

  const signalColIndices = hasExplicitSignalCol
    ? candidateSignalCols.filter((idx) => {
        const base = _stripUnitSuffix(headerCells[idx].value);
        return !_AUX_METADATA_COL_HEADER_REGEX.test(base);
      })
    : candidateSignalCols;

  if (signalColIndices.length === 0) {
    return null;
  }

  // Guard against false-positive wide tables like `Conc, Sample, Ref` where col 1 holds continuous float readouts
  // rather than text labels or discrete integer series IDs.
  if (seriesColIdx !== 0 && dataRows.length > 0) {
    let nonEmptyCount = 0;
    let numericCount = 0;
    let nonIntegerFloatCount = 0;
    const seenValues = new Set<string>();
    const sampleLimit = Math.min(dataRows.length, _DELIMITER_SAMPLE_LIMIT);

    for (let r = 0; r < sampleLimit; r += 1) {
      const cell = dataRows[r][seriesColIdx];
      if (!cell || !cell.value.trim()) continue;
      nonEmptyCount += 1;
      seenValues.add(cell.value.trim());
      const allowLocaleComma = delimiter !== "," || cell.wasQuoted;
      const parsed = _parseStrictNumber(
        cell.value,
        allowLocaleComma,
        preferEuropeanComma
      );
      if (parsed !== null) {
        numericCount += 1;
        if (!Number.isInteger(parsed.value)) {
          nonIntegerFloatCount += 1;
        }
      }
    }

    if (
      nonEmptyCount > 0 &&
      numericCount === nonEmptyCount &&
      nonIntegerFloatCount > 0
    ) {
      return null;
    }
    if (
      nonEmptyCount >= 2 &&
      numericCount === nonEmptyCount &&
      seenValues.size === nonEmptyCount &&
      !hasExplicitSignalCol
    ) {
      return null;
    }
  }

  return { seriesColIdx, concColIdx, signalColIndices };
}

/**
 * Attempts to detect Wide multi-series column partitions from a header row:
 * - Strategy A: Explicit replicate suffixes (`Series1_Rep1`, `Series1-Rep2`, `Series1 Rep 1`,
 *   `Series1_R1`, `Assay A (Rep 1)`, `Assay A [Rep 1]`).
 * - Strategy B: Repeated identical non-generic column names (`Conc, Wildtype, Wildtype, Mutant, Mutant`).
 * - Strategy C: Delimited numeric suffixes (`WT_1, WT_2, Mut_1, Mut_2`) with >= 2 distinct non-generic prefixes.
 */
function _detectWideSeriesColumns(
  headerCells: readonly _ParsedCell[]
): _WideSeriesMapping[] | null {
  if (headerCells.length < 3) {
    return null;
  }

  if (!_isConcentrationHeader(headerCells[0].value)) {
    return null;
  }

  const remainingCols: { colIdx: number; label: string }[] = [];
  for (let i = 1; i < headerCells.length; i += 1) {
    const label = _normalizeSeriesLabel(headerCells[i].value);
    if (label) {
      remainingCols.push({ colIdx: i, label });
    }
  }

  if (remainingCols.length < 2) {
    return null;
  }

  const buildMapping = (
    extracted: readonly { colIdx: number; seriesName: string }[],
    rejectAllGeneric: boolean
  ): _WideSeriesMapping[] | null => {
    const map = new Map<string, _WideSeriesMapping>();
    for (let i = 0; i < extracted.length; i += 1) {
      const { colIdx, seriesName } = extracted[i];
      const cleaned = _normalizeSeriesLabel(seriesName);
      if (!cleaned) return null;
      const key = cleaned.toLowerCase();
      if (rejectAllGeneric && _GENERIC_SINGLE_SERIES_HEADERS.has(key)) {
        return null;
      }
      let existing = map.get(key);
      if (!existing) {
        existing = { name: cleaned, colIndices: [] };
        map.set(key, existing);
      }
      existing.colIndices.push(colIdx);
    }
    return map.size >= 2 ? Array.from(map.values()) : null;
  };

  // Strategy A: Explicit replicate suffix patterns
  const strategyA: { colIdx: number; seriesName: string }[] = [];
  let allMatchA = true;
  for (let i = 0; i < remainingCols.length; i += 1) {
    const { colIdx, label } = remainingCols[i];
    const bracketMatch = label.match(_WIDE_BRACKET_REP_REGEX);
    if (bracketMatch) {
      strategyA.push({ colIdx, seriesName: bracketMatch[1] });
      continue;
    }
    const suffixMatch = label.match(_WIDE_SUFFIX_REP_REGEX);
    if (suffixMatch) {
      strategyA.push({ colIdx, seriesName: suffixMatch[1] });
      continue;
    }
    allMatchA = false;
    break;
  }
  if (allMatchA) {
    const mappedA = buildMapping(strategyA, true);
    if (mappedA) {
      return mappedA;
    }
  }

  // Strategy B: Repeated identical column names (checked BEFORE stripping numeric suffixes
  // so `Conc, Sample 1, Sample 1, Sample 2, Sample 2` preserves "Sample 1" and "Sample 2").
  const exactCounts = new Map<string, number>();
  let maxRepeat = 0;
  for (let i = 0; i < remainingCols.length; i += 1) {
    const key = remainingCols[i].label.toLowerCase();
    const count = (exactCounts.get(key) ?? 0) + 1;
    exactCounts.set(key, count);
    if (count > maxRepeat) {
      maxRepeat = count;
    }
  }
  if (maxRepeat >= 2 && exactCounts.size >= 2) {
    const mappedB = buildMapping(
      remainingCols.map((c) => ({ colIdx: c.colIdx, seriesName: c.label })),
      true
    );
    if (mappedB) {
      return mappedB;
    }
  }

  // Strategy C: Delimited numeric suffixes (`WT_1, WT_2, Mut_1, Mut_2`)
  const strategyC: { colIdx: number; seriesName: string }[] = [];
  let allMatchC = true;
  for (let i = 0; i < remainingCols.length; i += 1) {
    const { colIdx, label } = remainingCols[i];
    const numMatch = label.match(_WIDE_NUMERIC_SUFFIX_REGEX);
    if (numMatch) {
      strategyC.push({ colIdx, seriesName: numMatch[1] });
    } else {
      allMatchC = false;
      break;
    }
  }
  if (allMatchC) {
    const mappedC = buildMapping(strategyC, true);
    if (mappedC) {
      return mappedC;
    }
  }

  return null;
}

/**
 * Checks whether a parsed row is already a valid single-series concentration/blank data row.
 */
function _isValidSingleSeriesDataRow(
  cells: readonly _ParsedCell[],
  delimiter: _Delimiter,
  preferEuropeanComma: boolean
): boolean {
  if (cells.length < 2) {
    return false;
  }
  const first = cells[0];
  const allowLocaleComma = delimiter !== "," || first.wasQuoted;
  const isBlank = _isBlankRowIdentifier(
    first.value,
    allowLocaleComma,
    preferEuropeanComma
  );
  const parsedConc = isBlank
    ? null
    : _parseStrictNumber(first.value, allowLocaleComma, preferEuropeanComma);

  if (!isBlank && (parsedConc === null || parsedConc.value <= 0)) {
    return false;
  }
  const signals = _parseNumericSignals(
    cells.slice(1),
    delimiter,
    preferEuropeanComma
  );
  return signals.length > 0;
}

/**
 * Checks whether a parsed series contains at least one blank replicate or standard row.
 */
function _hasSeriesData(series: SingleSeriesParseResult): boolean {
  return series.blankSignals.length > 0 || series.standardRows.length > 0;
}

/**
 * Assembles the final `ParsedCSVResult` with both new locked fields and backwards-compatible fields.
 */
function _buildParsedCSVResult(
  validSeries: SingleSeriesParseResult[],
  detectedFormat: "single" | "blocks" | "wide" | "stacked",
  batchId: number
): ParsedCSVResult {
  if (validSeries.length === 0) {
    return {
      isMultiSeries: false,
      series: [],
      detectedFormat,
      blankSignals: "",
      standards: [],
    };
  }

  if (validSeries.length === 1) {
    const single = validSeries[0];
    const result: ParsedCSVResult = {
      isMultiSeries: false,
      series: validSeries,
      detectedFormat,
      blankSignals: single.blankSignals,
      standards: single.standardRows,
    };
    if (single.seriesName !== undefined) {
      result.seriesName = single.seriesName;
    }
    if (single.fitMethod !== undefined) {
      result.fitMethod = single.fitMethod;
    }
    return result;
  }

  const multiSeries: AssaySeries[] = [];
  for (let idx = 0; idx < validSeries.length; idx += 1) {
    const item = validSeries[idx];
    const resolvedName = item.seriesName || `Untitled Series ${idx + 1}`;
    item.seriesName = resolvedName;
    multiSeries.push({
      id: _createSeriesId(batchId, idx),
      name: resolvedName,
      color: SERIES_COLORS[idx % SERIES_COLORS.length],
      visible: true,
      fitMethod: item.fitMethod ?? "auto",
      blankSignals: item.blankSignals,
      standardRows: item.standardRows,
    });
  }

  const firstSeries = validSeries[0];
  const result: ParsedCSVResult = {
    isMultiSeries: true,
    series: validSeries,
    detectedFormat,
    blankSignals: firstSeries.blankSignals,
    standards: firstSeries.standardRows,
    multiSeries,
    seriesName: firstSeries.seriesName,
  };
  if (firstSeries.fitMethod !== undefined) {
    result.fitMethod = firstSeries.fitMethod;
  }
  return result;
}

/**
 * Parses a single series block of CSV/TSV lines into blank signals and sorted standard rows.
 * Duplicate concentrations (e.g., long-format plate reader exports) are automatically aggregated.
 *
 * @param lines - Array of text lines belonging to a single calibration curve.
 * @param seriesIndex - Optional zero-based series index used for unique row ID generation.
 * @returns Object containing comma-joined `blankSignals`, ascending-sorted `standardRows` (and `standards`),
 *          and optional `fitMethod`.
 */
export const parseSingleSeriesBlock = (
  lines: string[],
  seriesIndex: number = 0
): SingleSeriesParseResult => {
  if (lines.length === 0) {
    return {
      blankSignals: "",
      standardRows: [],
      standards: [],
    };
  }

  // Re-split via RFC 4180 logical line splitter if any input string contains quotes or CR/LF
  // (handles single-string CR-only inputs and multiline quoted fields cleanly).
  let needsLogicalSplit = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (
      line.includes('"') ||
      line.includes("\r") ||
      line.includes("\n") ||
      (i === 0 && line.charCodeAt(0) === 0xfeff)
    ) {
      needsLogicalSplit = true;
      break;
    }
  }

  const records = needsLogicalSplit
    ? _splitLogicalLines(lines.join("\n"))
    : lines;
  const batchId = _nextBatchId();
  return _parseSingleSeriesRecords(records, batchId, seriesIndex);
};

/**
 * Parses full CSV or TSV text into single-series or multi-series bioassay calibration data.
 * Automatically detects:
 * 1. `# Series:` comment blocks (with `# FitMethod:` support and leaderboard skipping)
 * 2. Stacked/long tables with a series column (`Series, Conc, Rep1, Rep2` or `Conc, Sample, Signal`)
 * 3. Wide multi-series columns (`Conc, Series1_Rep1, Series2_Rep1`, `Assay A (Rep 1)`, repeated headers, `_1`/`_2`)
 * 4. Standard single-series calibration tables
 *
 * @param text - Raw CSV or TSV file/clipboard content.
 * @returns Parsed calibration data including `isMultiSeries`, `series`, `detectedFormat`,
 *          and backwards-compatible `blankSignals`, `standards`, `multiSeries`, and `seriesName`.
 */
export const parseCSVData = (text: string): ParsedCSVResult => {
  const batchId = _nextBatchId();
  const allRecords = _splitLogicalLines(text);

  if (allRecords.length === 0) {
    return _buildParsedCSVResult([], "single", batchId);
  }

  // Format A: Explicit `# Series:` comment blocks
  const extracted = _extractSeriesBlocks(allRecords);
  if (extracted.hasSeriesHeaders) {
    const validSeries: SingleSeriesParseResult[] = [];
    let untitledCount = 0;

    for (let i = 0; i < extracted.blocks.length; i += 1) {
      const block = extracted.blocks[i];
      const parsed = _parseSingleSeriesRecords(
        block.records,
        batchId,
        validSeries.length,
        block.name,
        block.fitMethod
      );
      if (!_hasSeriesData(parsed)) {
        continue;
      }
      if (!parsed.seriesName) {
        untitledCount += 1;
        parsed.seriesName = `Untitled Series ${untitledCount}`;
      }
      validSeries.push(parsed);
    }

    return _buildParsedCSVResult(validSeries, "blocks", batchId);
  }

  // Shared preprocessing for Format B (Wide), Format C (Stacked), and Single-series
  const delimiter = _detectBlockDelimiter(allRecords);
  const cleanedRecords = _stripLeaderboardSections(allRecords, delimiter);

  let topLevelFitMethod: FitMethod | undefined;
  const parsedRows: _ParsedCell[][] = [];

  for (let i = 0; i < cleanedRecords.length; i += 1) {
    const record = cleanedRecords[i];
    const trimmed = record.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith(_COMMENT_PREFIX)) {
      const fitMatch = trimmed.match(_FIT_METHOD_HEADER_REGEX);
      if (fitMatch) {
        topLevelFitMethod = fitMatch[1].toLowerCase() as FitMethod;
      }
      continue;
    }
    const cells = _parseRFC4180Record(record, delimiter);
    if (cells.length >= 2) {
      parsedRows.push(cells);
    }
  }

  if (parsedRows.length === 0) {
    return _buildParsedCSVResult([], "single", batchId);
  }

  const preferEuropeanComma = _detectEuropeanCommaConvention(
    parsedRows,
    delimiter
  );

  // Scan leading non-data rows for a Stacked (Format C) or Wide (Format B) table header
  for (let h = 0; h < parsedRows.length; h += 1) {
    const candidateHeader = parsedRows[h];
    const remainingDataRows = parsedRows.slice(h + 1);

    // Format C: Stacked / Long multi-series table
    const stackedCols = _detectStackedColumns(
      candidateHeader,
      remainingDataRows,
      delimiter,
      preferEuropeanComma
    );
    if (stackedCols) {
      const seriesMap = new Map<string, _SeriesAccumulator>();

      for (let r = 0; r < remainingDataRows.length; r += 1) {
        const row = remainingDataRows[r];
        const seriesCell = row[stackedCols.seriesColIdx];
        const concCell = row[stackedCols.concColIdx];
        if (!seriesCell || !concCell) continue;

        const seriesName = _normalizeSeriesLabel(seriesCell.value);
        if (!seriesName) continue;

        const signalCells: _ParsedCell[] = [];
        for (let sIdx = 0; sIdx < stackedCols.signalColIndices.length; sIdx += 1) {
          const colIdx = stackedCols.signalColIndices[sIdx];
          if (colIdx < row.length) {
            signalCells.push(row[colIdx]);
          }
        }
        const signals = _parseNumericSignals(
          signalCells,
          delimiter,
          preferEuropeanComma
        );
        if (signals.length === 0) continue;

        let acc = seriesMap.get(seriesName);
        if (!acc) {
          acc = { blanks: [], standardMap: new Map() };
          seriesMap.set(seriesName, acc);
        }
        _ingestRowIntoAccumulator(
          acc,
          concCell,
          signals,
          delimiter,
          preferEuropeanComma
        );
      }

      const validSeries: SingleSeriesParseResult[] = [];
      for (const [seriesName, acc] of seriesMap.entries()) {
        const finalized = _finalizeAccumulator(
          acc,
          batchId,
          validSeries.length,
          seriesName,
          topLevelFitMethod
        );
        if (_hasSeriesData(finalized)) {
          validSeries.push(finalized);
        }
      }

      return _buildParsedCSVResult(validSeries, "stacked", batchId);
    }

    // Format B: Wide multi-series columns
    const wideMappings = _detectWideSeriesColumns(candidateHeader);
    if (wideMappings) {
      const accumulators: _SeriesAccumulator[] = wideMappings.map(() => ({
        blanks: [],
        standardMap: new Map(),
      }));

      for (let r = 0; r < remainingDataRows.length; r += 1) {
        const row = remainingDataRows[r];
        const concCell = row[0];
        if (!concCell) continue;

        for (let m = 0; m < wideMappings.length; m += 1) {
          const colIndices = wideMappings[m].colIndices;
          const signalCells: _ParsedCell[] = [];
          for (let c = 0; c < colIndices.length; c += 1) {
            const colIdx = colIndices[c];
            if (colIdx < row.length) {
              signalCells.push(row[colIdx]);
            }
          }
          const signals = _parseNumericSignals(
            signalCells,
            delimiter,
            preferEuropeanComma
          );
          _ingestRowIntoAccumulator(
            accumulators[m],
            concCell,
            signals,
            delimiter,
            preferEuropeanComma
          );
        }
      }

      const validSeries: SingleSeriesParseResult[] = [];
      for (let m = 0; m < wideMappings.length; m += 1) {
        const finalized = _finalizeAccumulator(
          accumulators[m],
          batchId,
          validSeries.length,
          wideMappings[m].name,
          topLevelFitMethod
        );
        if (_hasSeriesData(finalized)) {
          validSeries.push(finalized);
        }
      }

      return _buildParsedCSVResult(validSeries, "wide", batchId);
    }

    // Stop searching for a multi-series header as soon as valid single-series data begins
    if (
      _isValidSingleSeriesDataRow(
        candidateHeader,
        delimiter,
        preferEuropeanComma
      )
    ) {
      break;
    }
  }

  // Fallback: Single-series calibration table
  const acc: _SeriesAccumulator = {
    blanks: [],
    standardMap: new Map(),
  };

  for (let r = 0; r < parsedRows.length; r += 1) {
    const cells = parsedRows[r];
    const signals = _parseNumericSignals(
      cells.slice(1),
      delimiter,
      preferEuropeanComma
    );
    _ingestRowIntoAccumulator(
      acc,
      cells[0],
      signals,
      delimiter,
      preferEuropeanComma
    );
  }

  const single = _finalizeAccumulator(
    acc,
    batchId,
    0,
    undefined,
    topLevelFitMethod
  );
  const validSeries = _hasSeriesData(single) ? [single] : [];
  return _buildParsedCSVResult(validSeries, "single", batchId);
};
