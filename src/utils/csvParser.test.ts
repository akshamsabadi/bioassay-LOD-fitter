/**
 * Unit tests for `src/utils/csvParser.ts`.
 * Covers single-series parsing, RFC 4180 quoting/line endings, European decimals & thousands separators,
 * strict numeric validation, tight blank label detection, all 3 multi-series formats
 * (`# Series:` blocks, wide columns, stacked/long tables), stack-overflow safety, and malformed inputs.
 */
import assert from "node:assert/strict";
import { parseCSVData, parseSingleSeriesBlock } from "./csvParser";

/**
 * Tests standard comma-separated CSV parsing and concentration sorting.
 */
function _testSimpleCSV(): void {
  const csvContent = `
# This is a comment
Concentration,Signals
0,0.07,0.13,0.08
0.001,0.08,0.15,0.09
3.0,3.5,4.0,3.65
0.1,0.45,0.65,0.52
  `;

  const result = parseCSVData(csvContent);
  assert.equal(result.isMultiSeries, false);
  assert.equal(result.detectedFormat, "single");
  assert.equal(result.series.length, 1);
  assert.equal(result.blankSignals, "0.07, 0.13, 0.08");
  assert.equal(result.series[0].blankSignals, "0.07, 0.13, 0.08");
  assert.equal(result.standards.length, 3);
  assert.deepEqual(
    result.standards.map((s) => s.conc),
    ["0.001", "0.1", "3.0"]
  );
  assert.equal(result.standards[0].signals, "0.08, 0.15, 0.09");
  assert.deepEqual(result.series[0].standardRows, result.standards);
}

/**
 * Tests direct TSV clipboard input from Excel or Google Sheets.
 */
function _testTSVExcelClipboard(): void {
  const tsvContent =
    "Concentration (ug/mL)\tRep1\tRep2\tRep3\r\n0\t0.08\t0.12\t0.10\r\n0.1\t0.15\t0.17\t0.16\r\n1.0\t1.05\t1.12\t1.08";

  const result = parseCSVData(tsvContent);
  assert.equal(result.isMultiSeries, false);
  assert.equal(result.detectedFormat, "single");
  assert.equal(result.blankSignals, "0.08, 0.12, 0.1");
  assert.equal(result.standards.length, 2);
  assert.equal(result.standards[0].conc, "0.1");
  assert.equal(result.standards[0].signals, "0.15, 0.17, 0.16");
}

/**
 * Tests long-format replicate aggregation across multiple rows with identical concentrations.
 */
function _testLongFormatCSV(): void {
  const csvContent = `
# Long format plate reader output
Concentration,Signal
0,0.07
0,0.13
0,0.08
0.01,0.15
0.01,0.17
0.1,0.55
0.1,0.60
  `;

  const result = parseCSVData(csvContent);
  assert.equal(result.blankSignals, "0.07, 0.13, 0.08");
  assert.equal(result.standards.length, 2);
  assert.equal(result.standards[0].signals, "0.15, 0.17");
  assert.equal(result.standards[1].signals, "0.55, 0.6");
}

/**
 * Tests ignoring report metadata rows and stripping single/double quotes around cells.
 */
function _testMetadataAndQuotedRows(): void {
  const csvContent = `
# BIOASSAY REPORT EXPORT
"Model Parameter",Value
"Bottom (a)",0.0754
"Hill Slope (b)",1.0500

# INPUT DATA
"Concentration","Signals"
"blank",0.07,0.13,0.08
'1.5','1.25',"1.35"
  `;

  const result = parseCSVData(csvContent);
  assert.equal(result.blankSignals, "0.07, 0.13, 0.08");
  assert.equal(result.standards.length, 1);
  assert.equal(result.standards[0].conc, "1.5");
  assert.equal(result.standards[0].signals, "1.25, 1.35");
}

/**
 * Tests multi-series `# Series:` parsing and verifies primary standards reuse series[0] rows without double-parsing.
 */
