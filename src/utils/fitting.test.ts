/// <reference types="node" />
import assert from "node:assert/strict";
import { DEMO_PRESETS, type FitModelName } from "../constants";
import {
  PARAM_NAMES,
  fitData,
  getParameterDisplayLabel,
  invertFittedSignal,
  type FitResult,
} from "./fitting";
import { tinv } from "./tDistribution";

/**
 * Helper to parse comma-separated numbers from DEMO_PRESETS rows.
 */
function _parseNums(str: string): number[] {
  return str
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((v) => Number.isFinite(v));
}

/**
 * Helper to invert a small symmetric positive-definite matrix (k <= 5) for independent test verification.
 */
function _invertSmallMatrix(mat: number[][]): number[][] {
  const n = mat.length;
  const aug: number[][] = mat.map((row, i) => {
    const idRow = new Array<number>(n).fill(0);
    idRow[i] = 1;
    return [...row, ...idRow];
  });
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(aug[r][col]) > Math.abs(aug[pivotRow][col])) pivotRow = r;
    }
    [aug[col], aug[pivotRow]] = [aug[pivotRow], aug[col]];
    const pivot = aug[col][col];
    for (let j = 0; j < 2 * n; j++) aug[col][j] /= pivot;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = aug[r][col];
      for (let j = 0; j < 2 * n; j++) aug[r][j] -= factor * aug[col][j];
    }
  }
  return aug.map((row) => row.slice(n));
}

/**
 * Verifies canonical parameter name constants in `PARAM_NAMES` and `getParameterDisplayLabel`.
 */
function _testParamNamesConstants(): void {
  assert.equal(PARAM_NAMES.SLOPE, "Slope (m)");
  assert.equal(PARAM_NAMES.INTERCEPT, "Intercept (b)");
  assert.equal(PARAM_NAMES.BASELINE, "Baseline (y0)");
  assert.equal(PARAM_NAMES.BMAX, "Bmax");
  assert.equal(PARAM_NAMES.KD, "Kd");
  assert.equal(PARAM_NAMES.BOTTOM, "Bottom (a)");
  assert.equal(PARAM_NAMES.HILL_SLOPE, "Hill Slope (b)");
  assert.equal(PARAM_NAMES.EC50, "EC50 (c)");
  assert.equal(PARAM_NAMES.TOP, "Top (d)");
  assert.equal(PARAM_NAMES.ASYMMETRY, "Asymmetry (g)");

  // Increasing 4PL keeps canonical labels
  const incX = [0.01, 0.1, 1, 10, 100];
  const incY = incX.map((x) => 5 + (0.1 - 5) / (1 + x));
  const incFit = fitData(incX, incY, "4pl");
  assert.equal(getParameterDisplayLabel(PARAM_NAMES.BOTTOM, incFit), PARAM_NAMES.BOTTOM);
  assert.equal(getParameterDisplayLabel(PARAM_NAMES.TOP, incFit), PARAM_NAMES.TOP);

  // Decreasing (competitive) 4PL/5PL flips Bottom/Top display labels
  const decY = incX.map((x) => 0.1 + (5 - 0.1) / (1 + x));
  const decFit4 = fitData(incX, decY, "4pl");
  assert.equal(getParameterDisplayLabel(PARAM_NAMES.BOTTOM, decFit4), "Top / Y₀ (a)");
  assert.equal(getParameterDisplayLabel(PARAM_NAMES.TOP, decFit4), "Bottom / Y∞ (d)");
  assert.equal(getParameterDisplayLabel(PARAM_NAMES.EC50, decFit4), PARAM_NAMES.EC50);

  const decFit5 = fitData(incX, decY, "5pl");
  assert.equal(getParameterDisplayLabel(PARAM_NAMES.BOTTOM, decFit5), "Top / Y₀ (a)");
  assert.equal(getParameterDisplayLabel(PARAM_NAMES.TOP, decFit5), "Bottom / Y∞ (d)");

  // Linear / Langmuir pass through unchanged
  const linFit = fitData(incX, decY, "linear");
  assert.equal(getParameterDisplayLabel(PARAM_NAMES.SLOPE, linFit), PARAM_NAMES.SLOPE);
  console.log("✓ _testParamNamesConstants passed!");
}

/**
 * Verifies normal linear model fitting, metrics, derivatives, Student-t CI, and analytical inversion
 * (including tiny-slope viral-titer linear assays for MATH-12).
 */
function _testLinearFitAndInversion(): void {
  const x = [0.1, 0.5, 1.0, 2.0, 5.0, 10.0];
  const y = x.map((xi, idx) => 2.5 * xi + 0.2 + (idx % 2 === 0 ? 0.005 : -0.005));

  const fit = fitData(x, y, "linear");
  assert.equal(fit.method, "linear");
  assert.equal(fit.fitSucceeded, true);
  assert.equal(fit.k, 2);
  assert.equal(fit.uniqueXCount, 6);
  assert.ok(Math.abs(fit.parameters[PARAM_NAMES.SLOPE] - 2.5) < 0.02);
  assert.ok(Math.abs(fit.parameters[PARAM_NAMES.INTERCEPT] - 0.2) < 0.02);
  assert.ok(fit.metrics.r2 > 0.999);
  assert.ok(Number.isFinite(fit.metrics.rss) && fit.metrics.rss > 0);
  assert.ok(Number.isFinite(fit.metrics.rse) && Math.abs(fit.metrics.rse - Math.sqrt(fit.mse)) < 1e-12);
  assert.ok(Number.isFinite(fit.metrics.aicc));
  assert.ok(Number.isFinite(fit.metrics.bic));
  assert.ok(fit.predictDeriv(3.0) > 2.4);

  const pred = fit.predict(2.0);
  const se = fit.getSE(2.0);
  const ci = fit.getCI(2.0);
  const expectedMargin = tinv(0.975, x.length - 2) * se;
  assert.ok(se > 0 && Number.isFinite(se));
  assert.ok(Math.abs(ci.high - pred - expectedMargin) < 1e-12);
  assert.ok(Math.abs(pred - ci.low - expectedMargin) < 1e-12);
  assert.ok(ci.low <= pred && pred <= ci.high);

  const targetSignal = fit.predict(3.5);
  const invertedX = invertFittedSignal(fit, targetSignal);
  assert.ok(Math.abs(invertedX - 3.5) < 1e-9);

  // MATH-12: Valid viral-titer linear assay with slope = 1e-13 must invert accurately
  const viralX = [1e11, 5e11, 1e12, 5e12, 1e13, 5e13];
  const viralY = viralX.map((xi) => 1e-13 * xi + 0.05);
  const viralFit = fitData(viralX, viralY, "linear");
  assert.equal(viralFit.fitSucceeded, true);
  assert.ok(Math.abs(viralFit.parameters[PARAM_NAMES.SLOPE] - 1e-13) < 1e-24);
  const invViral = invertFittedSignal(viralFit, 1e-13 * 2.5e12 + 0.05);
  assert.ok(Math.abs(invViral - 2.5e12) / 2.5e12 < 1e-9);

  // Decreasing linear assay
  const decLinY = x.map((xi) => 10 - 0.8 * xi);
  const decLinFit = fitData(x, decLinY, "linear");
  assert.equal(decLinFit.fitSucceeded, true);
  assert.ok(Math.abs(invertFittedSignal(decLinFit, 10 - 0.8 * 4.0) - 4.0) < 1e-9);
  console.log("✓ _testLinearFitAndInversion passed!");
}

