/// <reference types="node" />
import assert from "node:assert/strict";
import {
  calculateAdvancedLoD,
  computeAssayQualityChecks,
  computeReplicateStats,
  computeSensitivityFoldChange,
  generateSerialDilutionRows,
  hasHighReplicateCV,
  parseSignalNumbers,
  tinv,
} from "./calculations";
import {
  BLANK_CV_WARNING_THRESHOLD,
  DEMO_PRESETS,
  STANDARD_CV_WARNING_THRESHOLD,
  type StandardRow,
  type WeightingMode,
} from "../constants";

/**
 * Verifies exact `tinv` across closed-form `df = 1, 2`, fractional `df`, large `df`,
 * strict monotonicity across `p = 0.975`, and `NaN` on invalid inputs (`STAT-09`).
 */
function _testTinvNormalEdgeAndFailure(): void {
  // Normal: exact critical values for df = 2
  assert.ok(Math.abs(tinv(0.95, 2) - 2.9199855803537256) < 1e-12);
  assert.ok(Math.abs(tinv(0.975, 2) - 4.302652729749464) < 1e-12);
  assert.ok(Math.abs(tinv(0.05, 2) + 2.9199855803537256) < 1e-12);
  assert.ok(Math.abs(tinv(0.025, 2) + 4.302652729749464) < 1e-12);

  // Exact tail quantiles for df = 2 where Cornish-Fisher failed (-19% to -46%)
  // Closed form for df = 2: (2p - 1) / sqrt(2p(1 - p))
  const exactT99Df2 = (2 * 0.99 - 1) / Math.sqrt(2 * 0.99 * 0.01); // ~6.964556734
  const exactT999Df2 = (2 * 0.999 - 1) / Math.sqrt(2 * 0.999 * 0.001); // ~22.32712477
  assert.ok(Math.abs(tinv(0.99, 2) - exactT99Df2) < 1e-11);
  assert.ok(Math.abs(tinv(0.999, 2) - exactT999Df2) < 1e-11);

  // Edge: df = 1 exact Cauchy formula
  const cauchy90 = tinv(0.9, 1);
  assert.ok(Math.abs(cauchy90 - Math.tan(Math.PI * 0.4)) < 1e-12);

  // Edge: fractional df = 0.5 (exact t_{0.975, 0.5} = 164.5576734804889)
  const tFrac = tinv(0.975, 0.5);
  assert.ok(Number.isFinite(tFrac) && Math.abs(tFrac - 164.5576734804889) < 1e-9);

  // Strict monotonicity right across the old 1e-4 table discontinuity around p = 0.975
  const tBelow = tinv(0.9748, 2);
  const tExact = tinv(0.975, 2);
  const tAbove = tinv(0.9752, 2);
  assert.ok(tBelow < tExact && tExact < tAbove);

  // Edge: large df central and symmetric lower/upper tails
  const zCentral = tinv(0.8, 50);
  const zLowerTail = tinv(0.01, 50);
  const zUpperTail = tinv(0.99, 50);
  assert.ok(zCentral > 0.8 && zCentral < 0.9);
  assert.ok(Math.abs(zLowerTail + zUpperTail) < 1e-11);

  // Failure / invalid inputs return NaN
  assert.ok(Number.isNaN(tinv(0.95, 0)));
  assert.ok(Number.isNaN(tinv(0.95, -5)));
  assert.ok(Number.isNaN(tinv(0, 5)));
  assert.ok(Number.isNaN(tinv(1, 5)));
  assert.ok(Number.isNaN(tinv(NaN, 5)));
  assert.ok(Number.isNaN(tinv(0.95, Infinity)));
  console.log("✓ _testTinvNormalEdgeAndFailure passed!");
}

/**
 * Verifies standard 4PL Limit of Detection calculation, zero-blank inclusion in fit (`STAT-06`),
 * and full Delta Method 95% CI.
 */
function _testStandardLODCalculation(): void {
  const blanks = [0.07, 0.13, 0.08, 0.1];
  const standards = [
    { concentration: 0.1, readout: 0.15 },
    { concentration: 0.1, readout: 0.17 },
    { concentration: 1.0, readout: 1.25 },
    { concentration: 1.0, readout: 1.35 },
    { concentration: 10.0, readout: 4.5 },
    { concentration: 10.0, readout: 4.6 },
  ];

  const result = calculateAdvancedLoD(blanks, standards, "4pl");
  assert.ok(Number.isFinite(result.lodConc) && result.lodConc > 0);
  assert.ok(result.lc > result.meanBlank);
  assert.ok(result.ld > result.lc);
  assert.ok(Number.isFinite(result.lodCI.low) && Number.isFinite(result.lodCI.high));
  assert.ok(result.lodCI.low > 0 && result.lodCI.low < result.lodConc && result.lodCI.high > result.lodConc);

  // Blanks (x = 0) are included in curve fitting (STAT-06)
  assert.equal(result.fit.actualX.length, blanks.length + standards.length);
  assert.equal(result.fit.actualX.filter((x) => x === 0).length, blanks.length);
  assert.equal(result.weighting, "none");
  assert.equal(result.sdPooling, "all");
  console.log("✓ _testStandardLODCalculation passed!");
}