function _testMultiSeriesCSV(): void {
  const multiContent = `
# Series: Synthetic Ref (Construct A)
Concentration,Signals
0,0.06,0.09,0.07
0.001,0.08,0.09
1.0,3.2,3.4

# SERIES: Synthetic Construct B (Low Potency)
Concentration,Signals
0,0.08,0.10
0.003,0.09,0.10
3.0,3.05,3.25
  `;

  const result = parseCSVData(multiContent);
  assert.equal(result.isMultiSeries, true);
  assert.equal(result.detectedFormat, "blocks");
  assert.equal(result.series.length, 2);
  assert.ok(result.multiSeries);
  assert.equal(result.multiSeries.length, 2);
  assert.equal(result.multiSeries[0].name, "Synthetic Ref (Construct A)");
  assert.equal(result.multiSeries[1].name, "Synthetic Construct B (Low Potency)");
  assert.equal(result.series[0].seriesName, "Synthetic Ref (Construct A)");
  assert.equal(result.series[1].seriesName, "Synthetic Construct B (Low Potency)");
  assert.equal(result.multiSeries[0].standardRows.length, 2);
  assert.equal(result.multiSeries[1].standardRows.length, 2);

  // Verify primary result reuses multiSeries[0] / series[0] without re-parsing / regenerating IDs
  assert.equal(result.seriesName, "Synthetic Ref (Construct A)");
  assert.equal(result.blankSignals, result.multiSeries[0].blankSignals);
  assert.deepEqual(
    result.standards.map((r) => r.id),
    result.multiSeries[0].standardRows.map((r) => r.id)
  );
  assert.deepEqual(
    result.series[0].standardRows.map((r) => r.id),
    result.multiSeries[0].standardRows.map((r) => r.id)
  );

  // Verify row IDs are unique across series and not bare "1"
  const allIds = [
    ...result.series[0].standardRows.map((r) => r.id),
    ...result.series[1].standardRows.map((r) => r.id),
  ];
  assert.equal(new Set(allIds).size, allIds.length);
  for (const id of allIds) {
    assert.ok(id.startsWith("csv-"), `Expected unique csv-prefixed id, got ${id}`);
  }
}

/**
 * Tests European semicolon-delimited CSV with comma decimal separators and dot-thousands.
 */
function _testEuropeanCSVAndTSV(): void {
  const europeanContent = `
Concentration;Signals
0;0,07;0,13;0,08
0,001;0,08;0,15
1,5;2,5;2,7
1.000,50;4,80;4,95
1.000.000,25;5,00;5,05
`;
  const result = parseCSVData(europeanContent);
  assert.equal(result.blankSignals, "0.07, 0.13, 0.08");
  assert.equal(result.standards.length, 4);
  assert.deepEqual(
    result.standards.map((s) => s.conc),
    ["0.001", "1.5", "1000.50", "1000000.25"]
  );
  assert.equal(result.standards[1].signals, "2.5, 2.7");
  assert.equal(result.standards[2].signals, "4.8, 4.95");
  assert.equal(result.standards[3].signals, "5, 5.05");

  // European Excel TSV (CSV-02): decimal commas in tab-delimited cells must NOT truncate or turn <1 into blanks
  const europeanTSV =
    "0,0\t0,02\t0,03\n0,05\t0,12\t0,14\n1,5\t2,35\t2,45\n1.000,50\t4,90\t5,01";
  const tsvRes = parseCSVData(europeanTSV);
  assert.equal(tsvRes.blankSignals, "0.02, 0.03");
  assert.equal(tsvRes.standards.length, 3);
  assert.deepEqual(
    tsvRes.standards.map((s) => s.conc),
    ["0.05", "1.5", "1000.50"]
  );
  assert.equal(tsvRes.standards[0].signals, "0.12, 0.14");
  assert.equal(tsvRes.standards[1].signals, "2.35, 2.45");
  assert.equal(tsvRes.standards[2].signals, "4.9, 5.01");

  // Quoted European decimal commas inside comma-delimited CSV
  const quotedEuroCSV = `
Concentration,Rep1,Rep2
"0,0","0,05","0,06"
"0,05","0,12","0,14"
"1,5","2,35","2,45"
`;
  const quotedEuroRes = parseCSVData(quotedEuroCSV);
  assert.equal(quotedEuroRes.blankSignals, "0.05, 0.06");
  assert.equal(quotedEuroRes.standards.length, 2);
  assert.equal(quotedEuroRes.standards[0].conc, "0.05");
  assert.equal(quotedEuroRes.standards[0].signals, "0.12, 0.14");
  assert.equal(quotedEuroRes.standards[1].conc, "1.5");
  assert.equal(quotedEuroRes.standards[1].signals, "2.35, 2.45");
}

/**
 * Tests RFC 4180 quoted commas, English thousands, escaped quotes, stray semicolons,
 * multiline quoted cells, UTF-8 BOM, and CR-only (`\r`) line endings (CSV-05, CSV-08).
 */