/**
 * Verifies 3-parameter offset Langmuir fitting (MATH-05): zero-background, non-zero background,
 * competitive/decreasing (`bmax < 0`), boundary predictions, exact `dfdx(0)`, and signal inversion.
 */
function _testLangmuirFitAndInversion(): void {
  const x = [0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0];
  const y = x.map((xi, idx) => (5.0 * xi) / (1.5 + xi) + (idx % 2 === 0 ? 0.01 : -0.01));

  const fit = fitData(x, y, "langmuir");
  assert.equal(fit.method, "langmuir");
  assert.equal(fit.fitSucceeded, true);
  assert.equal(fit.k, 3);
  assert.ok(fit.metrics.r2 > 0.995);
  const y0 = fit.parameters[PARAM_NAMES.BASELINE];
  const bmax = fit.parameters[PARAM_NAMES.BMAX];
  const kd = fit.parameters[PARAM_NAMES.KD];
  assert.equal(fit.predict(0), y0);
  assert.equal(fit.predict(-1), y0);
  assert.equal(fit.predict(Infinity), y0 + bmax);
  assert.ok(Math.abs(fit.predictDeriv(0) - bmax / kd) < 1e-12);
  assert.ok(fit.predictDeriv(1.0) > 0);

  const targetSignal = fit.predict(2.0);
  const invertedX = invertFittedSignal(fit, targetSignal);
  assert.ok(Math.abs(invertedX - 2.0) < 1e-6);

  // Non-zero background assay (bg = 0.50 OD) — previously caused 7.56x LOD inflation
  const xBg = [0, 0, 0, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0];
  const yBg = xBg.map((xi) => 0.5 + (4.5 * xi) / (1.2 + xi));
  const bgFit = fitData(xBg, yBg, "langmuir");
  assert.equal(bgFit.fitSucceeded, true);
  assert.ok(bgFit.metrics.r2 > 0.999999);
  assert.ok(Math.abs(bgFit.parameters[PARAM_NAMES.BASELINE] - 0.5) < 1e-6);
  assert.ok(Math.abs(bgFit.parameters[PARAM_NAMES.BMAX] - 4.5) < 1e-5);
  assert.ok(Math.abs(bgFit.parameters[PARAM_NAMES.KD] - 1.2) < 1e-5);
  assert.ok(Math.abs(invertFittedSignal(bgFit, bgFit.predict(0.08)) - 0.08) < 1e-6);

  // Competitive / decreasing Langmuir (bmax < 0)
  const yComp = xBg.map((xi) => 4.8 - (4.2 * xi) / (0.9 + xi));
  const compFit = fitData(xBg, yComp, "langmuir");
  assert.equal(compFit.fitSucceeded, true);
  assert.ok(compFit.metrics.r2 > 0.999999);
  assert.ok(Math.abs(compFit.parameters[PARAM_NAMES.BASELINE] - 4.8) < 1e-6);
  assert.ok(Math.abs(compFit.parameters[PARAM_NAMES.BMAX] - -4.2) < 1e-5);
  assert.ok(Math.abs(compFit.parameters[PARAM_NAMES.KD] - 0.9) < 1e-5);
  assert.ok(Math.abs(invertFittedSignal(compFit, compFit.predict(0.4)) - 0.4) < 1e-6);
  assert.ok(Number.isNaN(invertFittedSignal(compFit, 5.0)));
  assert.ok(Number.isNaN(invertFittedSignal(compFit, 0.2)));
  console.log("✓ _testLangmuirFitAndInversion passed!");
}

/**
 * Verifies 4PL sigmoidal fitting, asymptote behavior, `dfdx(0)` at `b = 1` vs `b > 1` (MATH-14),
 * high-x gradient stability at `x = 1e32` (MATH-09), and analytical inversion.
 */
function _test4PLFitAndInversion(): void {
  const x = [0.001, 0.01, 0.03, 0.1, 0.3, 1.0, 3.0, 10.0, 30.0];
  const y = x.map((xi, idx) => {
    const clean = 5.0 + (0.1 - 5.0) / (1 + Math.pow(xi / 0.8, 1.15));
    return clean + (idx % 2 === 0 ? 0.01 : -0.01);
  });

  const fit = fitData(x, y, "4pl");
  assert.equal(fit.method, "4pl");
  assert.equal(fit.fitSucceeded, true);
  assert.equal(fit.k, 4);
  assert.ok(fit.metrics.r2 > 0.998);
  assert.equal(fit.predict(0), fit.parameters[PARAM_NAMES.BOTTOM]);
  assert.equal(fit.predict(Infinity), fit.parameters[PARAM_NAMES.TOP]);
  assert.equal(fit.predictDeriv(0), 0);
  assert.ok(fit.predictDeriv(0.8) > 0);

  const targetSignal = fit.predict(1.25);
  const invertedX = invertFittedSignal(fit, targetSignal);
  assert.ok(Math.abs(invertedX - 1.25) < 1e-6);

  // MATH-09: At x = 1e32 where (x/c)^b overflows, dD must be 1 (not 0), preserving upper-asymptote SE/CI
  const seHuge = fit.getSE(1e32);
  const expectedTopSE = Math.sqrt(fit.cov[3][3]);
  assert.ok(Number.isFinite(seHuge) && seHuge > 0);
  assert.ok(Math.abs(seHuge - expectedTopSE) / expectedTopSE < 1e-12);
  const ciHuge = fit.getCI(1e32);
  assert.ok(ciHuge.high - ciHuge.low > 0);

  // MATH-14: Exact right-derivative dfdx(0) when b === 1 is (d - a) / c
  const xB1 = [0, 0.01, 0.1, 0.5, 1, 2, 10, 100];
  const yB1 = xB1.map((xi) => 5.0 + (0.2 - 5.0) / (1 + xi / 1.5));
  const fitB1 = fitData(xB1, yB1, "4pl");
  assert.ok(Math.abs(fitB1.parameters[PARAM_NAMES.HILL_SLOPE] - 1) < 1e-12);
  assert.ok(Math.abs(fitB1.predictDeriv(0) - (5.0 - 0.2) / 1.5) < 1e-9);
  console.log("✓ _test4PLFitAndInversion passed!");
}