/**
 * Verifies competitive (decreasing response) bioassay detection limits across linear and offset Langmuir (`STAT-12`).
 */
function _testCompetitiveAssayCalculation(): void {
  const blanks = [4.8, 4.9, 5.0];
  const standards = [
    { concentration: 0.1, readout: 4.5 },
    { concentration: 1.0, readout: 2.5 },
    { concentration: 10.0, readout: 0.8 },
    { concentration: 50.0, readout: 0.2 },
  ];

  const linRes = calculateAdvancedLoD(blanks, standards, "linear");
  assert.equal(linRes.isDecreasing, true);
  assert.ok(linRes.lc < linRes.meanBlank);
  assert.ok(linRes.ld < linRes.lc);

  const langRes = calculateAdvancedLoD(blanks, standards, "langmuir");
  assert.equal(langRes.isDecreasing, true);
  assert.ok(langRes.lc < langRes.meanBlank);
  assert.ok(langRes.ld < langRes.lc);
  assert.ok(Number.isFinite(langRes.lodConc) && langRes.lodConc > 0);

  // Severe Hook Effect on a sandwich assay must NOT flip polarity to decreasing (STAT-12)
  const hookRes = calculateAdvancedLoD(
    [0.08, 0.1, 0.12],
    [
      { concentration: 0.1, readout: 0.4 },
      { concentration: 1.0, readout: 2.5 },
      { concentration: 10.0, readout: 4.8 },
      { concentration: 100.0, readout: 0.02 },
    ],
    "linear"
  );
  assert.equal(hookRes.isDecreasing, false);
  assert.ok(hookRes.lc > hookRes.meanBlank);
  console.log("✓ _testCompetitiveAssayCalculation passed!");
}

/**
 * Verifies single-replicate fallback to unbiased RSE (`Math.sqrt(fit.mse)`), single-blank handling,
 * overparameterized model disqualification, out-of-bounds LOD, and positive log CI bounds (`STAT-07`, `STAT-10`).
 */
function _testLODEdgeAndFallbackCases(): void {
  const blanks = [0.08, 0.12, 0.1];
  const singleRepStandards = [
    { concentration: 0.1, readout: 0.15 },
    { concentration: 1.0, readout: 1.1 },
    { concentration: 10.0, readout: 4.8 },
  ];

  // Single replicate fallback to unbiased regression RSE = sqrt(fit.mse) (STAT-10)
  const singleRepResult = calculateAdvancedLoD(blanks, singleRepStandards, "linear");
  assert.ok(singleRepResult.sdPooled > 0);
  assert.equal(singleRepResult.sdPooled, singleRepResult.fit.metrics.rse);
  assert.ok(Math.abs(singleRepResult.sdPooled - Math.sqrt(singleRepResult.fit.mse)) < 1e-12);

  // Auto model selection disqualifies 4PL (k=4) and 5PL (k=5) when n=6 (aicc = Infinity for 4PL/5PL)
  const autoResult = calculateAdvancedLoD(blanks, singleRepStandards, "auto");
  assert.notEqual(autoResult.fit.method, "4pl");
  assert.notEqual(autoResult.fit.method, "5pl");

  // Saturated/unidentifiable fit fallback: when fit.metrics.rse is NaN (n <= k), falls back to sdBlank with dfBlank
  const satResult = calculateAdvancedLoD(
    [0.08, 0.12, 0.1],
    [
      { concentration: 1.0, readout: 1.5 },
      { concentration: 10.0, readout: 4.5 },
    ],
    "5pl"
  );
  assert.ok(Number.isNaN(satResult.fit.metrics.rse));
  assert.equal(satResult.sdPooled, satResult.sdBlank);

  // Single blank replicate -> sdBlank = 0 without division by zero
  const singleBlankResult = calculateAdvancedLoD([0.1], singleRepStandards, "linear");
  assert.equal(singleBlankResult.sdBlank, 0);

  // Out-of-bounds LD (exceeds upper plateau Top) -> lodConc and lodCI bounds are NaN
  const noisyHighSpreadBlanks = [0.05, 0.85, 0.45];
  const lowPlateauStandards = [
    { concentration: 0.1, readout: 0.55 },
    { concentration: 0.1, readout: 0.57 },
    { concentration: 1.0, readout: 0.85 },
    { concentration: 1.0, readout: 0.87 },
    { concentration: 10.0, readout: 0.98 },
    { concentration: 10.0, readout: 0.99 },
    { concentration: 100.0, readout: 1.0 },
    { concentration: 100.0, readout: 1.01 },
  ];
  const oobResult = calculateAdvancedLoD(noisyHighSpreadBlanks, lowPlateauStandards, "4pl");
  assert.ok(Number.isNaN(oobResult.lodConc));
  assert.ok(Number.isNaN(oobResult.lodCI.low) && Number.isNaN(oobResult.lodCI.high));

  // Strictly positive lower bound on log scale even with high blank variance
  const noisyBlanks = [0.01, 0.09, 0.05];
  const wideStandards = [
    { concentration: 0.01, readout: 0.06 },
    { concentration: 0.1, readout: 0.12 },
    { concentration: 1.0, readout: 1.05 },
    { concentration: 10.0, readout: 4.8 },
  ];
  const logCiResult = calculateAdvancedLoD(noisyBlanks, wideStandards, "auto");
  assert.ok(Number.isFinite(logCiResult.lodCI.low) && logCiResult.lodCI.low > 0);
  assert.ok(logCiResult.lodCI.low < logCiResult.lodConc && logCiResult.lodConc < logCiResult.lodCI.high);
  console.log("✓ _testLODEdgeAndFallbackCases passed!");
}