function _testRFC4180AndLineEndings(): void {
  // RFC 4180 quoted English thousands ("1,000","1,250" and "1,250.50") + stray ';' inside quoted blank label
  const quotedCSV = `\uFEFFConcentration,Rep1,Rep2
"Blank; PBS",0.05,0.06
"1,000","1,250","1,300"
"1,250.50","2,500.25","2,600.75"
`;
  const quotedRes = parseCSVData(quotedCSV);
  assert.equal(quotedRes.blankSignals, "0.05, 0.06");
  assert.equal(quotedRes.standards.length, 2);
  assert.equal(quotedRes.standards[0].conc, "1000");
  assert.equal(quotedRes.standards[0].signals, "1250, 1300");
  assert.equal(quotedRes.standards[1].conc, "1250.50");
  assert.equal(quotedRes.standards[1].signals, "2500.25, 2600.75");

  // Escaped double quotes "" and multiline quoted cells in stacked CSV
  const escapedAndMultiline =
    'Series,Conc,Signal\r\n"Construct ""Alpha""",0,0.05\r\n"Construct ""Alpha""",1.0,1.2\r\n"Construct\r\nBeta","Blank\nPBS",0.08\r\n"Construct\r\nBeta",1.0,2.4';
  const escRes = parseCSVData(escapedAndMultiline);
  assert.equal(escRes.isMultiSeries, true);
  assert.equal(escRes.detectedFormat, "stacked");
  assert.equal(escRes.series.length, 2);
  assert.equal(escRes.series[0].seriesName, 'Construct "Alpha"');
  assert.equal(escRes.series[0].blankSignals, "0.05");
  assert.equal(escRes.series[0].standardRows[0].signals, "1.2");
  assert.equal(escRes.series[1].seriesName, "Construct Beta");
  assert.equal(escRes.series[1].blankSignals, "0.08");
  assert.equal(escRes.series[1].standardRows[0].signals, "2.4");

  // Legacy Mac CR-only (\r) line endings (CSV-08)
  const crOnlyCSV =
    "Concentration,Rep1,Rep2\r0,0.05,0.06\r0.1,0.45,0.52\r1.0,1.20,1.30";
  const crRes = parseCSVData(crOnlyCSV);
  assert.equal(crRes.blankSignals, "0.05, 0.06");
  assert.equal(crRes.standards.length, 2);
  assert.deepEqual(
    crRes.standards.map((s) => s.conc),
    ["0.1", "1.0"]
  );

  // Comment line with an unmatched quote must NOT swallow subsequent data rows
  const commentWithUnmatchedQuote = `# Lab note: "preliminary run\nConc,Signal\n0,0.05\n1.0,1.25`;
  const quoteCommentRes = parseCSVData(commentWithUnmatchedQuote);
  assert.equal(quoteCommentRes.blankSignals, "0.05");
  assert.equal(quoteCommentRes.standards.length, 1);
  assert.equal(quoteCommentRes.standards[0].conc, "1.0");
}

/**
 * Tests single `# Series:` header extraction and tight blank label matching (CSV-07).
 * Note: Bare `"Control"` and `"Ctrl"` were intentionally removed as blank matches per CSV-07
 * because positive/high controls (`Control_Pos`, `Ctrl_10uM`, `Control 100`) must never pollute blanks.
 */