/**
 * Verifies Gottschalk & Dunn (2005) true-EC50 5PL reparameterization (MATH-02),
 * Demo Preset 4 true EC50, cancellation-free near-bottom inversion (MATH-13),
 * and `dfdx(0)` at `b = 1` (MATH-14).
 */
function _test5PLFitAndInversion(): void {
  const x = [0.005, 0.02, 0.1, 0.5, 2.0, 10.0, 50.0, 200.0];
  const y = x.map((xi, idx) => {
    const clean = 5.0 + (0.12 - 5.0) / Math.pow(1 + Math.pow(xi / 1.8, 1.05), 1.25);
    return clean + (idx % 2 === 0 ? 0.01 : -0.01);
  });

  const fit = fitData(x, y, "5pl");
  assert.equal(fit.method, "5pl");
  assert.equal(fit.fitSucceeded, true);
  assert.equal(fit.k, 5);
  assert.ok(fit.metrics.r2 > 0.998);
  assert.equal(fit.predict(0), fit.parameters[PARAM_NAMES.BOTTOM]);
  assert.equal(fit.predict(Infinity), fit.parameters[PARAM_NAMES.TOP]);
  assert.equal(fit.predictDeriv(0), 0);

  // MATH-02: True EC50 invariant: f(EC50) === (a + d) / 2 to < 1e-10
  const a = fit.parameters[PARAM_NAMES.BOTTOM];
  const d = fit.parameters[PARAM_NAMES.TOP];
  const ec50 = fit.parameters[PARAM_NAMES.EC50];
  assert.ok(Math.abs(fit.predict(ec50) - 0.5 * (a + d)) < 1e-10);

  // Verify true EC50 across strongly asymmetric curves (g = 2.5 and g = 0.4)
  for (const gTrue of [2.5, 0.4]) {
    const m = Math.expm1(Math.LN2 / gTrue);
    const xs = [0, 0.001, 0.005, 0.02, 0.1, 0.5, 1.5, 3.0, 8.0, 25.0, 100.0, 400.0];
    const ys = xs.map((xi) =>
      xi === 0 ? 0.1 : 5.0 + (0.1 - 5.0) / Math.pow(1 + m * Math.pow(xi / 2.2, 1.3), gTrue)
    );
    const f5 = fitData(xs, ys, "5pl");
    assert.equal(f5.fitSucceeded, true);
    assert.ok(f5.metrics.r2 > 0.999999);
    const ec50Fit = f5.parameters[PARAM_NAMES.EC50];
    assert.ok(Math.abs(ec50Fit - 2.2) < 1e-4, `Expected EC50=2.2 for g=${gTrue}, got ${ec50Fit}`);
    assert.ok(
      Math.abs(
        f5.predict(ec50Fit) -
          0.5 * (f5.parameters[PARAM_NAMES.BOTTOM] + f5.parameters[PARAM_NAMES.TOP])
      ) < 1e-10
    );
    assert.ok(Math.abs(f5.parameters[PARAM_NAMES.ASYMMETRY] - gTrue) < 1e-3);
  }

  // MATH-02: Built-in Demo Preset 4 ("Asymmetric 5PL Assay") must report true EC50 ~ 3.516 (not 8.362!)
  const preset4 = DEMO_PRESETS[3].series[0];
  const p4X: number[] = [];
  const p4Y: number[] = [];
  for (const row of preset4.standardRows) {
    const c = Number(row.conc);
    for (const s of _parseNums(row.signals)) {
      p4X.push(c);
      p4Y.push(s);
    }
  }
  const p4Fit5 = fitData(p4X, p4Y, "5pl");
  assert.equal(p4Fit5.fitSucceeded, true);
  assert.ok(p4Fit5.metrics.r2 > 0.999);
  const p4Ec50 = p4Fit5.parameters[PARAM_NAMES.EC50];
  assert.ok(
    p4Ec50 > 3.2 && p4Ec50 < 3.9,
    `Demo Preset 4 true EC50 should be ~3.516, got ${p4Ec50}`
  );
  assert.ok(
    Math.abs(
      p4Fit5.predict(p4Ec50) -
        0.5 * (p4Fit5.parameters[PARAM_NAMES.BOTTOM] + p4Fit5.parameters[PARAM_NAMES.TOP])
    ) < 1e-10
  );

  const targetSignal = fit.predict(2.5);
  const invertedX = invertFittedSignal(fit, targetSignal);
  assert.ok(Math.abs(invertedX - 2.5) < 1e-6);

  // MATH-13: Cancellation-free 5PL inversion near bottom asymptote (a + 1e-15 when g = 5)
  const nearBottomFit: FitResult = {
    ...fit,
    fitSucceeded: true,
    parameters: {
      [PARAM_NAMES.BOTTOM]: 0.0,
      [PARAM_NAMES.HILL_SLOPE]: 1.0,
      [PARAM_NAMES.EC50]: 2.0,
      [PARAM_NAMES.TOP]: 5.0,
      [PARAM_NAMES.ASYMMETRY]: 5.0,
    },
  };
  const invNearBottom = invertFittedSignal(nearBottomFit, 1e-15);
  assert.ok(Number.isFinite(invNearBottom) && invNearBottom > 0);
  // Check analytical asymptotic value: for tiny dy = y - a, dy / (d - a) ≈ g * m(g) * (x / c)
  const m5 = Math.expm1(Math.LN2 / 5.0);
  const expectedNearX = (2.0 * (1e-15 / 5.0)) / (5.0 * m5);
  assert.ok(Math.abs(invNearBottom - expectedNearX) / expectedNearX < 1e-10);

  // MATH-14: Exact 5PL right-derivative dfdx(0) when b === 1 is (d - a) * g * m(g) / c
  const m2 = Math.expm1(Math.LN2 / 2.0);
  const x5B1 = [0, 0.01, 0.1, 0.5, 1, 2, 10, 100];
  const y5B1 = x5B1.map((xi) =>
    xi === 0 ? 0.2 : 5.0 + (0.2 - 5.0) / Math.pow(1 + m2 * (xi / 1.5), 2.0)
  );
  const fit5B1 = fitData(x5B1, y5B1, "5pl");
  assert.ok(Math.abs(fit5B1.parameters[PARAM_NAMES.HILL_SLOPE] - 1) < 1e-12);
  assert.ok(Math.abs(fit5B1.predictDeriv(0) - ((5.0 - 0.2) * 2.0 * m2) / 1.5) < 1e-8);
  console.log("✓ _test5PLFitAndInversion passed!");
}

/**
 * Verifies scale-invariant nonlinear optimization across 36+ orders of magnitude (MATH-01),
 * tiny signals (`1e-6`), steep 4PL (`b = 10`), and strict 5PL nesting (`RSS(5PL) <= RSS(4PL)`)
 * on built-in Demo Preset 2 `Sample 2`.
 */