/**
 * Verifies Delta Method 95% CI propagation (`STAT-01`, `STAT-04`, `STAT-05`, `STAT-08`):
 * noisy blanks with exact standards, smooth monotonicity without jump discontinuity,
 * sub-pM femtomolar ordering, and high-concentration scale invariance.
 */
function _testDeltaMethodCIRegressions(): void {
  // STAT-01: exact standards + noisy blanks must produce a non-zero CI (propagating Var(L_D))
  const noisyBlankExactStd = calculateAdvancedLoD(
    [0.05, 0.45, 0.25],
    [
      { concentration: 0.1, readout: 0.35 },
      { concentration: 0.1, readout: 0.35 },
      { concentration: 1.0, readout: 1.25 },
      { concentration: 1.0, readout: 1.25 },
      { concentration: 10.0, readout: 10.25 },
      { concentration: 10.0, readout: 10.25 },
    ],
    "linear"
  );
  assert.ok(Number.isFinite(noisyBlankExactStd.lodConc) && noisyBlankExactStd.lodConc > 0);
  assert.ok(noisyBlankExactStd.lodCI.low > 0);
  assert.ok(noisyBlankExactStd.lodCI.low < noisyBlankExactStd.lodConc);
  assert.ok(noisyBlankExactStd.lodCI.high > noisyBlankExactStd.lodConc);

  // STAT-04: smooth monotonic CI bounds as blank noise grows (no piecewise jump discontinuity)
  let prevLow = 0;
  let prevHigh = 0;
  for (const delta of [0.1, 0.2, 0.3195, 0.3196, 0.3197, 0.3198, 0.4, 0.5]) {
    const r = calculateAdvancedLoD(
      [0.1 - delta, 0.1, 0.1 + delta],
      [
        { concentration: 0.1, readout: 0.2 },
        { concentration: 1.0, readout: 1.1 },
        { concentration: 10.0, readout: 10.1 },
        { concentration: 100.0, readout: 100.1 },
      ],
      "linear"
    );
    assert.ok(r.lodCI.low > 0 && r.lodCI.low < r.lodConc && r.lodConc < r.lodCI.high);
    if (prevLow > 0) {
      // No discontinuous jump > 2.5x across small noise increments
      assert.ok(r.lodCI.low / prevLow < 2.5 && prevLow / r.lodCI.low < 2.5);
      assert.ok(r.lodCI.high > prevHigh);
    }
    prevLow = r.lodCI.low;
    prevHigh = r.lodCI.high;
  }

  // STAT-05: sub-pM femtomolar assay (1e-14 M) -> strictly ordered 0 < low < lodConc < high (no 1e-12 floor)
  const fmScale = 1e-12;
  const fmStandards = [0.001, 0.003, 0.01, 0.03, 0.1, 0.3, 1, 3, 10, 30].flatMap((x) => {
    const mu = 0.09 + 4.9 / (1 + Math.pow(x, -1));
    return [
      { concentration: x * fmScale, readout: mu * 0.99 },
      { concentration: x * fmScale, readout: mu * 1.01 },
    ];
  });
  const fmRes = calculateAdvancedLoD([0.08, 0.1, 0.09], fmStandards, "4pl");
  assert.ok(fmRes.lodConc > 0 && fmRes.lodConc < 1e-12);
  assert.ok(fmRes.lodCI.low > 0 && fmRes.lodCI.low < fmRes.lodConc);
  assert.ok(fmRes.lodCI.high > fmRes.lodConc && fmRes.lodCI.high < 1e-12);

  // STAT-08: high-concentration viral titer (1e12 scale) computes real log-slope CI, not fabricated ±15%
  const hiScale = 1e12;
  const hiStandards = [0.01, 0.1, 1, 10, 100].flatMap((x) => {
    const mu = 0.09 + 4.9 * (x / (1 + x));
    return [
      { concentration: x * hiScale, readout: mu * 0.98 },
      { concentration: x * hiScale, readout: mu * 1.02 },
    ];
  });
  const hiRes = calculateAdvancedLoD([0.08, 0.1, 0.09], hiStandards, "4pl");
  assert.ok(Number.isFinite(hiRes.lodConc) && hiRes.lodConc > 1e9);
  assert.ok(hiRes.lodCI.low > 0 && hiRes.lodCI.low < hiRes.lodConc);
  assert.ok(hiRes.lodCI.high > hiRes.lodConc);
  // Must NOT be the old hardcoded ±15% fallback (0.85x / 1.15x)
  assert.ok(Math.abs(hiRes.lodCI.low / hiRes.lodConc - 0.85) > 0.05);
  assert.ok(Math.abs(hiRes.lodCI.high / hiRes.lodConc - 1.15) > 0.05);
  console.log("✓ _testDeltaMethodCIRegressions passed!");
}