function _testSingleSeriesAndBlankLabels(): void {
  const singleSeriesContent = `
# Series: Monoclonal Antibody Batch 4
Concentration,Signals
0,0.05,0.06
1.0,1.2,1.3
`;
  const singleResult = parseCSVData(singleSeriesContent);
  assert.equal(singleResult.isMultiSeries, false);
  assert.equal(singleResult.detectedFormat, "blocks");
  assert.equal(singleResult.seriesName, "Monoclonal Antibody Batch 4");
  assert.equal(singleResult.multiSeries, undefined);
  assert.equal(singleResult.blankSignals, "0.05, 0.06");
  assert.equal(singleResult.standards.length, 1);

  const blankLabelsLines = [
    "Concentration,Signal1,Signal2",
    "Blank,0.01,0.02",
    "Blanks,0.03",
    "Blank 1,0.035",
    "Background,0.04",
    "Bkg,0.05",
    "BG,0.055",
    "Zero,0.06",
    "Buffer,0.062",
    "PBS,0.064",
    "Vehicle,0.066",
    "No_Analyte,0.068",
    "Neg,0.069",
    "Neg_Ctrl,0.07",
    "Negative Control,0.072",
    "Ctrl_Neg,0.075",
    "Ctrl_0,0.08",
    "0 nM,0.085",
    "0.0,0.10",
    "0e0,0.11",
    // Ambiguous/positive controls & non-blank labels that MUST be rejected (CSV-07):
    "Control,9.01",
    "Ctrl,9.02",
    "Ctrl_10uM,9.03",
    "Control_Pos,9.04",
    "Control 100,9.05",
    "Control 05,9.06",
    "Controller_A,9.07",
    "Positive Control,9.08",
    "Pos_Ctrl,9.09",
    "0h,9.10",
    "0m,9.11",
    "0.5,1.25,1.30",
  ];
  const blockResult = parseSingleSeriesBlock(blankLabelsLines);
  assert.equal(
    blockResult.blankSignals,
    "0.01, 0.02, 0.03, 0.035, 0.04, 0.05, 0.055, 0.06, 0.062, 0.064, 0.066, 0.068, 0.069, 0.07, 0.072, 0.075, 0.08, 0.085, 0.1, 0.11"
  );
  assert.equal(blockResult.standardRows.length, 1);
  assert.equal(blockResult.standardRows[0].conc, "0.5");
  assert.equal(blockResult.standards?.length, 1);
}

/**
 * Tests strict full-token numeric validation rejecting metadata, dates, units, hex, overflow, and underflow (CSV-06).
 */
function _testStrictNumericRejection(): void {
  const csvWithGarbageTokens = `
Concentration,Signal1,Signal2
0h,1.0,2.0
4PL R2,0.9985,0.9990
2026-12-18,3.1,3.2
10 nM,4.1,4.2
10 uM,5.1,5.2
0x10,6.1,6.2
Infinity,7.1,7.2
1e-500,8.1,8.2
1e500,9.1,9.2
0,0.05,1e-500,0x10,0.06
.5,0.42,10 nM,2026-12-18,0.48
+2.0,1.80,1.90
`;
  const res = parseCSVData(csvWithGarbageTokens);
  assert.equal(res.blankSignals, "0.05, 0.06");
  assert.equal(res.standards.length, 2);
  assert.deepEqual(
    res.standards.map((s) => s.conc),
    ["0.5", "2.0"]
  );
  assert.equal(res.standards[0].signals, "0.42, 0.48");
  assert.equal(res.standards[1].signals, "1.8, 1.9");
}

/**
 * Tests Wide multi-series column formats and verifies single-series headers are NOT mis-split (CSV-04).
 */