function _testMultiScaleAndExtremeOptimization(): void {
  const baseX = [0.001, 0.003, 0.01, 0.03, 0.1, 0.3, 1, 3, 10, 30, 100, 300];

  // Concentration scales from attomolar (1e-18) through fM, pM, nM, to viral titer (1e9)
  for (const xScale of [1e-18, 1e-15, 1e-12, 1e-9, 1e-3, 1e6, 1e9]) {
    const xs = baseX.map((xi) => xi * xScale);
    const trueEc50 = 0.8 * xScale;
    const ys4 = xs.map((xi) => 5.0 + (0.1 - 5.0) / (1 + Math.pow(xi / trueEc50, 1.2)));

    const f4 = fitData(xs, ys4, "4pl");
    assert.equal(f4.fitSucceeded, true, `4PL failed at scale ${xScale}`);
    assert.ok(f4.metrics.r2 > 0.99999, `4PL R2=${f4.metrics.r2} at scale ${xScale}`);
    assert.ok(
      Math.abs(f4.parameters[PARAM_NAMES.EC50] - trueEc50) / trueEc50 < 1e-4,
      `4PL EC50 wrong at scale ${xScale}: ${f4.parameters[PARAM_NAMES.EC50]} vs ${trueEc50}`
    );

    const f5 = fitData(xs, ys4, "5pl");
    assert.equal(f5.fitSucceeded, true, `5PL failed at scale ${xScale}`);
    assert.ok(f5.metrics.r2 > 0.99999, `5PL R2=${f5.metrics.r2} at scale ${xScale}`);
    assert.ok(f5.metrics.rss <= f4.metrics.rss + 1e-24);

    const ysLang = xs.map((xi) => 0.15 + (4.8 * xi) / (trueEc50 + xi));
    const fLang = fitData(xs, ysLang, "langmuir");
    assert.equal(fLang.fitSucceeded, true, `Langmuir failed at scale ${xScale}`);
    assert.ok(fLang.metrics.r2 > 0.99999);
    assert.ok(Math.abs(fLang.parameters[PARAM_NAMES.KD] - trueEc50) / trueEc50 < 1e-4);
  }

  // Tiny signal scale (1e-6) — previously exited LM at 0 iterations due to absolute errorTolerance = 1e-7
  const tinyY = baseX.map((xi) => 1e-6 * (5.0 + (0.1 - 5.0) / (1 + Math.pow(xi / 0.8, 1.3))));
  const tiny4 = fitData(baseX, tinyY, "4pl");
  assert.equal(tiny4.fitSucceeded, true);
  assert.ok(tiny4.metrics.r2 > 0.99999);
  assert.ok(Math.abs(tiny4.parameters[PARAM_NAMES.EC50] - 0.8) < 1e-4);
  assert.ok(Math.abs(tiny4.parameters[PARAM_NAMES.TOP] - 5e-6) < 1e-9);

  // Steep 4PL curve (b = 10) — previously diverged to rss = 2060, R² = 0.665
  const steepX = [0.01, 0.05, 0.2, 0.5, 0.7, 0.85, 0.95, 1.0, 1.05, 1.15, 1.3, 2.0, 5.0, 20.0];
  const steepY = steepX.map((xi) => 5.0 + (0.1 - 5.0) / (1 + Math.pow(xi / 1.0, 10)));
  const steep4 = fitData(steepX, steepY, "4pl");
  assert.equal(steep4.fitSucceeded, true);
  assert.ok(steep4.metrics.r2 > 0.9999, `Steep 4PL R2=${steep4.metrics.r2}`);
  assert.ok(Math.abs(steep4.parameters[PARAM_NAMES.HILL_SLOPE] - 10) < 0.05);
  assert.ok(Math.abs(steep4.parameters[PARAM_NAMES.EC50] - 1.0) < 1e-3);

  // Built-in Demo Preset 2 `Sample 2`: strictly nested 5PL MUST have RSS(5PL) <= RSS(4PL)
  const sample2 = DEMO_PRESETS[1].series[2];
  assert.equal(sample2.name, "Sample 2");
  const s2X: number[] = [];
  const s2Y: number[] = [];
  for (const row of sample2.standardRows) {
    const c = Number(row.conc);
    for (const s of _parseNums(row.signals)) {
      s2X.push(c);
      s2Y.push(s);
    }
  }
  const s2Fit4 = fitData(s2X, s2Y, "4pl");
  const s2Fit5 = fitData(s2X, s2Y, "5pl");
  assert.equal(s2Fit4.fitSucceeded, true);
  assert.equal(s2Fit5.fitSucceeded, true);
  assert.ok(
    s2Fit5.metrics.rss <= s2Fit4.metrics.rss,
    `Expected RSS(5PL) <= RSS(4PL) on Sample 2, got ${s2Fit5.metrics.rss} vs ${s2Fit4.metrics.rss}`
  );
  console.log("✓ _testMultiScaleAndExtremeOptimization passed!");
}

/**
 * Verifies direction-aware sorted initializers (MATH-04):
 * competitive 4PL/5PL (including nM scale), scrambled input order (no mutation), and off-center EC50.
 */