/**
 * Verifies model selection fixes (`STAT-03`, `STAT-07`): exact fits, flat/dead assays,
 * distinct-concentration identifiability, and prototype-safe method lookup (`SEC-04`).
 */
function _testModelSelectionAndIdentifiability(): void {
  // STAT-03: exact linear curve (rss === 0) must select linear
  const exactLin = calculateAdvancedLoD(
    [1.0, 1.0, 1.0],
    [
      { concentration: 1, readout: 3.0 },
      { concentration: 2, readout: 5.0 },
      { concentration: 4, readout: 9.0 },
      { concentration: 8, readout: 17.0 },
    ],
    "auto"
  );
  assert.equal(exactLin.fit.method, "linear");
  assert.equal(exactLin.fit.metrics.r2, 1);

  // STAT-03: flat / dead assay must prefer linear and return NaN LOD (never fabricate LOD)
  const flatRes = calculateAdvancedLoD(
    [1.0, 1.0, 1.0],
    [
      { concentration: 0.1, readout: 1.0 },
      { concentration: 1.0, readout: 1.0 },
      { concentration: 10.0, readout: 1.0 },
      { concentration: 100.0, readout: 1.0 },
    ],
    "auto"
  );
  assert.equal(flatRes.fit.method, "linear");
  assert.ok(Number.isNaN(flatRes.lodConc));
  assert.ok(Number.isNaN(flatRes.lodCI.low) && Number.isNaN(flatRes.lodCI.high));

  // STAT-07: identifiability checks uniqueXCount >= k (2 std concs + blanks = 3 unique X, n = 9)
  const threeUniqueX = calculateAdvancedLoD(
    [0.09, 0.1, 0.11],
    [
      { concentration: 1.0, readout: 2.0 },
      { concentration: 1.0, readout: 2.1 },
      { concentration: 1.0, readout: 1.9 },
      { concentration: 10.0, readout: 4.8 },
      { concentration: 10.0, readout: 4.9 },
      { concentration: 10.0, readout: 4.7 },
    ],
    "auto"
  );
  assert.equal(threeUniqueX.fit.uniqueXCount, 3);
  assert.notEqual(threeUniqueX.fit.method, "4pl");
  assert.notEqual(threeUniqueX.fit.method, "5pl");

  // SEC-04: prototype property name passed as method must not throw or resolve Object.prototype
  const protoRes = calculateAdvancedLoD(
    [0.1, 0.12],
    [
      { concentration: 1, readout: 1.1 },
      { concentration: 2, readout: 2.1 },
      { concentration: 3, readout: 3.1 },
    ],
    "toString" as unknown as "auto"
  );
  assert.equal(protoRes.fit.method, protoRes.comparison.betterMethod);
  console.log("✓ _testModelSelectionAndIdentifiability passed!");
}

/**
 * Verifies opt-in heteroscedastic mode (`1/y²` IRLS + `low-conc` SD pooling, `STAT-02`)
 * and `heteroscedasticityRatio` diagnostics on built-in `DEMO_PRESETS[0]`.
 */