function _testWideMultiSeriesFormats(): void {
  // 1. Standard _Rep suffix with staggered missing values
  const wideRepCSV = `
Conc,Series1_Rep1,Series1_Rep2,Series2_Rep1,Series2_Rep2
0,0.06,0.08,0.07,0.09
0.001,0.08,0.09,,
0.1,0.85,0.92,0.35,0.38
10,,,4.15,4.35
`;
  const res1 = parseCSVData(wideRepCSV);
  assert.equal(res1.isMultiSeries, true);
  assert.equal(res1.detectedFormat, "wide");
  assert.equal(res1.series.length, 2);
  assert.equal(res1.series[0].seriesName, "Series1");
  assert.equal(res1.series[0].blankSignals, "0.06, 0.08");
  assert.deepEqual(
    res1.series[0].standardRows.map((r) => r.conc),
    ["0.001", "0.1"]
  );
  assert.equal(res1.series[1].seriesName, "Series2");
  assert.equal(res1.series[1].blankSignals, "0.07, 0.09");
  assert.deepEqual(
    res1.series[1].standardRows.map((r) => r.conc),
    ["0.1", "10"]
  );
  assert.ok(res1.multiSeries && res1.multiSeries.length === 2);

  // 2. Parenthesized/bracketed replicate suffixes: `Conc, Assay A (Rep 1), Assay A (Rep 2), Assay B (Rep 1)`
  const wideParenCSV = `
Conc,Assay A (Rep 1),Assay A (Rep 2),Assay B (Rep 1)
Blank,0.05,0.06,0.09
1.0,1.20,1.30,2.40
`;
  const res2 = parseCSVData(wideParenCSV);
  assert.equal(res2.isMultiSeries, true);
  assert.equal(res2.detectedFormat, "wide");
  assert.equal(res2.series.length, 2);
  assert.equal(res2.series[0].seriesName, "Assay A");
  assert.equal(res2.series[0].blankSignals, "0.05, 0.06");
  assert.equal(res2.series[0].standardRows[0].signals, "1.2, 1.3");
  assert.equal(res2.series[1].seriesName, "Assay B");
  assert.equal(res2.series[1].blankSignals, "0.09");
  assert.equal(res2.series[1].standardRows[0].signals, "2.4");

  // 3. Repeated identical column names: `Conc, Wildtype, Wildtype, Mutant, Mutant`
  const wideRepeatedCSV = `
Conc,Wildtype,Wildtype,Mutant,Mutant
0,0.04,0.05,0.07,0.08
0.5,1.10,1.15,0.60,0.65
`;
  const res3 = parseCSVData(wideRepeatedCSV);
  assert.equal(res3.isMultiSeries, true);
  assert.equal(res3.detectedFormat, "wide");
  assert.equal(res3.series.length, 2);
  assert.equal(res3.series[0].seriesName, "Wildtype");
  assert.equal(res3.series[0].blankSignals, "0.04, 0.05");
  assert.equal(res3.series[1].seriesName, "Mutant");
  assert.equal(res3.series[1].blankSignals, "0.07, 0.08");

  // 4. Delimited numeric suffixes with >=2 distinct non-generic prefixes (`WT_1, WT_2, Mut_1, Mut_2`)
  const wideNumericSuffixCSV = `
Conc,WT_1,WT_2,Mut_1,Mut_2
0,0.05,0.06,0.08,0.09
1,2.0,2.1,1.1,1.2
`;
  const res4 = parseCSVData(wideNumericSuffixCSV);
  assert.equal(res4.isMultiSeries, true);
  assert.equal(res4.detectedFormat, "wide");
  assert.deepEqual(
    res4.series.map((s) => s.seriesName),
    ["WT", "Mut"]
  );

  // 5. Single-series headers (`Conc, Rep1, Rep2, Rep3` & `Conc, Signal_1, Signal_2, Signal_3`) MUST remain single-series
  const singleRepsCSV = `
Conc,Rep1,Rep2,Rep3
0,0.05,0.06,0.07
1.0,1.1,1.2,1.3
`;
  const singleRepsRes = parseCSVData(singleRepsCSV);
  assert.equal(singleRepsRes.isMultiSeries, false);
  assert.equal(singleRepsRes.detectedFormat, "single");
  assert.equal(singleRepsRes.series.length, 1);
  assert.equal(singleRepsRes.blankSignals, "0.05, 0.06, 0.07");

  const singleSignalsCSV = `
Conc,Signal_1,Signal_2,Signal_3
0,0.05,0.06,0.07
1.0,1.1,1.2,1.3
`;
  const singleSignalsRes = parseCSVData(singleSignalsCSV);
  assert.equal(singleSignalsRes.isMultiSeries, false);
  assert.equal(singleSignalsRes.detectedFormat, "single");
  assert.equal(singleSignalsRes.series.length, 1);
  assert.equal(singleSignalsRes.standards[0].signals, "1.1, 1.2, 1.3");
}

/**
 * Tests Stacked / Long multi-series table formats in various column orders and with numeric series IDs (CSV-04).
 */