function _testDirectionAwareInitializers(): void {
  const x = [0.001, 0.003, 0.01, 0.03, 0.1, 0.3, 1, 3, 10, 30, 100, 300];

  // Competitive 4PL and 5PL at both standard and nM scales
  for (const scale of [1, 1e-9]) {
    const xs = x.map((v) => v * scale);
    const ec50 = 1.2 * scale;
    const ys4 = xs.map((xi) => 0.1 + (5.0 - 0.1) / (1 + Math.pow(xi / ec50, 1.3)));
    const f4 = fitData(xs, ys4, "4pl");
    assert.equal(f4.fitSucceeded, true);
    assert.ok(f4.metrics.r2 > 0.99999);
    assert.ok(Math.abs(f4.parameters[PARAM_NAMES.BOTTOM] - 5.0) < 1e-3);
    assert.ok(Math.abs(f4.parameters[PARAM_NAMES.TOP] - 0.1) < 1e-3);
    assert.ok(Math.abs(f4.parameters[PARAM_NAMES.EC50] - ec50) / ec50 < 1e-3);

    const m = Math.expm1(Math.LN2 / 1.8);
    const ys5 = xs.map((xi) => 0.1 + (5.0 - 0.1) / Math.pow(1 + m * Math.pow(xi / ec50, 1.1), 1.8));
    const f5 = fitData(xs, ys5, "5pl");
    assert.equal(f5.fitSucceeded, true);
    assert.ok(f5.metrics.r2 > 0.99999);
    assert.ok(Math.abs(f5.parameters[PARAM_NAMES.EC50] - ec50) / ec50 < 1e-3);
    assert.ok(Math.abs(invertFittedSignal(f5, f5.predict(0.5 * scale)) - 0.5 * scale) / scale < 1e-4);
  }

  // Scrambled input order must converge identically and must NOT mutate caller arrays
  const perm = [7, 2, 11, 0, 5, 9, 1, 10, 4, 8, 3, 6];
  const scramX = perm.map((idx) => x[idx]);
  const scramY = scramX.map((xi) => 5.0 + (0.1 - 5.0) / (1 + Math.pow(xi / 0.8, 1.25)));
  const origScramX = [...scramX];
  const origScramY = [...scramY];
  const scramFit = fitData(scramX, scramY, "4pl");
  assert.deepEqual(scramX, origScramX);
  assert.deepEqual(scramY, origScramY);
  assert.equal(scramFit.fitSucceeded, true);
  assert.ok(scramFit.metrics.r2 > 0.99999);
  assert.ok(Math.abs(scramFit.parameters[PARAM_NAMES.EC50] - 0.8) < 1e-4);

  // Off-center EC50 = 0.01 and EC50 = 50 in [0.001, 300]
  for (const offC of [0.01, 50]) {
    const offY = x.map((xi) => 5.0 + (0.1 - 5.0) / (1 + Math.pow(xi / offC, 1.2)));
    const off4 = fitData(x, offY, "4pl");
    const off5 = fitData(x, offY, "5pl");
    assert.ok(off4.metrics.r2 > 0.9999, `Off-center 4PL (c=${offC}) R2=${off4.metrics.r2}`);
    assert.ok(off5.metrics.r2 > 0.9999, `Off-center 5PL (c=${offC}) R2=${off5.metrics.r2}`);
    assert.ok(Math.abs(off4.parameters[PARAM_NAMES.EC50] - offC) / offC < 1e-3);
  }
  console.log("✓ _testDirectionAwareInitializers passed!");
}

/**
 * Verifies exact analytical `dfdx`, `grad`, column-scaled QR + Jacobi SVD covariance (MATH-03),
 * rank-deficient NaN guards (MATH-06), and exact Student-t CI widths (MATH-07) across all 4 models.
 */