function _testHeteroscedasticMode(): void {
  const preset0Series = DEMO_PRESETS[0].series[0];
  const blanks = parseSignalNumbers(preset0Series.blankSignals);
  const standards = preset0Series.standardRows.flatMap((row) => {
    const conc = Number(row.conc);
    return parseSignalNumbers(row.signals).map((readout) => ({
      concentration: conc,
      readout,
    }));
  });

  const unw = calculateAdvancedLoD(blanks, standards, "auto");
  const het = calculateAdvancedLoD(blanks, standards, "auto", 0.05, 0.05, {
    weighting: "1/y2",
    sdPooling: "low-conc",
  });

  assert.equal(unw.weighting, "none");
  assert.equal(unw.sdPooling, "all");
  assert.equal(het.weighting, "1/y2");
  assert.equal(het.sdPooling, "low-conc");
  assert.ok(unw.heteroscedasticityRatio >= 3);
  assert.ok(het.sdPooled < unw.sdPooled * 0.25);
  assert.ok(het.lodConc < unw.lodConc * 0.5);
  assert.ok(het.lodCI.low > 0 && het.lodCI.low < het.lodConc && het.lodConc < het.lodCI.high);

  // QC warning fires in unweighted mode when heteroscedasticityRatio >= 3, cleared in 1/y2 mode
  const unwQc = computeAssayQualityChecks(unw, preset0Series.standardRows, preset0Series.blankSignals);
  const hetQc = computeAssayQualityChecks(het, preset0Series.standardRows, preset0Series.blankSignals);
  assert.ok(unwQc.some((w) => w.includes("heteroscedasticity")));
  assert.ok(!hetQc.some((w) => w.includes("heteroscedasticity")));

  // WeightingMode type export smoke check
  const modes: WeightingMode[] = ["unweighted", "heteroscedastic"];
  assert.equal(modes.length, 2);
  console.log("✓ _testHeteroscedasticMode passed!");
}

/**
 * Verifies empty-blank, invalid alpha/beta, and IEEE-754 key-grouping protections (`STAT-13`).
 */
function _testInputValidationAndNumericGrouping(): void {
  const stds = [
    { concentration: 0.1 + 0.2, readout: 0.5 },
    { concentration: 0.3, readout: 0.7 },
    { concentration: 1.0, readout: 2.0 },
    { concentration: 1.0, readout: 2.0 },
    { concentration: 10.0, readout: 5.0 },
    { concentration: 10.0, readout: 5.0 },
  ];

  // IEEE-754 equivalent concentrations (0.1 + 0.2 vs 0.3) must merge into a single replicate group
  const grouped = calculateAdvancedLoD([0.08, 0.1, 0.12], stds, "linear");
  // SumSq at 0.3 = (0.5-0.6)^2 + (0.7-0.6)^2 = 0.02, df = 1 + 1 + 1 = 3 -> sdPooled = sqrt(0.02 / 3)
  assert.ok(Math.abs(grouped.sdPooled - Math.sqrt(0.02 / 3)) < 1e-12);

  // Empty blanks -> NaN blank stats, LC, LD, LOD, CI
  const emptyBlanks = calculateAdvancedLoD([], stds, "linear");
  assert.ok(Number.isNaN(emptyBlanks.meanBlank));
  assert.ok(Number.isNaN(emptyBlanks.sdBlank));
  assert.ok(Number.isNaN(emptyBlanks.lc));
  assert.ok(Number.isNaN(emptyBlanks.ld));
  assert.ok(Number.isNaN(emptyBlanks.lodConc));
  assert.ok(Number.isNaN(emptyBlanks.lodCI.low) && Number.isNaN(emptyBlanks.lodCI.high));

  // Invalid alpha or beta (<= 0, >= 1, NaN) -> NaN LC, LD, LOD, CI
  for (const [a, b] of [
    [0, 0.05],
    [1, 0.05],
    [-0.1, 0.05],
    [NaN, 0.05],
    [0.05, 0],
    [0.05, 1],
    [0.05, Infinity],
  ]) {
    const res = calculateAdvancedLoD([0.08, 0.1, 0.12], stds, "linear", a, b);
    assert.ok(Number.isNaN(res.lc));
    assert.ok(Number.isNaN(res.ld));
    assert.ok(Number.isNaN(res.lodConc));
    assert.ok(Number.isNaN(res.lodCI.low) && Number.isNaN(res.lodCI.high));
  }
  console.log("✓ _testInputValidationAndNumericGrouping passed!");
}

/**
 * Verifies `computeSensitivityFoldChange` across reference, symmetric equal tolerance,
 * higher/lower, overflow capping, and invalid inputs (`STAT-13`).
 */