function _testStackedMultiSeriesFormats(): void {
  // 1. Standard `Series, Conc, Rep1, Rep2, Rep3`
  const stackedCSV = `
Series,Conc,Rep1,Rep2,Rep3
Construct A,0,0.06,0.08,0.07
Construct A,0.1,0.85,0.92,0.81
Construct B,0,0.08,0.10,0.09
Construct B,0.1,0.35,0.38,0.32
,0.5,9.99,9.99,9.99
`;
  const res1 = parseCSVData(stackedCSV);
  assert.equal(res1.isMultiSeries, true);
  assert.equal(res1.detectedFormat, "stacked");
  assert.equal(res1.series.length, 2);
  assert.equal(res1.series[0].seriesName, "Construct A");
  assert.equal(res1.series[0].blankSignals, "0.06, 0.08, 0.07");
  assert.equal(res1.series[0].standardRows[0].signals, "0.85, 0.92, 0.81");
  assert.equal(res1.series[1].seriesName, "Construct B");
  assert.equal(res1.series[1].blankSignals, "0.08, 0.1, 0.09");
  assert.equal(res1.series[1].standardRows[0].signals, "0.35, 0.38, 0.32");

  // 2. Alternative column order `Conc, Sample, Signal` with replicate aggregation
  const stackedAltOrder = `
Conc (nM),Sample,Signal
0,Alpha,0.05
0,Alpha,0.06
1.0,Alpha,1.25
1.0,Alpha,1.35
0,Beta,0.09
1.0,Beta,2.45
`;
  const res2 = parseCSVData(stackedAltOrder);
  assert.equal(res2.isMultiSeries, true);
  assert.equal(res2.detectedFormat, "stacked");
  assert.equal(res2.series.length, 2);
  assert.equal(res2.series[0].seriesName, "Alpha");
  assert.equal(res2.series[0].blankSignals, "0.05, 0.06");
  assert.equal(res2.series[0].standardRows[0].signals, "1.25, 1.35");
  assert.equal(res2.series[1].seriesName, "Beta");
  assert.equal(res2.series[1].blankSignals, "0.09");
  assert.equal(res2.series[1].standardRows[0].signals, "2.45");

  // 3. Numeric series IDs (`1`, `2`) when header explicitly has `Series` column
  const stackedNumericIds = `
Series,Conc,Rep1,Rep2
1,0,0.05,0.06
1,1.0,1.2,1.3
2,0,0.08,0.09
2,1.0,2.2,2.3
`;
  const res3 = parseCSVData(stackedNumericIds);
  assert.equal(res3.isMultiSeries, true);
  assert.equal(res3.detectedFormat, "stacked");
  assert.deepEqual(
    res3.series.map((s) => s.seriesName),
    ["1", "2"]
  );
  assert.equal(res3.series[0].blankSignals, "0.05, 0.06");
  assert.equal(res3.series[1].standardRows[0].signals, "2.2, 2.3");
}

/**
 * Tests `# Series:` edge cases: pre-header rows preserved, empty blocks filtered,
 * empty `# SERIES:` fallback naming, `# FitMethod:` round-trip, and leaderboard skipping (CSV-10).
 */
function _testSeriesBlockEdgeCases(): void {
  // 1. Pre-header data rows preserved + empty block filtered + `# FitMethod:` round-trip
  const preHeaderAndFitMethod = `
Concentration,Signals
0,0.05,0.06
1.0,1.2,1.3

# Series: Empty Block Should Be Filtered
Concentration,Signals

# Series: Curve B
# FitMethod: 5pl
Concentration,Signals
0,0.08,0.09
2.0,2.5,2.6
`;
  const res1 = parseCSVData(preHeaderAndFitMethod);
  assert.equal(res1.isMultiSeries, true);
  assert.equal(res1.detectedFormat, "blocks");
  assert.equal(res1.series.length, 2);
  assert.equal(res1.series[0].seriesName, "Untitled Series 1");
  assert.equal(res1.series[0].blankSignals, "0.05, 0.06");
  assert.equal(res1.series[1].seriesName, "Curve B");
  assert.equal(res1.series[1].fitMethod, "5pl");
  assert.equal(res1.multiSeries?.[1].fitMethod, "5pl");

  // 2. All-empty `# Series:` blocks must NOT create empty series (returns series: [])
  const allEmptyBlocks = `
# Series: A
Concentration,Signals
# Series: B
Concentration,Signals
`;
  const resEmpty = parseCSVData(allEmptyBlocks);
  assert.equal(resEmpty.isMultiSeries, false);
  assert.equal(resEmpty.series.length, 0);
  assert.equal(resEmpty.multiSeries, undefined);
  assert.equal(resEmpty.blankSignals, "");
  assert.equal(resEmpty.standards.length, 0);

  // 3. Exported multi-curve audit report with leaderboard AND unnamed curves (`# SERIES: `)
  const exportedAuditReport = `
# ===================================================
# BIOASSAY LOD FITTER - MULTI-CURVE AUDIT REPORT (v0.9.0)
# ===================================================
App Version,v0.9.0
Total Curves,2

# ===================================================
# COMPARATIVE SENSITIVITY LEADERBOARD
# ===================================================
Curve Name,Fitted Model,LOD (Conc),LOD 95% CI Low,LOD 95% CI High,R2,AICc,Sensitivity vs Ref
"0",4PL,4.61e-2,3.12e-2,6.80e-2,0.9998,-42.15,"Reference"
"Blank",5PL,1.20e-1,8.50e-2,1.69e-1,0.9995,-38.40,"2.60× higher"

# ===================================================
# SERIES: 
# ===================================================
# FitMethod: 5pl
Concentration,Signals
0,0.06,0.09,0.07
0.1,0.85,0.92,0.81

# ===================================================
# SERIES:   
# ===================================================
# FitMethod: linear
Concentration,Signals
0,0.08,0.10
0.1,0.35,0.38
`;
  const reportRes = parseCSVData(exportedAuditReport);
  assert.equal(reportRes.isMultiSeries, true);
  assert.equal(reportRes.detectedFormat, "blocks");
  assert.equal(reportRes.series.length, 2);
  assert.equal(reportRes.series[0].seriesName, "Untitled Series 1");
  assert.equal(reportRes.series[0].fitMethod, "5pl");
  assert.equal(reportRes.series[0].blankSignals, "0.06, 0.09, 0.07");
  assert.equal(reportRes.series[0].standardRows.length, 1);
  assert.equal(reportRes.series[1].seriesName, "Untitled Series 2");
  assert.equal(reportRes.series[1].fitMethod, "linear");
  assert.equal(reportRes.series[1].blankSignals, "0.08, 0.1");
  assert.equal(reportRes.series[1].standardRows.length, 1);
}