function _testCovarianceSVDAndStudentTCI(): void {
  // 1. Rank-deficient 3 concs x 3 reps (n = 9, uniqueXCount = 3) for 4PL & 5PL -> NaN cov & CI
  const x3x3 = [0.1, 0.1, 0.1, 1.0, 1.0, 1.0, 10.0, 10.0, 10.0];
  const y3x3 = [0.2, 0.22, 0.19, 2.4, 2.5, 2.45, 4.7, 4.8, 4.75];
  for (const m of ["4pl", "5pl"] as const) {
    const fit = fitData(x3x3, y3x3, m);
    assert.equal(fit.uniqueXCount, 3);
    assert.ok(Number.isNaN(fit.cov[0][0]), `${m} 3x3 cov should be NaN`);
    assert.ok(Number.isNaN(fit.getSE(1.0)), `${m} 3x3 SE should be NaN`);
    const ci = fit.getCI(1.0);
    assert.ok(Number.isNaN(ci.low) && Number.isNaN(ci.high), `${m} 3x3 CI should be NaN`);
  }

  // 2. Rank-deficient 4 concs x 3 reps (n = 12, uniqueXCount = 4) for 5PL -> NaN CI
  const x4x3 = [0.1, 0.1, 0.1, 1, 1, 1, 10, 10, 10, 100, 100, 100];
  const y4x3 = [0.2, 0.22, 0.19, 1.4, 1.5, 1.45, 3.8, 3.9, 3.85, 4.8, 4.9, 4.85];
  const fit5On4x3 = fitData(x4x3, y4x3, "5pl");
  assert.equal(fit5On4x3.uniqueXCount, 4);
  assert.ok(Number.isNaN(fit5On4x3.getSE(100)));
  const ci5On4x3 = fit5On4x3.getCI(100);
  assert.ok(Number.isNaN(ci5On4x3.low) && Number.isNaN(ci5On4x3.high));

  // 3. Saturated n <= k (n = 4 for 4PL) -> mse = NaN, rse = NaN, CI = NaN
  const sat4 = fitData([0.1, 1, 10, 100], [0.2, 1.5, 3.8, 4.9], "4pl");
  assert.ok(Number.isNaN(sat4.mse));
  assert.ok(Number.isNaN(sat4.metrics.rse));
  assert.ok(Number.isNaN(sat4.getSE(1)));
  assert.ok(Number.isNaN(sat4.getCI(1).low));

  // 4. Single-concentration panel -> fitSucceeded = false, NaN CI (no identity fallback explosion!)
  const singleLang = fitData([1e-9, 1e-9, 1e-9], [0.5, 0.52, 0.48], "langmuir");
  assert.equal(singleLang.fitSucceeded, false);
  assert.ok(Number.isNaN(singleLang.getCI(1e-9).low));
  const singleLin = fitData([1e6, 1e6, 1e6], [2.0, 2.1, 1.9], "linear");
  assert.equal(singleLin.fitSucceeded, false);
  assert.ok(Number.isNaN(singleLin.getCI(1e6).low));

  // 5. Exact Student-t CI width at small df = 2 (t_0.975,2 = 4.30265 vs z = 1.96)
  const smallLin = fitData([1, 2, 3, 4], [1.1, 2.0, 3.2, 3.9], "linear");
  const t2 = tinv(0.975, 2);
  const se2 = smallLin.getSE(2.5);
  const ci2 = smallLin.getCI(2.5);
  assert.ok(Math.abs(t2 - 0.95 / Math.sqrt(2 * 0.975 * 0.025)) < 1e-12);
  assert.ok(Math.abs(ci2.high - ci2.low - 2 * t2 * se2) < 1e-12);

  // 5b. Demo Preset 3 (linear data) forced to 5PL must NOT explode getSE/getCI via cancellation
  const p3 = DEMO_PRESETS[2].series[0];
  const p3X: number[] = [];
  const p3Y: number[] = [];
  for (const row of p3.standardRows) {
    const c = Number(row.conc);
    for (const s of _parseNums(row.signals)) {
      p3X.push(c);
      p3Y.push(s);
    }
  }
  const p3Fit5 = fitData(p3X, p3Y, "5pl");
  assert.equal(p3Fit5.fitSucceeded, true);
  const p3Se1 = p3Fit5.getSE(1.0);
  assert.ok(Number.isFinite(p3Se1) && p3Se1 > 0 && p3Se1 < 0.1, `Expected stable SE < 0.1, got ${p3Se1}`);

  // 6. Verify analytical dfdx, analytical grad (via cov & getSE), and SVD covariance against central FD
  // for all 4 models (`linear`, `langmuir`, `4pl`, `5pl`)!
  const xs = [0, 0.005, 0.02, 0.1, 0.4, 1.2, 3.5, 10, 30, 100, 300];
  const mTrue = Math.expm1(Math.LN2 / 1.7);
  const ys = xs.map((xi, idx) => {
    const clean =
      xi === 0 ? 0.12 : 5.0 + (0.12 - 5.0) / Math.pow(1 + mTrue * Math.pow(xi / 2.1, 1.15), 1.7);
    return clean + (idx % 2 === 0 ? 0.015 : -0.015);
  });

  const evalModelFormula = (method: FitModelName, xVal: number, p: number[]): number => {
    if (method === "linear") return p[0] * xVal + p[1];
    if (method === "langmuir") return xVal <= 0 ? p[0] : p[0] + (p[1] * xVal) / (p[2] + xVal);
    if (method === "4pl") return xVal <= 0 ? p[0] : p[3] + (p[0] - p[3]) / (1 + Math.pow(xVal / p[2], p[1]));
    const mg = Math.expm1(Math.LN2 / p[4]);
    return xVal <= 0
      ? p[0]
      : p[3] + (p[0] - p[3]) / Math.pow(1 + mg * Math.pow(xVal / p[2], p[1]), p[4]);
  };

  const paramKeysByMethod: Record<FitModelName, readonly string[]> = {
    linear: [PARAM_NAMES.SLOPE, PARAM_NAMES.INTERCEPT],
    langmuir: [PARAM_NAMES.BASELINE, PARAM_NAMES.BMAX, PARAM_NAMES.KD],
    "4pl": [PARAM_NAMES.BOTTOM, PARAM_NAMES.HILL_SLOPE, PARAM_NAMES.EC50, PARAM_NAMES.TOP],
    "5pl": [
      PARAM_NAMES.BOTTOM,
      PARAM_NAMES.HILL_SLOPE,
      PARAM_NAMES.EC50,
      PARAM_NAMES.TOP,
      PARAM_NAMES.ASYMMETRY,
    ],
  };

  for (const method of ["linear", "langmuir", "4pl", "5pl"] as const) {
    const fit = fitData(xs, ys, method);
    assert.equal(fit.fitSucceeded, true);
    const pVec = paramKeysByMethod[method].map((name) => fit.parameters[name]);
    const k = pVec.length;

    // Central FD check of predictDeriv at interior points
    for (const xProbe of [0.05, 1.5, 20.0]) {
      const h = xProbe * 1e-6;
      const fd = (fit.predict(xProbe + h) - fit.predict(xProbe - h)) / (2 * h);
      const anal = fit.predictDeriv(xProbe);
      assert.ok(
        Math.abs(anal - fd) <= 1e-7 * Math.max(1, Math.abs(fd)),
        `${method} dfdx mismatch at x=${xProbe}: ${anal} vs ${fd}`
      );
    }

    // Central FD Jacobian J_fd -> independent cov_fd = mse * (J_fd^T J_fd)^-1
    const jFd: number[][] = xs.map((xi) => {
      const row = new Array<number>(k);
      for (let j = 0; j < k; j++) {
        const hj = Math.max(Math.abs(pVec[j]), 1) * 1e-6;
        const pPlus = [...pVec];
        const pMinus = [...pVec];
        pPlus[j] += hj;
        pMinus[j] -= hj;
        row[j] = (evalModelFormula(method, xi, pPlus) - evalModelFormula(method, xi, pMinus)) / (2 * hj);
      }
      return row;
    });

    const jtj: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
    for (let i = 0; i < xs.length; i++) {
      for (let r = 0; r < k; r++) {
        for (let c = 0; c < k; c++) {
          jtj[r][c] += jFd[i][r] * jFd[i][c];
        }
      }
    }
    const covFd = _invertSmallMatrix(jtj).map((row) => row.map((v) => v * fit.mse));

    // Compare every covariance entry and getSE(xProbe) against independent FD calculation
    for (let r = 0; r < k; r++) {
      for (let c = 0; c < k; c++) {
        assert.equal(fit.cov[r][c], fit.cov[c][r], `${method} cov not symmetric`);
        const scale = Math.max(Math.abs(covFd[r][c]), Math.sqrt(Math.abs(covFd[r][r] * covFd[c][c])), 1e-12);
        assert.ok(
          Math.abs(fit.cov[r][c] - covFd[r][c]) / scale < 1e-5,
          `${method} cov[${r}][${c}] mismatch: ${fit.cov[r][c]} vs ${covFd[r][c]}`
        );
      }
    }

    const probeX = 1.8;
    const gProbeFd = new Array<number>(k);
    for (let j = 0; j < k; j++) {
      const hj = Math.max(Math.abs(pVec[j]), 1) * 1e-6;
      const pPlus = [...pVec];
      const pMinus = [...pVec];
      pPlus[j] += hj;
      pMinus[j] -= hj;
      gProbeFd[j] =
        (evalModelFormula(method, probeX, pPlus) - evalModelFormula(method, probeX, pMinus)) / (2 * hj);
    }
    let varFd = 0;
    for (let r = 0; r < k; r++) {
      for (let c = 0; c < k; c++) {
        varFd += gProbeFd[r] * covFd[r][c] * gProbeFd[c];
      }
    }
    const seFd = Math.sqrt(varFd);
    const seAnal = fit.getSE(probeX);
    assert.ok(
      Math.abs(seAnal - seFd) / Math.max(seFd, 1e-12) < 1e-5,
      `${method} getSE(${probeX}) mismatch: ${seAnal} vs ${seFd}`
    );
  }
  console.log("✓ _testCovarianceSVDAndStudentTCI passed!");
}

/**
 * Verifies weighted least squares (WLS) support for linear and nonlinear models,
 * scale invariance under `w -> c * w`, and filtering of zero/non-finite weights.
 */