function _testSensitivityFoldChange(): void {
  assert.equal(computeSensitivityFoldChange(0.05, 0.05, true), "1.0× (Ref)");
  assert.equal(computeSensitivityFoldChange(0.0501, 0.05, false), "1.0× (Equal)");
  // Symmetric log-ratio tolerance: (1, 1.0099) and (1.0099, 1) both equal; (1, 1.011) and (1.011, 1) both non-equal
  assert.equal(computeSensitivityFoldChange(1.0, 1.0099, false), "1.0× (Equal)");
  assert.equal(computeSensitivityFoldChange(1.0099, 1.0, false), "1.0× (Equal)");
  assert.equal(computeSensitivityFoldChange(1.0, 1.011, false), "1.01× higher");
  assert.equal(computeSensitivityFoldChange(1.011, 1.0, false), "1.01× lower");

  assert.equal(computeSensitivityFoldChange(0.025, 0.05, false), "2.00× higher");
  assert.equal(computeSensitivityFoldChange(0.0025, 0.05, false), "20.0× higher");
  assert.equal(computeSensitivityFoldChange(0.15, 0.05, false), "3.00× lower");
  assert.equal(computeSensitivityFoldChange(0.75, 0.05, false), "15.0× lower");

  // Extreme ratios never overflow to "Infinity×"
  assert.equal(computeSensitivityFoldChange(1e-300, 1e300, false), ">10⁶× higher");
  assert.equal(computeSensitivityFoldChange(1e300, 1e-300, false), ">10⁶× lower");
  assert.equal(computeSensitivityFoldChange(1e-8, 1, false), ">10⁶× higher");

  assert.equal(computeSensitivityFoldChange(NaN, 0.05, false), "—");
  assert.equal(computeSensitivityFoldChange(-1, 0.05, false), "—");
  assert.equal(computeSensitivityFoldChange(0.05, 0, false), "—");
  console.log("✓ _testSensitivityFoldChange passed!");
}

/**
 * Verifies `parseSignalNumbers`, `computeReplicateStats`, and `hasHighReplicateCV` (`CSV-09`, `UI-09`).
 */
function _testReplicateParsingAndStats(): void {
  assert.deepEqual(parseSignalNumbers("0.12, 0.15, 0.18"), [0.12, 0.15, 0.18]);
  // Semicolon and tab delimiters + scientific notation (CSV-09)
  assert.deepEqual(parseSignalNumbers("0.12; 0.15\t1.8e-1"), [0.12, 0.15, 0.18]);
  // Reject non-finite, partial-numeric, and hex tokens strictly
  assert.deepEqual(parseSignalNumbers("Infinity, -Infinity, NaN, 12abc, 0x10, 1e400, 0.5"), [0.5]);
  assert.deepEqual(parseSignalNumbers(""), []);
  assert.deepEqual(parseSignalNumbers("  , abc ; \t "), []);

  const stats3 = computeReplicateStats("1.0, 2.0, 3.0");
  assert.ok(stats3 !== null);
  assert.equal(stats3.n, 3);
  assert.equal(stats3.mean, 2.0);
  assert.equal(stats3.sd, 1.0);
  assert.equal(stats3.cv, 50.0);

  const statsSingle = computeReplicateStats("4.2");
  assert.deepEqual(statsSingle, { n: 1, mean: 4.2, sd: 0, cv: 0 });

  const statsZeroMean = computeReplicateStats("-1, 1");
  assert.ok(statsZeroMean !== null);
  assert.equal(statsZeroMean.mean, 0);
  assert.equal(statsZeroMean.cv, 0);

  assert.equal(computeReplicateStats(""), null);

  // hasHighReplicateCV shared predicate (UI-09, STAT-11)
  assert.equal(hasHighReplicateCV("0.2, 0.8", STANDARD_CV_WARNING_THRESHOLD, 0.1), true);
  assert.equal(hasHighReplicateCV("0.2, 0.8", STANDARD_CV_WARNING_THRESHOLD, 0), false);
  assert.equal(hasHighReplicateCV("0.2, 0.8", STANDARD_CV_WARNING_THRESHOLD, -1), false);
  assert.equal(hasHighReplicateCV("-0.2, -0.8", STANDARD_CV_WARNING_THRESHOLD, 1.0), false);
  assert.equal(hasHighReplicateCV("1e-12, 2e-12", STANDARD_CV_WARNING_THRESHOLD, 1.0), false);
  assert.equal(hasHighReplicateCV("0.01, 0.25", BLANK_CV_WARNING_THRESHOLD), true);
  assert.equal(hasHighReplicateCV("0.05, 0.06", BLANK_CV_WARNING_THRESHOLD), false);
  console.log("✓ _testReplicateParsingAndStats passed!");
}

/**
 * Verifies `computeAssayQualityChecks` for clean homoscedastic fits, poor R², unresolved LOD,
 * grouped duplicate-row CV%, and statistical Hook Effect detection (`STAT-11`).
 */