/**
 * Tests stack-overflow safety on 150,000+ replicate rows (SEC-02).
 */
function _testLargeDatasetNoStackOverflow(): void {
  const rowCount = 150_000;
  const lines: string[] = new Array(rowCount + 2);
  lines[0] = "Concentration,Signal";
  for (let i = 0; i < rowCount; i += 1) {
    lines[i + 1] = i % 2 === 0 ? "0,0.05" : "1.0,1.25";
  }
  lines[rowCount + 1] = "";

  const result = parseCSVData(lines.join("\n"));
  assert.equal(result.isMultiSeries, false);
  assert.equal(result.standards.length, 1);
  assert.equal(result.standards[0].conc, "1.0");
  // 75,000 blank replicates + 75,000 standard replicates parsed without stack overflow
  assert.equal(result.blankSignals.split(", ").length, 75_000);
  assert.equal(result.standards[0].signals.split(", ").length, 75_000);
}

/**
 * Tests failure, empty, and malformed inputs to verify resilient non-throwing behavior.
 */
function _testMalformedAndFailureInputs(): void {
  const expectedEmpty = {
    isMultiSeries: false,
    series: [],
    detectedFormat: "single",
    blankSignals: "",
    standards: [],
  };
  assert.deepEqual(parseCSVData(""), expectedEmpty);
  assert.deepEqual(parseCSVData("   \n\t  \r\n  "), expectedEmpty);
  assert.deepEqual(parseSingleSeriesBlock([]), {
    blankSignals: "",
    standardRows: [],
    standards: [],
  });

  // Comments-only input
  assert.deepEqual(parseCSVData("# Comment 1\n# Comment 2"), expectedEmpty);

  // Malformed rows: single column, negative concentrations, non-numeric signals, Infinity/NaN
  const malformedCSV = `
SingleColumnOnly
-2.5,0.4,0.5
0,NaN,invalid,--
0.5,NaN,0.42,err,Infinity,-Infinity,0.48
2.0,not_a_number,N/A
  `;
  const result = parseCSVData(malformedCSV);
  assert.equal(result.blankSignals, "");
  assert.equal(result.standards.length, 1);
  assert.equal(result.standards[0].conc, "0.5");
  assert.equal(result.standards[0].signals, "0.42, 0.48");
}

/**
 * Runs all CSV parser unit tests.
 */
function _runAllCSVParserTests(): void {
  _testSimpleCSV();
  _testTSVExcelClipboard();
  _testLongFormatCSV();
  _testMetadataAndQuotedRows();
  _testMultiSeriesCSV();
  _testEuropeanCSVAndTSV();
  _testRFC4180AndLineEndings();
  _testSingleSeriesAndBlankLabels();
  _testStrictNumericRejection();
  _testWideMultiSeriesFormats();
  _testStackedMultiSeriesFormats();
  _testSeriesBlockEdgeCases();
  _testLargeDatasetNoStackOverflow();
  _testMalformedAndFailureInputs();
  console.log("All CSV parser unit tests completed successfully!");
}

_runAllCSVParserTests();