function _testWeightedLeastSquares(): void {
  // Linear WLS: high-concentration outlier given tiny weight should barely move the fit
  const x = [0, 1, 2, 3, 4, 10];
  const y = [0.1, 1.1, 2.1, 3.1, 4.1, 15.0]; // outlier at x = 10
  const w = [100, 100, 100, 100, 100, 0.001];

  const ols = fitData(x, y, "linear");
  const wls = fitData(x, y, "linear", w);
  assert.equal(wls.fitSucceeded, true);
  assert.deepEqual(wls.weights, w);
  assert.equal(ols.weights, undefined);
  assert.ok(Math.abs(wls.parameters[PARAM_NAMES.SLOPE] - 1.0) < 0.01);
  assert.ok(Math.abs(ols.parameters[PARAM_NAMES.SLOPE] - 1.0) > 0.3);

  // Constant weight scaling invariance (w -> 7.5 * w) for parameters, covariance, SE, AICc, BIC
  const wScaled = w.map((vi) => vi * 7.5);
  const wlsScaled = fitData(x, y, "linear", wScaled);
  assert.ok(Math.abs(wls.parameters[PARAM_NAMES.SLOPE] - wlsScaled.parameters[PARAM_NAMES.SLOPE]) < 1e-12);
  assert.ok(Math.abs(wls.getSE(2.5) - wlsScaled.getSE(2.5)) < 1e-12);
  assert.ok(Math.abs(wls.metrics.aicc - wlsScaled.metrics.aicc) < 1e-10);
  assert.ok(Math.abs(wls.metrics.bic - wlsScaled.metrics.bic) < 1e-10);

  // Nonlinear 4PL WLS with 1 / y^2 heteroscedastic weighting
  const xs = [0, 0.01, 0.03, 0.1, 0.3, 1, 3, 10, 30, 100];
  const ys = xs.map((xi) => 5.0 + (0.1 - 5.0) / (1 + Math.pow(xi / 1.0, 1.1)));
  // Perturb top plateau heavily while keeping low-end exact
  const noisyY = ys.map((yi, idx) => (idx >= 8 ? yi + 0.6 : yi));
  const invY2 = noisyY.map((yi) => 1 / (yi * yi));
  const f4Ols = fitData(xs, noisyY, "4pl");
  const f4Wls = fitData(xs, noisyY, "4pl", invY2);
  assert.equal(f4Wls.fitSucceeded, true);
  assert.ok(
    Math.abs(f4Wls.parameters[PARAM_NAMES.BOTTOM] - 0.1) <
      Math.abs(f4Ols.parameters[PARAM_NAMES.BOTTOM] - 0.1) + 0.02
  );
  // Weight scaling invariance for 4PL WLS
  const f4WlsScaled = fitData(xs, noisyY, "4pl", invY2.map((v) => v * 12));
  assert.ok(Math.abs(f4Wls.parameters[PARAM_NAMES.EC50] - f4WlsScaled.parameters[PARAM_NAMES.EC50]) < 1e-5);
  assert.ok(Math.abs(f4Wls.getSE(1.0) - f4WlsScaled.getSE(1.0)) / f4Wls.getSE(1.0) < 1e-4);

  // Zero/negative/NaN weights filtered out cleanly
  const filtFit = fitData([1, 2, 3, 4, 5], [2, 4, 6, 8, 999], "linear", [1, 1, 1, 1, 0]);
  assert.equal(filtFit.actualX.length, 4);
  assert.ok(Math.abs(filtFit.parameters[PARAM_NAMES.SLOPE] - 2.0) < 1e-12);
  console.log("✓ _testWeightedLeastSquares passed!");
}

/**
 * Verifies edge cases: Burnham-Anderson K = k + 1 AICc/BIC (STAT-07), exact `rss === 0` AICc (STAT-03),
 * mismatched array lengths (MATH-11), `NaN`/`Infinity` handling (MATH-10), failed-fit inversion guard (MATH-08),
 * prototype-key safety (SEC-04), and large-array non-spread safety (SEC-02).
 */
function _testEdgeCasesAndDegenerateInputs(): void {
  // Overparameterized 4PL (k = 4, K = 5) with n = 4 points -> AICc & BIC must be Infinity
  const smallX = [0.1, 1.0, 10.0, 100.0];
  const smallY = [0.2, 1.5, 3.8, 4.9];
  const small4pl = fitData(smallX, smallY, "4pl");
  assert.equal(small4pl.metrics.aicc, Infinity);
  assert.equal(small4pl.metrics.bic, Infinity);

  // STAT-07: Burnham-Anderson K = k + 1 -> for 4PL (k = 4, K = 5):
  // n = 6 satisfies n > K (finite BIC) but NOT n > K + 1 (AICc = Infinity); n = 7 gives finite AICc!
  const x6 = [0.01, 0.1, 0.5, 2, 10, 100];
  const y6 = x6.map((xi, i) => 5 + (0.1 - 5) / (1 + xi) + (i % 2 === 0 ? 0.02 : -0.02));
  const f4n6 = fitData(x6, y6, "4pl");
  assert.equal(f4n6.metrics.aicc, Infinity);
  assert.ok(Number.isFinite(f4n6.metrics.bic));

  const x7 = [0.01, 0.1, 0.3, 1, 3, 10, 100];
  const y7 = x7.map((xi, i) => 5 + (0.1 - 5) / (1 + xi) + (i % 2 === 0 ? 0.02 : -0.02));
  const f4n7 = fitData(x7, y7, "4pl");
  assert.ok(Number.isFinite(f4n7.metrics.aicc));
  const expectedAicc =
    7 * Math.log(f4n7.metrics.rss / 7) + 2 * 5 + (2 * 5 * 6) / (7 - 5 - 1);
  assert.ok(Math.abs(f4n7.metrics.aicc - expectedAicc) < 1e-10);

  // STAT-03: Exact zero-residual linear fit (rss === 0) must get finite strongly negative AICc/BIC (NOT Infinity!)
  const exactX = [0, 1, 2, 3, 4, 5];
  const exactY = exactX.map((xi) => 2 * xi + 1);
  const exactLin = fitData(exactX, exactY, "linear");
  assert.equal(exactLin.fitSucceeded, true);
  assert.equal(exactLin.metrics.rss, 0);
  assert.equal(exactLin.metrics.r2, 1);
  assert.ok(Number.isFinite(exactLin.metrics.aicc) && exactLin.metrics.aicc < -100);
  assert.ok(Number.isFinite(exactLin.metrics.bic) && exactLin.metrics.bic < -100);

  // Constant readout values -> slope = 0, R² = 0, inversion returns NaN
  const flatFit = fitData([1, 2, 3, 4], [2.5, 2.5, 2.5, 2.5], "linear");
  assert.equal(flatFit.parameters[PARAM_NAMES.SLOPE], 0);
  assert.equal(flatFit.metrics.r2, 0);
  assert.ok(Number.isNaN(invertFittedSignal(flatFit, 3.0)));

  // Empty data arrays -> graceful fallback without throwing
  const emptyLinear = fitData([], [], "linear");
  assert.equal(emptyLinear.fitSucceeded, false);
  assert.equal(emptyLinear.metrics.rmse, Infinity);
  assert.equal(emptyLinear.metrics.r2, 0);
  assert.equal(emptyLinear.metrics.aicc, Infinity);
  assert.equal(emptyLinear.metrics.bic, Infinity);
  assert.equal(emptyLinear.cov.length, 2);

  const empty4pl = fitData([], [], "4pl");
  assert.equal(empty4pl.fitSucceeded, false);
  assert.equal(empty4pl.metrics.rmse, Infinity);
  assert.equal(empty4pl.cov.length, 4);

  // MATH-11: Mismatched array lengths must fail cleanly
  const mismatchLin = fitData([1, 2], [1, 2, 100, 200], "linear");
  assert.equal(mismatchLin.fitSucceeded, false);
  assert.equal(mismatchLin.metrics.rmse, Infinity);
  assert.equal(mismatchLin.metrics.aicc, Infinity);
  assert.ok(Number.isNaN(invertFittedSignal(mismatchLin, 5)));

  const mismatch4pl = fitData([0.1, 1, 10], [0.2, 4.8], "4pl");
  assert.equal(mismatch4pl.fitSucceeded, false);
  assert.ok(Number.isNaN(invertFittedSignal(mismatch4pl, 2.5)));

  // MATH-10: NaN / Infinity inputs filtered at entry; predict(NaN) === NaN; predict(Infinity) -> upper asymptote
  const dirtyX = [0.01, NaN, 0.1, 1, Infinity, 10, 100];
  const dirtyY = [0.15, 1.0, 0.6, 2.5, 3.0, 4.4, 4.9];
  const clean4 = fitData(dirtyX, dirtyY, "4pl");
  assert.equal(clean4.fitSucceeded, true);
  assert.equal(clean4.actualX.length, 5);
  assert.ok(Number.isNaN(clean4.predict(NaN)));
  assert.equal(clean4.predict(Infinity), clean4.parameters[PARAM_NAMES.TOP]);
  assert.ok(Number.isNaN(clean4.predictDeriv(NaN)));
  assert.ok(Number.isNaN(clean4.getSE(NaN)));

  const cleanLin = fitData(dirtyX, dirtyY, "linear");
  assert.ok(Number.isNaN(cleanLin.predict(NaN)));
  assert.equal(cleanLin.predict(Infinity), Infinity);

  const cleanLang = fitData(dirtyX, dirtyY, "langmuir");
  assert.ok(Number.isNaN(cleanLang.predict(NaN)));
  assert.equal(
    cleanLang.predict(Infinity),
    cleanLang.parameters[PARAM_NAMES.BASELINE] + cleanLang.parameters[PARAM_NAMES.BMAX]
  );

  // MATH-08: invertFittedSignal rejects failed fits even if parameters are finite heuristics
  const fakeFailedFit: FitResult = {
    ...clean4,
    fitSucceeded: false,
  };
  assert.ok(Number.isNaN(invertFittedSignal(fakeFailedFit, 2.5)));

  // SEC-04: Prototype-chain keys must not bypass guards or throw
  const protoFit = fitData([1, 2, 3], [1, 2, 3], "constructor" as FitModelName);
  assert.equal(protoFit.fitSucceeded, false);
  assert.ok(
    Number.isNaN(
      invertFittedSignal({ ...clean4, method: "constructor" as FitModelName }, 2.5)
    )
  );
  assert.ok(
    Number.isNaN(
      invertFittedSignal({ ...clean4, method: "__proto__" as FitModelName }, 2.5)
    )
  );

  // SEC-02: 150,000-element input must not throw RangeError (Maximum call stack size exceeded)
  const bigN = 150_000;
  const bigX = new Array<number>(bigN);
  const bigY = new Array<number>(bigN);
  for (let i = 0; i < bigN; i++) {
    const c = i % 5 === 0 ? 0.1 : i % 5 === 1 ? 1 : i % 5 === 2 ? 10 : i % 5 === 3 ? 100 : 1000;
    bigX[i] = c;
    bigY[i] = 0.2 + (4.8 * c) / (5 + c);
  }
  const bigFit = fitData(bigX, bigY, "linear");
  assert.equal(bigFit.fitSucceeded, true);
  assert.equal(bigFit.uniqueXCount, 5);
  const bigLang = fitData(bigX, bigY, "langmuir");
  assert.equal(bigLang.fitSucceeded, true);
  assert.ok(bigLang.metrics.r2 > 0.99999);
  console.log("✓ _testEdgeCasesAndDegenerateInputs passed!");
}