function _testAssayQualityChecks(): void {
  assert.deepEqual(computeAssayQualityChecks(null, [], "0.05, 0.06"), []);

  // Clean homoscedastic fit -> 0 warnings
  const cleanRows: StandardRow[] = [
    { id: "r1", conc: "0.1", signals: "0.20, 0.21" },
    { id: "r2", conc: "1.0", signals: "1.50, 1.51" },
    { id: "r3", conc: "10.0", signals: "4.50, 4.51" },
  ];
  const cleanStandards = [
    { concentration: 0.1, readout: 0.2 },
    { concentration: 0.1, readout: 0.21 },
    { concentration: 1.0, readout: 1.5 },
    { concentration: 1.0, readout: 1.51 },
    { concentration: 10.0, readout: 4.5 },
    { concentration: 10.0, readout: 4.51 },
  ];
  const cleanRes = calculateAdvancedLoD([0.05, 0.06], cleanStandards, "langmuir");
  assert.deepEqual(computeAssayQualityChecks(cleanRes, cleanRows, "0.05, 0.06"), []);

  // Trigger all warning categories: low R², high blank CV, high standard CV, and Hook Effect
  const hookRows: StandardRow[] = [
    { id: "h1", conc: "0.1", signals: "0.2, 0.8" }, // High standard CV
    { id: "h2", conc: "1.0", signals: "4.5, 4.6" },
    { id: "h3", conc: "10.0", signals: "1.2, 1.3" }, // Hook drop at high conc
  ];
  const hookStandards = [
    { concentration: 0.1, readout: 0.2 },
    { concentration: 0.1, readout: 0.8 },
    { concentration: 1.0, readout: 4.5 },
    { concentration: 1.0, readout: 4.6 },
    { concentration: 10.0, readout: 1.2 },
    { concentration: 10.0, readout: 1.3 },
  ];
  const hookRes = calculateAdvancedLoD([0.01, 0.25], hookStandards, "linear");
  const warnings = computeAssayQualityChecks(hookRes, hookRows, "0.01, 0.25");
  assert.ok(warnings.some((w) => w.includes("Poor fit quality")));
  assert.ok(warnings.some((w) => w.includes("High blank replicate variance")));
  assert.ok(warnings.some((w) => w.includes("High replicate variance at concentration 0.1")));
  assert.ok(warnings.some((w) => w.includes("Hook Effect")));

  // Duplicate rows at the same concentration must be grouped before CV & Hook checks (STAT-11)
  const dupRows: StandardRow[] = [
    { id: "d1", conc: "0.1", signals: "0.20, 0.21" },
    { id: "d2", conc: "1.0", signals: "1.0" },
    { id: "d3", conc: "1.0", signals: "2.2" }, // Split across duplicate rows -> CV = 53%
    { id: "d4", conc: "10.0", signals: "4.50, 4.51" },
  ];
  const dupRes = calculateAdvancedLoD(
    [0.05, 0.06],
    [
      { concentration: 0.1, readout: 0.2 },
      { concentration: 0.1, readout: 0.21 },
      { concentration: 1.0, readout: 1.0 },
      { concentration: 1.0, readout: 2.2 },
      { concentration: 10.0, readout: 4.5 },
      { concentration: 10.0, readout: 4.51 },
    ],
    "langmuir"
  );
  const dupWarnings = computeAssayQualityChecks(dupRes, dupRows, "0.05, 0.06");
  assert.ok(dupWarnings.some((w) => w.includes("High replicate variance at concentration 1")));
  assert.ok(!dupWarnings.some((w) => w.includes("Hook Effect")));

  // Unresolved (NaN) LOD emits explicit warning (STAT-11)
  const flatRes = calculateAdvancedLoD(
    [1.0, 1.0, 1.0],
    [
      { concentration: 0.1, readout: 1.0 },
      { concentration: 1.0, readout: 1.0 },
      { concentration: 10.0, readout: 1.0 },
    ],
    "auto"
  );
  const flatWarnings = computeAssayQualityChecks(
    flatRes,
    [
      { id: "f1", conc: "0.1", signals: "1.0" },
      { id: "f2", conc: "1.0", signals: "1.0" },
      { id: "f3", conc: "10.0", signals: "1.0" },
    ],
    "1.0, 1.0, 1.0"
  );
  assert.ok(flatWarnings.some((w) => w.includes("LOD could not be determined")));

  // Gradual 20% Hook Effect drop at high concentration is detected
  const gradualHookRows: StandardRow[] = [
    { id: "g1", conc: "0.01", signals: "0.15, 0.16, 0.15" },
    { id: "g2", conc: "0.1", signals: "0.80, 0.82, 0.79" },
    { id: "g3", conc: "1", signals: "3.20, 3.25, 3.18" },
    { id: "g4", conc: "10", signals: "4.95, 5.02, 4.98" },
    { id: "g5", conc: "100", signals: "3.95, 4.02, 3.98" }, // ~20% drop from peak 4.98
  ];
  const gradualStandards = gradualHookRows.flatMap((row) =>
    parseSignalNumbers(row.signals).map((readout) => ({
      concentration: Number(row.conc),
      readout,
    }))
  );
  const gradualRes = calculateAdvancedLoD([0.05, 0.06, 0.05], gradualStandards, "4pl");
  const gradualWarnings = computeAssayQualityChecks(gradualRes, gradualHookRows, "0.05, 0.06, 0.05");
  assert.ok(gradualWarnings.some((w) => w.includes("Hook Effect")));
  console.log("✓ _testAssayQualityChecks passed!");
}

/**
 * Verifies `generateSerialDilutionRows` for normal dilution/multiplication, adaptive precision on close
 * factors, unique row IDs, and `assert.throws` on invalid/fractional/overflow parameters (`STAT-13`).
 */
function _testGenerateSerialDilutionRows(): void {
  const dilutionRows = generateSerialDilutionRows({
    startConcentration: 100,
    dilutionFactor: 10,
    steps: 4,
    direction: "dilution",
  });
  assert.equal(dilutionRows.length, 4);
  assert.deepEqual(
    dilutionRows.map((r) => r.conc),
    ["0.1", "1", "10", "100"]
  );
  assert.equal(new Set(dilutionRows.map((r) => r.id)).size, 4);
  assert.ok(dilutionRows.every((r) => r.id.startsWith("dil-")));

  const serialRows = generateSerialDilutionRows({
    startConcentration: 0.5,
    dilutionFactor: 2,
    steps: 3,
    direction: "serial",
  });
  assert.deepEqual(
    serialRows.map((r) => r.conc),
    ["0.5", "1", "2"]
  );

  // Close dilution factor (1.0005) adapts precision so formatted concentrations remain strictly distinct
  const closeRows = generateSerialDilutionRows({
    startConcentration: 10,
    dilutionFactor: 1.0005,
    steps: 5,
    direction: "dilution",
  });
  assert.equal(new Set(closeRows.map((r) => r.conc)).size, 5);
  for (let i = 1; i < closeRows.length; i++) {
    assert.ok(Number(closeRows[i].conc) > Number(closeRows[i - 1].conc));
  }

  // Failure cases must throw descriptive Errors
  assert.throws(
    () =>
      generateSerialDilutionRows({
        startConcentration: 0,
        dilutionFactor: 2,
        steps: 4,
        direction: "dilution",
      }),
    /Invalid starting concentration/
  );
  assert.throws(
    () =>
      generateSerialDilutionRows({
        startConcentration: 10,
        dilutionFactor: 1,
        steps: 4,
        direction: "dilution",
      }),
    /Invalid dilution factor/
  );
  assert.throws(
    () =>
      generateSerialDilutionRows({
        startConcentration: 10,
        dilutionFactor: 2,
        steps: 0,
        direction: "dilution",
      }),
    /Invalid step count/
  );
  assert.throws(
    () =>
      generateSerialDilutionRows({
        startConcentration: 10,
        dilutionFactor: 2,
        steps: 3.5,
        direction: "dilution",
      }),
    /Invalid step count/
  );
  assert.throws(
    () =>
      generateSerialDilutionRows({
        startConcentration: 10,
        dilutionFactor: 2,
        steps: 51,
        direction: "dilution",
      }),
    /Invalid step count/
  );
  // Overflow to Infinity throws descriptive error
  assert.throws(
    () =>
      generateSerialDilutionRows({
        startConcentration: 1e200,
        dilutionFactor: 1e20,
        steps: 10,
        direction: "serial",
      }),
    /out-of-range concentration/
  );
  // Underflow to 0 throws descriptive error
  assert.throws(
    () =>
      generateSerialDilutionRows({
        startConcentration: 1e-250,
        dilutionFactor: 1e20,
        steps: 10,
        direction: "dilution",
      }),
    /out-of-range concentration/
  );
  console.log("✓ _testGenerateSerialDilutionRows passed!");
}

/**
 * Verifies all `DEMO_PRESETS` row IDs are unique across presets and series (`UI-08`).
 */
function _testDemoPresetUniqueRowIds(): void {
  const seen = new Set<string>();
  for (const preset of DEMO_PRESETS) {
    for (const series of preset.series) {
      for (const row of series.standardRows) {
        assert.ok(!/^\d+$/.test(row.id), `Expected prefixed row id, got "${row.id}"`);
        assert.ok(!seen.has(row.id), `Duplicate row id "${row.id}" in DEMO_PRESETS`);
        seen.add(row.id);
      }
    }
  }
  console.log("✓ _testDemoPresetUniqueRowIds passed!");
}

/**
 * Executes all unit tests for `calculations.ts`.
 */
function _runAllCalculationTests(): void {
  _testTinvNormalEdgeAndFailure();
  _testStandardLODCalculation();
  _testCompetitiveAssayCalculation();
  _testLODEdgeAndFallbackCases();
  _testDeltaMethodCIRegressions();
  _testModelSelectionAndIdentifiability();
  _testHeteroscedasticMode();
  _testInputValidationAndNumericGrouping();
  _testSensitivityFoldChange();
  _testReplicateParsingAndStats();
  _testAssayQualityChecks();
  _testGenerateSerialDilutionRows();
  _testDemoPresetUniqueRowIds();
  console.log("All calculations and LOD statistical engine unit tests completed successfully!");
}

_runAllCalculationTests();