/**
 * Verifies failure and out-of-domain cases for `invertFittedSignal`.
 */
function _testInvertFittedSignalFailureCases(): void {
  const x = [0.01, 0.1, 1.0, 10.0, 100.0];
  const y = [0.15, 0.6, 2.5, 4.4, 4.9];

  const linearFit = fitData(x, y, "linear");
  const langmuirFit = fitData(x, y, "langmuir");
  const fit4pl = fitData(x, y, "4pl");
  const fit5pl = fitData(x, y, "5pl");

  // Non-finite target signals
  assert.ok(Number.isNaN(invertFittedSignal(linearFit, NaN)));
  assert.ok(Number.isNaN(invertFittedSignal(linearFit, Infinity)));

  // Target signal yielding non-positive concentration on linear fit
  const intercept = linearFit.parameters[PARAM_NAMES.INTERCEPT];
  assert.ok(Number.isNaN(invertFittedSignal(linearFit, intercept - 10)));

  // Out-of-asymptote target signals for offset Langmuir, 4PL, and 5PL
  const langBase = langmuirFit.parameters[PARAM_NAMES.BASELINE];
  const langTop = langBase + langmuirFit.parameters[PARAM_NAMES.BMAX];
  assert.ok(Number.isNaN(invertFittedSignal(langmuirFit, langBase - 0.5)));
  assert.ok(Number.isNaN(invertFittedSignal(langmuirFit, langBase)));
  assert.ok(Number.isNaN(invertFittedSignal(langmuirFit, langTop + 1)));
  assert.ok(
    Number.isNaN(invertFittedSignal(fit4pl, fit4pl.parameters[PARAM_NAMES.TOP] + 1))
  );
  assert.ok(
    Number.isNaN(invertFittedSignal(fit4pl, fit4pl.parameters[PARAM_NAMES.BOTTOM] - 1))
  );
  assert.ok(
    Number.isNaN(invertFittedSignal(fit5pl, fit5pl.parameters[PARAM_NAMES.TOP] + 1))
  );
  assert.ok(
    Number.isNaN(invertFittedSignal(fit5pl, fit5pl.parameters[PARAM_NAMES.BOTTOM] - 1))
  );

  // Corrupted parameter map containing NaN
  const corruptedFit = {
    ...fit4pl,
    parameters: { ...fit4pl.parameters, [PARAM_NAMES.EC50]: NaN },
  };
  assert.ok(Number.isNaN(invertFittedSignal(corruptedFit, 2.0)));
  console.log("✓ _testInvertFittedSignalFailureCases passed!");
}

/**
 * Executes all unit tests for `fitting.ts`.
 */
function _runAllFittingTests(): void {
  _testParamNamesConstants();
  _testLinearFitAndInversion();
  _testLangmuirFitAndInversion();
  _test4PLFitAndInversion();
  _test5PLFitAndInversion();
  _testMultiScaleAndExtremeOptimization();
  _testDirectionAwareInitializers();
  _testCovarianceSVDAndStudentTCI();
  _testWeightedLeastSquares();
  _testEdgeCasesAndDegenerateInputs();
  _testInvertFittedSignalFailureCases();
  console.log("All fitting.ts unit tests completed successfully!");
}

_runAllFittingTests();
