import { type FitModelName } from "../constants";
import { tinv } from "./tDistribution";

/** Maximum outer iterations for Marquardt-scaled Levenberg-Marquardt optimization. */
const _LM_MAX_ITERATIONS = 250;

/** Maximum inner damping retries per outer LM iteration. */
const _LM_MAX_INNER_STEPS = 25;

/** Initial Marquardt damping parameter. */
const _LM_INITIAL_LAMBDA = 1e-3;

/** Minimum Marquardt damping parameter. */
const _LM_MIN_LAMBDA = 1e-12;

/** Maximum Marquardt damping parameter before stopping. */
const _LM_MAX_LAMBDA = 1e12;

/** Relative RSS and parameter step convergence tolerances for nonlinear optimization. */
const _LM_REL_RSS_TOL = 1e-11;
const _LM_REL_PARAM_TOL = 1e-11;
const _LM_GRAD_TOL = 1e-12;

/** Normalized box bounds for Hill slope `b` and 5PL asymmetry `g`. */
const _MIN_SLOPE_OR_ASYMMETRY = 0.05;
const _MAX_SLOPE_OR_ASYMMETRY = 50;

/** Normalized box bounds for strictly positive potency/affinity parameters (`c'`, `kd'`). */
const _MIN_NORM_POSITIVE_PARAM = 1e-12;
const _MAX_NORM_POSITIVE_PARAM = 1e12;

/** Normalized box bounds for asymptote/baseline parameters in `[0, 1]`-scaled signal space. */
const _MIN_NORM_SIGNAL_PARAM = -1e6;
const _MAX_NORM_SIGNAL_PARAM = 1e6;

/** Relative tolerance used to deduplicate IEEE-754 floating-point concentrations. */
const _UNIQUE_X_REL_TOL = 1e-12;

/** Canonical display names for fitted model parameters. */
export const PARAM_NAMES = {
  SLOPE: "Slope (m)",
  INTERCEPT: "Intercept (b)",
  BASELINE: "Baseline (y0)",
  BMAX: "Bmax",
  KD: "Kd",
  BOTTOM: "Bottom (a)",
  HILL_SLOPE: "Hill Slope (b)",
  EC50: "EC50 (c)",
  TOP: "Top (d)",
  ASYMMETRY: "Asymmetry (g)",
} as const;

/** Goodness-of-fit summary metrics for a regression model. */
export interface FitMetrics {
  rss: number;
  rmse: number;
  rse: number;
  r2: number;
  aicc: number;
  bic: number;
}

/** Complete output of fitting a calibration curve model to standard concentration-signal data. */
export interface FitResult {
  method: FitModelName;
  fitSucceeded: boolean;
  parameters: Record<string, number>;
  metrics: FitMetrics;
  predict: (x: number) => number;
  predictDeriv: (x: number) => number;
  getSE: (x: number) => number;
  getCI: (x: number) => { low: number; high: number };
  actualX: number[];
  actualY: number[];
  uniqueXCount: number;
  k: number;
  cov: number[][];
  mse: number;
  weights?: number[];
}

/** Internal specification of a mathematical regression model. */
interface _FitModelDefinition {
  func: (x: number, params: number[]) => number;
  dfdx: (x: number, params: number[]) => number;
  grad: (x: number, params: number[]) => number[];
  invertSignal: (targetY: number, params: number[]) => number;
  k: number;
  paramNames: readonly string[];
  normLowerBounds: readonly number[];
  normUpperBounds: readonly number[];
  unscaleParams: (normParams: number[], xScale: number, yMin: number, yScale: number) => number[];
}

/** Internal outcome of a linear or nonlinear parameter estimation pass. */
interface _ModelOptimizationOutcome {
  params: number[];
  rss: number;
  fitSucceeded: boolean;
}

/** Distinct concentration group with median signal readout (in normalized coordinates). */
interface _ConcGroup {
  x: number;
  yMed: number;
}

/**
 * Returns a direction-aware display label for a fitted parameter.
 *
 * For decreasing (competitive) 4PL/5PL curves where `Bottom (a) > Top (d)`,
 * `a` is the zero-concentration upper asymptote (`Top / Y₀ (a)`) and `d` is
 * the saturating lower asymptote (`Bottom / Y∞ (d)`).
 */
export function getParameterDisplayLabel(paramKey: string, fit: FitResult): string {
  if (fit.method === "4pl" || fit.method === "5pl") {
    const bottom = fit.parameters[PARAM_NAMES.BOTTOM];
    const top = fit.parameters[PARAM_NAMES.TOP];
    if (Number.isFinite(bottom) && Number.isFinite(top) && bottom > top) {
      if (paramKey === PARAM_NAMES.BOTTOM) return "Top / Y₀ (a)";
      if (paramKey === PARAM_NAMES.TOP) return "Bottom / Y∞ (d)";
    }
  }
  return paramKey;
}

/**
 * Computes the Gottschalk & Dunn (2005) 5PL scale factor `m(g) = 2^(1/g) - 1`,
 * avoiding catastrophic cancellation for large `g` and preserving exact `m(1) = 1`.
 */
function _fivePlScaleM(g: number): number {
  return g === 1 ? 1 : Math.expm1(Math.LN2 / g);
}

/**
 * Computes the median of a non-empty numeric array without mutating the caller's array.
 */
function _median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

/**
 * Clamps `val` into `[minVal, maxVal]`.
 */
function _clamp(val: number, minVal: number, maxVal: number): number {
  if (val < minVal) return minVal;
  if (val > maxVal) return maxVal;
  return val;
}

/**
 * Counts distinct concentration values using a scale-invariant relative tolerance
 * so IEEE-754 representation artifacts (e.g. `0.1 + 0.2` vs `0.3`) collapse cleanly
 * while sub-femtomolar standards remain distinct from `0`.
 */
function _countUniqueX(xs: number[]): number {
  if (xs.length === 0) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  let count = 1;
  let prev = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    if (cur === prev) continue;
    const scale = Math.max(Math.abs(prev), Math.abs(cur));
    if (scale > 0 && Math.abs(cur - prev) <= scale * _UNIQUE_X_REL_TOL) {
      continue;
    }
    count++;
    prev = cur;
  }
  return count;
}

/**
 * Groups `(x, y)` pairs sorted ascending by `x` into distinct concentration groups
 * with median readouts, without mutating caller arrays.
 */
function _groupSortedByConc(xs: number[], ys: number[]): _ConcGroup[] {
  const n = xs.length;
  if (n === 0) return [];
  const order = new Array<number>(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((a, b) => xs[a] - xs[b]);

  const groups: _ConcGroup[] = [];
  let bucketXSum = xs[order[0]];
  let bucketXAnchor = xs[order[0]];
  let bucketYs: number[] = [ys[order[0]]];

  for (let idx = 1; idx < n; idx++) {
    const xi = xs[order[idx]];
    const yi = ys[order[idx]];
    const scale = Math.max(Math.abs(bucketXAnchor), Math.abs(xi));
    const isSame =
      xi === bucketXAnchor || (scale > 0 && Math.abs(xi - bucketXAnchor) <= scale * _UNIQUE_X_REL_TOL);
    if (isSame) {
      bucketXSum += xi;
      bucketYs.push(yi);
    } else {
      groups.push({ x: bucketXSum / bucketYs.length, yMed: _median(bucketYs) });
      bucketXAnchor = xi;
      bucketXSum = xi;
      bucketYs = [yi];
    }
  }
  groups.push({ x: bucketXSum / bucketYs.length, yMed: _median(bucketYs) });
  return groups;
}

/**
 * Estimates midpoint crossing concentration `c0` and local Hill slope `b0`
 * from sorted positive concentration groups for target asymptotes `(a0, d0)`.
 */
function _estimateMidpointAndSlope(
  posGroups: _ConcGroup[],
  a0: number,
  d0: number
): { c0: number; b0: number } {
  const span = d0 - a0;
  if (posGroups.length === 0 || !Number.isFinite(span) || span === 0) {
    return { c0: 1, b0: 1 };
  }

  const midY = 0.5 * (a0 + d0);
  let c0 = NaN;
  let b0 = 1;

  for (let i = 0; i < posGroups.length - 1; i++) {
    const g0 = posGroups[i];
    const g1 = posGroups[i + 1];
    const d0Mid = g0.yMed - midY;
    const d1Mid = g1.yMed - midY;

    if (d0Mid === 0) {
      c0 = g0.x;
      const logDx = Math.log(g1.x / g0.x);
      if (logDx > 0) {
        const slopeEst = (4 / span) * ((g1.yMed - g0.yMed) / logDx);
        if (Number.isFinite(slopeEst) && slopeEst > 0) {
          b0 = _clamp(slopeEst, 0.5, 4);
        }
      }
      break;
    }

    if ((d0Mid < 0 && d1Mid >= 0) || (d0Mid > 0 && d1Mid <= 0)) {
      const dy = g1.yMed - g0.yMed;
      const frac = dy !== 0 ? _clamp((midY - g0.yMed) / dy, 0, 1) : 0.5;
      const logDx = Math.log(g1.x / g0.x);
      c0 = Math.exp(Math.log(g0.x) + frac * logDx);
      if (logDx > 0) {
        const slopeEst = (4 / span) * (dy / logDx);
        if (Number.isFinite(slopeEst) && slopeEst > 0) {
          b0 = _clamp(slopeEst, 0.5, 4);
        }
      }
      break;
    }
  }

  if (!Number.isFinite(c0) || c0 <= 0) {
    // Fallback: pick positive concentration whose median signal is closest to midY, or 1 (geometric mean)
    let bestDist = Infinity;
    let bestX = 1;
    for (let i = 0; i < posGroups.length; i++) {
      const dist = Math.abs(posGroups[i].yMed - midY);
      if (dist < bestDist) {
        bestDist = dist;
        bestX = posGroups[i].x;
      }
    }
    c0 = bestX > 0 && Number.isFinite(bestX) ? bestX : 1;
  }

  return {
    c0: _clamp(c0, _MIN_NORM_POSITIVE_PARAM, _MAX_NORM_POSITIVE_PARAM),
    b0: _clamp(b0, 0.5, 4),
  };
}

/**
 * Computes direction-aware starting guesses in normalized `(x', y')` space from sorted groups.
 */
function _estimateNormalizedAsymptotes(groups: _ConcGroup[]): {
  a0: number;
  d0: number;
  aEnd: number;
  dEnd: number;
  posGroups: _ConcGroup[];
} {
  const zeroYs: number[] = [];
  const posGroups: _ConcGroup[] = [];
  for (let i = 0; i < groups.length; i++) {
    if (groups[i].x <= 0) {
      zeroYs.push(groups[i].yMed);
    } else {
      posGroups.push(groups[i]);
    }
  }

  const tailCount = Math.max(1, Math.ceil(groups.length * 0.25));
  let a0: number;
  if (zeroYs.length > 0) {
    a0 = _median(zeroYs);
  } else {
    const lowSlice: number[] = [];
    for (let i = 0; i < tailCount; i++) lowSlice.push(groups[i].yMed);
    a0 = _median(lowSlice);
  }

  const highSlice: number[] = [];
  for (let i = Math.max(0, groups.length - tailCount); i < groups.length; i++) {
    highSlice.push(groups[i].yMed);
  }
  const d0 = _median(highSlice);

  const aEnd = zeroYs.length > 0 ? _median(zeroYs) : groups[0].yMed;
  const dEnd = groups[groups.length - 1].yMed;

  return { a0, d0, aEnd, dEnd, posGroups };
}

/** Registry of supported calibration curve models and their analytical derivatives/inverses. */
const _FIT_MODELS: Record<FitModelName, _FitModelDefinition> = {
  linear: {
    func: (x: number, [m, b]: number[]): number => {
      if (Number.isNaN(x)) return NaN;
      if (!Number.isFinite(x)) {
        if (m === 0) return b;
        return x > 0 ? (m > 0 ? Infinity : -Infinity) : m > 0 ? -Infinity : Infinity;
      }
      return m * x + b;
    },
    dfdx: (x: number, [m]: number[]): number => (Number.isNaN(x) ? NaN : m),
    grad: (x: number): number[] => (Number.isNaN(x) ? [NaN, NaN] : [x, 1]),
    invertSignal: (targetY: number, [m, b]: number[]): number => {
      if (!Number.isFinite(targetY) || !Number.isFinite(m) || !Number.isFinite(b) || m === 0) {
        return NaN;
      }
      return (targetY - b) / m;
    },
    k: 2,
    paramNames: [PARAM_NAMES.SLOPE, PARAM_NAMES.INTERCEPT],
    normLowerBounds: [-Number.MAX_VALUE, -Number.MAX_VALUE],
    normUpperBounds: [Number.MAX_VALUE, Number.MAX_VALUE],
    unscaleParams: ([m, b]) => [m, b],
  },
  langmuir: {
    func: (x: number, [y0, bmax, kd]: number[]): number => {
      if (Number.isNaN(x)) return NaN;
      if (x <= 0) return y0;
      if (x === Infinity) return y0 + bmax;
      if (kd <= 0) return y0;
      const frac = x > kd ? 1 / (1 + kd / x) : x / (kd + x);
      return y0 + bmax * frac;
    },
    dfdx: (x: number, [, bmax, kd]: number[]): number => {
      if (Number.isNaN(x)) return NaN;
      if (x < 0 || kd <= 0 || x === Infinity) return 0;
      if (x === 0) return bmax / kd;
      if (x > kd) {
        const r = kd / x;
        const denom = 1 + r;
        return (bmax * (r / x)) / (denom * denom);
      }
      const r = x / kd;
      const denom = 1 + r;
      return bmax / kd / (denom * denom);
    },
    grad: (x: number, [, bmax, kd]: number[]): number[] => {
      if (Number.isNaN(x)) return [NaN, NaN, NaN];
      if (x <= 0 || kd <= 0) return [1, 0, 0];
      if (x === Infinity) return [1, 1, 0];
      if (x > kd) {
        const r = kd / x;
        const denom = 1 + r;
        const dBmax = 1 / denom;
        const dKd = -(bmax / x) / (denom * denom);
        return [1, dBmax, dKd];
      }
      const r = x / kd;
      const denom = 1 + r;
      const dBmax = r / denom;
      const dKd = -((bmax * r) / kd) / (denom * denom);
      return [1, dBmax, dKd];
    },
    invertSignal: (targetY: number, [y0, bmax, kd]: number[]): number => {
      if (
        !Number.isFinite(targetY) ||
        !Number.isFinite(y0) ||
        !Number.isFinite(bmax) ||
        !Number.isFinite(kd) ||
        kd <= 0 ||
        bmax === 0
      ) {
        return NaN;
      }
      const dy = targetY - y0;
      const frac = dy / bmax;
      if (!Number.isFinite(frac) || frac <= 0 || frac >= 1) return NaN;
      const rem = bmax - dy;
      if (rem === 0) return NaN;
      return (kd * dy) / rem;
    },
    k: 3,
    paramNames: [PARAM_NAMES.BASELINE, PARAM_NAMES.BMAX, PARAM_NAMES.KD],
    normLowerBounds: [_MIN_NORM_SIGNAL_PARAM, _MIN_NORM_SIGNAL_PARAM, _MIN_NORM_POSITIVE_PARAM],
    normUpperBounds: [_MAX_NORM_SIGNAL_PARAM, _MAX_NORM_SIGNAL_PARAM, _MAX_NORM_POSITIVE_PARAM],
    unscaleParams: ([y0, bmax, kd], xScale, yMin, yScale) => [
      yMin + yScale * y0,
      yScale * bmax,
      xScale * kd,
    ],
  },
  "4pl": {
    func: (x: number, [a, b, c, d]: number[]): number => {
      if (Number.isNaN(x)) return NaN;
      if (x <= 0 || c <= 0) return a;
      if (x === Infinity) return d;
      const z = Math.pow(x / c, b);
      if (!Number.isFinite(z)) return d;
      if (z === 0) return a;
      return d + (a - d) / (1 + z);
    },
    dfdx: (x: number, [a, b, c, d]: number[]): number => {
      if (Number.isNaN(x)) return NaN;
      if (x < 0 || c <= 0 || x === Infinity) return 0;
      if (x === 0) {
        if (Math.abs(b - 1) <= 1e-12) return (d - a) / c;
        if (b > 1) return 0;
        if (a === d) return 0;
        return d > a ? Infinity : -Infinity;
      }
      const u = x / c;
      const z = Math.pow(u, b);
      if (!Number.isFinite(z)) return 0;
      if (u <= 1) {
        const denom = 1 + z;
        return ((d - a) * b * Math.pow(u, b - 1)) / (c * denom * denom);
      }
      const q = 1 / z;
      const denom = 1 + q;
      const w = q / (denom * denom);
      return (((d - a) * b) / x) * w;
    },
    grad: (x: number, [a, b, c, d]: number[]): number[] => {
      if (Number.isNaN(x)) return [NaN, NaN, NaN, NaN];
      if (x <= 0 || c <= 0) return [1, 0, 0, 0];
      if (x === Infinity) return [0, 0, 0, 1];
      const u = x / c;
      const z = Math.pow(u, b);
      if (!Number.isFinite(z)) return [0, 0, 0, 1];
      if (z === 0) return [1, 0, 0, 0];
      const dA = 1 / (1 + z);
      const dD = 1 - dA;
      let w: number;
      if (z <= 1) {
        const denom = 1 + z;
        w = z / (denom * denom);
      } else {
        const q = 1 / z;
        const denom = 1 + q;
        w = q / (denom * denom);
      }
      const dB = w === 0 ? 0 : (d - a) * w * Math.log(u);
      const dC = w === 0 ? 0 : (a - d) * (b / c) * w;
      return [dA, dB, dC, dD];
    },
    invertSignal: (targetY: number, [a, b, c, d]: number[]): number => {
      if (
        !Number.isFinite(targetY) ||
        !Number.isFinite(a) ||
        !Number.isFinite(b) ||
        !Number.isFinite(c) ||
        !Number.isFinite(d) ||
        targetY === d ||
        b <= 0 ||
        c <= 0
      ) {
        return NaN;
      }
      const ratio = (a - targetY) / (targetY - d);
      if (!Number.isFinite(ratio) || ratio <= 0) return NaN;
      return c * Math.pow(ratio, 1 / b);
    },
    k: 4,
    paramNames: [
      PARAM_NAMES.BOTTOM,
      PARAM_NAMES.HILL_SLOPE,
      PARAM_NAMES.EC50,
      PARAM_NAMES.TOP,
    ],
    normLowerBounds: [
      _MIN_NORM_SIGNAL_PARAM,
      _MIN_SLOPE_OR_ASYMMETRY,
      _MIN_NORM_POSITIVE_PARAM,
      _MIN_NORM_SIGNAL_PARAM,
    ],
    normUpperBounds: [
      _MAX_NORM_SIGNAL_PARAM,
      _MAX_SLOPE_OR_ASYMMETRY,
      _MAX_NORM_POSITIVE_PARAM,
      _MAX_NORM_SIGNAL_PARAM,
    ],
    unscaleParams: ([a, b, c, d], xScale, yMin, yScale) => [
      yMin + yScale * a,
      b,
      xScale * c,
      yMin + yScale * d,
    ],
  },
  "5pl": {
    func: (x: number, [a, b, c, d, g]: number[]): number => {
      if (Number.isNaN(x)) return NaN;
      if (x <= 0 || c <= 0 || g <= 0) return a;
      if (x === Infinity) return d;
      const m = _fivePlScaleM(g);
      if (!Number.isFinite(m) || m <= 0) return d;
      const z = m * Math.pow(x / c, b);
      if (!Number.isFinite(z)) return d;
      if (z === 0) return a;
      if (g === 1) {
        return d + (a - d) / (1 + z);
      }
      const denom = Math.exp(g * Math.log1p(z));
      if (!Number.isFinite(denom) || denom === 0) return d;
      return d + (a - d) / denom;
    },
    dfdx: (x: number, [a, b, c, d, g]: number[]): number => {
      if (Number.isNaN(x)) return NaN;
      if (x < 0 || c <= 0 || g <= 0 || x === Infinity) return 0;
      const m = _fivePlScaleM(g);
      if (!Number.isFinite(m) || m <= 0) return 0;
      if (x === 0) {
        if (Math.abs(b - 1) <= 1e-12) return ((d - a) * g * m) / c;
        if (b > 1) return 0;
        if (a === d) return 0;
        return d > a ? Infinity : -Infinity;
      }
      const u = x / c;
      const z = m * Math.pow(u, b);
      if (!Number.isFinite(z)) return 0;
      if (u <= 1 && z <= 1) {
        const denom = Math.exp((g + 1) * Math.log1p(z));
        return ((d - a) * g * b * m * Math.pow(u, b - 1)) / (c * denom);
      }
      if (z === 0) return 0;
      const logFactor = Math.log(z) - (g + 1) * Math.log1p(z);
      return (((d - a) * g * b) / x) * Math.exp(logFactor);
    },
    grad: (x: number, [a, b, c, d, g]: number[]): number[] => {
      if (Number.isNaN(x)) return [NaN, NaN, NaN, NaN, NaN];
      if (x <= 0 || c <= 0 || g <= 0) return [1, 0, 0, 0, 0];
      if (x === Infinity) return [0, 0, 0, 1, 0];
      const m = _fivePlScaleM(g);
      if (!Number.isFinite(m) || m <= 0) return [0, 0, 0, 1, 0];
      const u = x / c;
      const z = m * Math.pow(u, b);
      if (!Number.isFinite(z)) return [0, 0, 0, 1, 0];
      if (z === 0) return [1, 0, 0, 0, 0];
      const logB = Math.log1p(z);
      const dA = Math.exp(-g * logB);
      const dD = 1 - dA;
      const zOverB = z <= 1 ? z / (1 + z) : 1 / (1 + 1 / z);
      const w = Math.exp(Math.log(z) - (g + 1) * logB);
      const dB = w === 0 ? 0 : (d - a) * g * w * Math.log(u);
      const dC = w === 0 ? 0 : (a - d) * ((g * b) / c) * w;
      const dG =
        dA === 0
          ? 0
          : (a - d) * dA * ((((m + 1) * Math.LN2) / (m * g)) * zOverB - logB);
      return [dA, dB, dC, dD, dG];
    },
    invertSignal: (targetY: number, [a, b, c, d, g]: number[]): number => {
      if (
        !Number.isFinite(targetY) ||
        !Number.isFinite(a) ||
        !Number.isFinite(b) ||
        !Number.isFinite(c) ||
        !Number.isFinite(d) ||
        !Number.isFinite(g) ||
        targetY === d ||
        b <= 0 ||
        c <= 0 ||
        g <= 0
      ) {
        return NaN;
      }
      const deltaRatio = (a - targetY) / (targetY - d);
      if (!Number.isFinite(deltaRatio) || deltaRatio <= 0) return NaN;
      const m = _fivePlScaleM(g);
      if (!Number.isFinite(m) || m <= 0) return NaN;
      const inner = Math.expm1(Math.log1p(deltaRatio) / g) / m;
      if (!Number.isFinite(inner) || inner <= 0) return NaN;
      return c * Math.pow(inner, 1 / b);
    },
    k: 5,
    paramNames: [
      PARAM_NAMES.BOTTOM,
      PARAM_NAMES.HILL_SLOPE,
      PARAM_NAMES.EC50,
      PARAM_NAMES.TOP,
      PARAM_NAMES.ASYMMETRY,
    ],
    normLowerBounds: [
      _MIN_NORM_SIGNAL_PARAM,
      _MIN_SLOPE_OR_ASYMMETRY,
      _MIN_NORM_POSITIVE_PARAM,
      _MIN_NORM_SIGNAL_PARAM,
      _MIN_SLOPE_OR_ASYMMETRY,
    ],
    normUpperBounds: [
      _MAX_NORM_SIGNAL_PARAM,
      _MAX_SLOPE_OR_ASYMMETRY,
      _MAX_NORM_POSITIVE_PARAM,
      _MAX_NORM_SIGNAL_PARAM,
      _MAX_SLOPE_OR_ASYMMETRY,
    ],
    unscaleParams: ([a, b, c, d, g], xScale, yMin, yScale) => [
      yMin + yScale * a,
      b,
      xScale * c,
      yMin + yScale * d,
      g,
    ],
  },
};

/**
 * Solves a small dense linear system `A * x = b` via Gaussian elimination with partial pivoting.
 * Returns `null` if the system is singular or produces non-finite entries.
 */
function _solveLinearSystem(matrix: number[][], rhs: number[]): number[] | null {
  const n = rhs.length;
  const a = matrix.map((row) => [...row]);
  const b = [...rhs];

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(a[col][col]);
    for (let row = col + 1; row < n; row++) {
      const absVal = Math.abs(a[row][col]);
      if (absVal > maxAbs) {
        maxAbs = absVal;
        pivotRow = row;
      }
    }
    if (!Number.isFinite(maxAbs) || maxAbs === 0) {
      return null;
    }
    if (pivotRow !== col) {
      const tmpRow = a[col];
      a[col] = a[pivotRow];
      a[pivotRow] = tmpRow;
      const tmpVal = b[col];
      b[col] = b[pivotRow];
      b[pivotRow] = tmpVal;
    }

    const pivot = a[col][col];
    for (let row = col + 1; row < n; row++) {
      const factor = a[row][col] / pivot;
      a[row][col] = 0;
      for (let j = col + 1; j < n; j++) {
        a[row][j] -= factor * a[col][j];
      }
      b[row] -= factor * b[col];
    }
  }

  const sol = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = b[i];
    for (let j = i + 1; j < n; j++) {
      sum -= a[i][j] * sol[j];
    }
    const val = sum / a[i][i];
    if (!Number.isFinite(val)) {
      return null;
    }
    sol[i] = val;
  }
  return sol;
}

/**
 * Evaluates the weighted residual sum of squares for a candidate parameter vector.
 */
function _computeWeightedRss(
  xs: number[],
  ys: number[],
  ws: number[],
  model: _FitModelDefinition,
  params: number[]
): number {
  let rss = 0;
  for (let i = 0; i < xs.length; i++) {
    const pred = model.func(xs[i], params);
    if (!Number.isFinite(pred)) return Infinity;
    const diff = ys[i] - pred;
    rss += ws[i] * diff * diff;
  }
  return Number.isFinite(rss) ? rss : Infinity;
}

/**
 * Fits a closed-form weighted (or ordinary) least squares linear model.
 */
function _fitLinearLeastSquares(
  concentrations: number[],
  readouts: number[],
  weights: number[]
): _ModelOptimizationOutcome {
  const n = concentrations.length;
  if (n === 0 || n !== readouts.length || n !== weights.length) {
    return { params: [NaN, NaN], rss: Infinity, fitSucceeded: false };
  }

  let sumW = 0;
  let sumWX = 0;
  let sumWY = 0;
  for (let i = 0; i < n; i++) {
    const wi = weights[i];
    sumW += wi;
    sumWX += wi * concentrations[i];
    sumWY += wi * readouts[i];
  }
  if (!Number.isFinite(sumW) || sumW <= 0) {
    return { params: [NaN, NaN], rss: Infinity, fitSucceeded: false };
  }

  const meanX = sumWX / sumW;
  const meanY = sumWY / sumW;

  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    const wi = weights[i];
    const dx = concentrations[i] - meanX;
    const dy = readouts[i] - meanY;
    sxx += wi * dx * dx;
    sxy += wi * dx * dy;
  }

  const slope = sxx > 0 ? sxy / sxx : 0;
  const intercept = meanY - slope * meanX;
  const params = [slope, intercept];
  if (!Number.isFinite(slope) || !Number.isFinite(intercept)) {
    return { params: [NaN, NaN], rss: Infinity, fitSucceeded: false };
  }

  let rss = 0;
  for (let i = 0; i < n; i++) {
    const diff = readouts[i] - (slope * concentrations[i] + intercept);
    rss += weights[i] * diff * diff;
  }
  const fitSucceeded = Number.isFinite(rss);
  return { params, rss: fitSucceeded ? rss : Infinity, fitSucceeded };
}

/**
 * Runs bounded Marquardt-scaled Levenberg-Marquardt optimization in normalized `(x', y')` space
 * using exact analytical gradients and strict step-acceptance rollback.
 */
function _runMarquardtLM(
  xNorm: number[],
  yNorm: number[],
  sqrtWNorm: number[],
  model: _FitModelDefinition,
  initialNormParams: number[]
): { params: number[]; rss: number; succeeded: boolean } {
  const n = xNorm.length;
  const k = model.k;
  const lower = model.normLowerBounds;
  const upper = model.normUpperBounds;

  let params = new Array<number>(k);
  for (let j = 0; j < k; j++) {
    const v = initialNormParams[j];
    params[j] = Number.isFinite(v) ? _clamp(v, lower[j], upper[j]) : _clamp(0, lower[j], upper[j]);
  }

  let residuals = new Array<number>(n);
  let rss = 0;
  for (let i = 0; i < n; i++) {
    const pred = model.func(xNorm[i], params);
    if (!Number.isFinite(pred)) {
      return { params, rss: Infinity, succeeded: false };
    }
    const r = sqrtWNorm[i] * (yNorm[i] - pred);
    residuals[i] = r;
    rss += r * r;
  }
  if (!Number.isFinite(rss)) {
    return { params, rss: Infinity, succeeded: false };
  }
  if (rss === 0) {
    return { params, rss: 0, succeeded: true };
  }

  let lambda = _LM_INITIAL_LAMBDA;
  const jtj: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const jtr = new Array<number>(k).fill(0);
  const damped: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));

  for (let iter = 0; iter < _LM_MAX_ITERATIONS; iter++) {
    for (let r = 0; r < k; r++) {
      jtr[r] = 0;
      for (let c = 0; c < k; c++) jtj[r][c] = 0;
    }

    let gradFinite = true;
    for (let i = 0; i < n; i++) {
      const gRow = model.grad(xNorm[i], params);
      const sw = sqrtWNorm[i];
      const ri = residuals[i];
      for (let r = 0; r < k; r++) {
        const jir = sw * gRow[r];
        if (!Number.isFinite(jir)) {
          gradFinite = false;
          break;
        }
        jtr[r] += jir * ri;
        for (let c = r; c < k; c++) {
          jtj[r][c] += jir * sw * gRow[c];
        }
      }
      if (!gradFinite) break;
    }
    if (!gradFinite) break;

    for (let r = 0; r < k; r++) {
      for (let c = 0; c < r; c++) {
        jtj[r][c] = jtj[c][r];
      }
    }

    // Check projected gradient optimality on the feasible box
    let maxProjGrad = 0;
    for (let j = 0; j < k; j++) {
      const gj = jtr[j];
      const atLower = params[j] <= lower[j] && gj <= 0;
      const atUpper = params[j] >= upper[j] && gj >= 0;
      if (!atLower && !atUpper) {
        const absG = Math.abs(gj);
        if (absG > maxProjGrad) maxProjGrad = absG;
      }
    }
    if (maxProjGrad <= _LM_GRAD_TOL * (1 + rss)) {
      break;
    }

    let stepAccepted = false;
    let shouldStop = false;

    for (let inner = 0; inner < _LM_MAX_INNER_STEPS; inner++) {
      for (let r = 0; r < k; r++) {
        for (let c = 0; c < k; c++) {
          damped[r][c] = jtj[r][c];
        }
        const diagScale = Math.max(jtj[r][r], 1e-8);
        damped[r][r] = jtj[r][r] + lambda * diagScale;
      }

      const delta = _solveLinearSystem(damped, jtr);
      if (!delta) {
        lambda *= 5;
        if (lambda > _LM_MAX_LAMBDA) break;
        continue;
      }

      const cand = new Array<number>(k);
      let anyMoved = false;
      for (let j = 0; j < k; j++) {
        const nextVal = _clamp(params[j] + delta[j], lower[j], upper[j]);
        cand[j] = nextVal;
        if (nextVal !== params[j]) anyMoved = true;
      }

      if (!anyMoved) {
        lambda *= 5;
        if (lambda > _LM_MAX_LAMBDA) break;
        continue;
      }

      const candResiduals = new Array<number>(n);
      let candRss = 0;
      let candValid = true;
      for (let i = 0; i < n; i++) {
        const pred = model.func(xNorm[i], cand);
        if (!Number.isFinite(pred)) {
          candValid = false;
          break;
        }
        const r = sqrtWNorm[i] * (yNorm[i] - pred);
        candResiduals[i] = r;
        candRss += r * r;
      }

      if (candValid && Number.isFinite(candRss) && candRss < rss) {
        const relRss = (rss - candRss) / Math.max(rss, 1e-300);
        let maxRelStep = 0;
        for (let j = 0; j < k; j++) {
          const rel = Math.abs(cand[j] - params[j]) / Math.max(Math.abs(params[j]), 1e-8);
          if (rel > maxRelStep) maxRelStep = rel;
        }

        params = cand;
        residuals = candResiduals;
        rss = candRss;
        lambda = Math.max(_LM_MIN_LAMBDA, lambda / 3);
        stepAccepted = true;

        if (
          rss === 0 ||
          (relRss < _LM_REL_RSS_TOL && maxRelStep < _LM_REL_PARAM_TOL) ||
          maxRelStep < 1e-13
        ) {
          shouldStop = true;
        }
        break;
      }

      lambda *= 5;
      if (lambda > _LM_MAX_LAMBDA) break;
    }

    if (!stepAccepted || shouldStop) {
      break;
    }
  }

  return { params, rss, succeeded: Number.isFinite(rss) && params.every((v) => Number.isFinite(v)) };
}

/**
 * Computes coordinate normalization transforms (`xScale`, `yMin`, `yScale`, `sqrtWNorm`)
 * without spread calls (`SEC-02`) so nonlinear optimization is scale-invariant across
 * 36+ orders of magnitude.
 */
function _normalizeDataForNonlinear(
  concentrations: number[],
  readouts: number[],
  weights: number[]
): {
  xScale: number;
  yMin: number;
  yScale: number;
  xNorm: number[];
  yNorm: number[];
  sqrtWNorm: number[];
  positiveCount: number;
} {
  const n = concentrations.length;
  let sumLogX = 0;
  let positiveCount = 0;
  let yMin = Infinity;
  let yMax = -Infinity;
  let sumW = 0;

  for (let i = 0; i < n; i++) {
    const xi = concentrations[i];
    const yi = readouts[i];
    if (xi > 0) {
      sumLogX += Math.log(xi);
      positiveCount++;
    }
    if (yi < yMin) yMin = yi;
    if (yi > yMax) yMax = yi;
    sumW += weights[i];
  }

  const rawXScale = positiveCount > 0 ? Math.exp(sumLogX / positiveCount) : 1;
  const xScale = Number.isFinite(rawXScale) && rawXScale > 0 ? rawXScale : 1;
  const ySpan = yMax - yMin;
  const yScale = Number.isFinite(ySpan) && ySpan > 0 ? ySpan : 1;
  const wMean = sumW > 0 && Number.isFinite(sumW) ? sumW / n : 1;

  const xNorm = new Array<number>(n);
  const yNorm = new Array<number>(n);
  const sqrtWNorm = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    xNorm[i] = concentrations[i] / xScale;
    yNorm[i] = (readouts[i] - yMin) / yScale;
    sqrtWNorm[i] = Math.sqrt(weights[i] / wMean);
  }

  return { xScale, yMin, yScale, xNorm, yNorm, sqrtWNorm, positiveCount };
}

/**
 * Runs multi-start normalized 4PL optimization and returns the best normalized parameters.
 */
function _optimizeNormalized4PL(
  xNorm: number[],
  yNorm: number[],
  sqrtWNorm: number[],
  groups: _ConcGroup[]
): { normParams: number[]; normRss: number; succeeded: boolean } {
  const model4pl = _FIT_MODELS["4pl"];
  const { a0, d0, aEnd, dEnd, posGroups } = _estimateNormalizedAsymptotes(groups);
  const { c0, b0 } = _estimateMidpointAndSlope(posGroups, a0, d0);
  const { c0: cEnd, b0: bEnd } = _estimateMidpointAndSlope(posGroups, aEnd, dEnd);

  const seeds: number[][] = [
    [a0, b0, c0, d0],
    [aEnd, bEnd, cEnd, dEnd],
    [aEnd, 1.0, cEnd, dEnd],
    [aEnd, 4.0, cEnd, dEnd],
    [aEnd, 10.0, cEnd, dEnd],
    [a0, 1.0, 1.0, d0],
  ];

  let bestParams: number[] = seeds[0];
  let bestRss = Infinity;
  let anySucceeded = false;

  for (let s = 0; s < seeds.length; s++) {
    const res = _runMarquardtLM(xNorm, yNorm, sqrtWNorm, model4pl, seeds[s]);
    if (res.succeeded && res.rss < bestRss) {
      bestRss = res.rss;
      bestParams = res.params;
      anySucceeded = true;
      if (bestRss <= 1e-24) break;
    }
  }

  return { normParams: bestParams, normRss: bestRss, succeeded: anySucceeded };
}

/**
 * Fits a nonlinear model (`langmuir`, `4pl`, or `5pl`) using normalized multi-start
 * Marquardt-scaled Levenberg-Marquardt optimization.
 *
 * For `5pl`, warm-starting from the converged `4pl` optimum at `g = 1` guarantees
 * `RSS(5PL) <= RSS(4PL)`.
 */
function _fitNonlinearModel(
  concentrations: number[],
  readouts: number[],
  weights: number[],
  method: Exclude<FitModelName, "linear">
): _ModelOptimizationOutcome {
  const model = _FIT_MODELS[method];
  const n = concentrations.length;
  if (n === 0) {
    return { params: new Array<number>(model.k).fill(NaN), rss: Infinity, fitSucceeded: false };
  }

  const { xScale, yMin, yScale, xNorm, yNorm, sqrtWNorm, positiveCount } =
    _normalizeDataForNonlinear(concentrations, readouts, weights);

  if (positiveCount === 0) {
    return { params: new Array<number>(model.k).fill(NaN), rss: Infinity, fitSucceeded: false };
  }

  const groups = _groupSortedByConc(xNorm, yNorm);

  const best: { params: number[] | null; rss: number } = {
    params: null,
    rss: Infinity,
  };

  const considerNormCandidate = (normParams: number[], candidateSucceeded: boolean): void => {
    if (!candidateSucceeded) return;
    const origParams = model.unscaleParams(normParams, xScale, yMin, yScale);
    if (!origParams.every((v) => Number.isFinite(v))) return;
    const origRss = _computeWeightedRss(concentrations, readouts, weights, model, origParams);
    if (Number.isFinite(origRss) && origRss < best.rss) {
      best.rss = origRss;
      best.params = origParams;
    }
  };

  if (method === "langmuir") {
    const { a0, d0, aEnd, dEnd, posGroups } = _estimateNormalizedAsymptotes(groups);
    const { c0 } = _estimateMidpointAndSlope(posGroups, a0, d0);
    const { c0: cEnd } = _estimateMidpointAndSlope(posGroups, aEnd, dEnd);

    const seeds: number[][] = [
      [a0, d0 - a0, c0],
      [aEnd, dEnd - aEnd, cEnd],
      [aEnd, dEnd - aEnd, 1.0],
    ];

    for (let s = 0; s < seeds.length; s++) {
      const res = _runMarquardtLM(xNorm, yNorm, sqrtWNorm, model, seeds[s]);
      considerNormCandidate(res.params, res.succeeded);
      if (best.rss === 0) break;
    }
  } else if (method === "4pl") {
    const res4 = _optimizeNormalized4PL(xNorm, yNorm, sqrtWNorm, groups);
    considerNormCandidate(res4.normParams, res4.succeeded);
  } else {
    // 5PL: always warm-start from converged 4PL optimum at g = 1, guaranteeing RSS(5PL) <= RSS(4PL)
    const res4 = _optimizeNormalized4PL(xNorm, yNorm, sqrtWNorm, groups);
    const [a4, b4, c4, d4] = res4.normParams;

    if (res4.succeeded) {
      // Exact nested 4PL baseline in original space
      considerNormCandidate([a4, b4, c4, d4, 1.0], true);
    }

    const seeds5: number[][] = res4.succeeded
      ? [
          [a4, b4, c4, d4, 1.0],
          [a4, b4, c4, d4, 0.5],
          [a4, b4, c4, d4, 2.0],
        ]
      : [
          [0, 1.0, 1.0, 1.0, 1.0],
          [0, 1.0, 1.0, 1.0, 0.5],
          [0, 1.0, 1.0, 1.0, 2.0],
        ];

    for (let s = 0; s < seeds5.length; s++) {
      const res = _runMarquardtLM(xNorm, yNorm, sqrtWNorm, model, seeds5[s]);
      considerNormCandidate(res.params, res.succeeded);
      if (best.rss === 0) break;
    }
  }

  if (best.params !== null && Number.isFinite(best.rss)) {
    return { params: best.params, rss: best.rss, fitSucceeded: true };
  }

  return {
    params: new Array<number>(model.k).fill(NaN),
    rss: Infinity,
    fitSucceeded: false,
  };
}

/**
 * Computes goodness-of-fit statistics (`rss`, `rmse`, `rse`, `r2`, `aicc`, `bic`)
 * using Burnham-Anderson `K = k + 1` (counting the residual variance parameter).
 */
function _calculateFitMetrics(
  readouts: number[],
  weights: number[],
  weightedRss: number,
  k: number,
  fitSucceeded: boolean
): FitMetrics {
  const n = readouts.length;
  if (n === 0 || !fitSucceeded || !Number.isFinite(weightedRss)) {
    return {
      rss: Infinity,
      rmse: Infinity,
      rse: NaN,
      r2: 0,
      aicc: Infinity,
      bic: Infinity,
    };
  }

  let sumW = 0;
  let sumWY = 0;
  let sumLogW = 0;
  for (let i = 0; i < n; i++) {
    const wi = weights[i];
    sumW += wi;
    sumWY += wi * readouts[i];
    if (wi !== 1) {
      sumLogW += Math.log(wi);
    }
  }
  const meanYw = sumWY / sumW;

  let weightedTss = 0;
  for (let i = 0; i < n; i++) {
    const diff = readouts[i] - meanYw;
    weightedTss += weights[i] * diff * diff;
  }

  const r2 = weightedTss === 0 ? 0 : 1 - weightedRss / weightedTss;
  const rmse = Math.sqrt(Math.max(0, weightedRss / n));
  const rse = n > k ? Math.sqrt(Math.max(0, weightedRss / (n - k))) : NaN;

  // Burnham-Anderson K = k + 1 (k regression parameters + 1 residual variance parameter sigma^2).
  // Exact zero-residual fits use a scale-relative RSS floor so valid exact fits get finite negative AICc/BIC.
  const K = k + 1;
  const epsRss = Math.max(Number.MIN_VALUE, weightedTss * 1e-30, 1e-300);
  const effectiveRss = weightedRss > 0 ? weightedRss : epsRss;
  const logLikTerm = n * Math.log(effectiveRss / n) - sumLogW;

  const aicc =
    n > K + 1 ? logLikTerm + 2 * K + (2 * K * (K + 1)) / (n - K - 1) : Infinity;
  const bic = n > K ? logLikTerm + K * Math.log(n) : Infinity;

  return {
    rss: weightedRss,
    rmse,
    rse,
    r2,
    aicc,
    bic,
  };
}

/**
 * Returns a `k × k` matrix filled with `NaN` to represent an invalid or rank-deficient covariance matrix.
 */
function _nanMatrix(k: number): number[][] {
  return Array.from({ length: k }, () => new Array<number>(k).fill(NaN));
}

/** Result of QR + one-sided Jacobi SVD covariance computation. */
interface _CovarianceDecomposition {
  cov: number[][];
  valid: boolean;
  colNorm: number[];
  vMat: number[][];
  sigma: number[];
}

/**
 * Computes parameter covariance `mse * (J_w^T J_w)^{-1}` directly from the column-scaled
 * weighted Jacobian `J_w` via Householder QR followed by one-sided Jacobi SVD on `R`,
 * avoiding squaring the condition number and cleanly detecting rank deficiency.
 */
function _calculateCovarianceMatrix(
  concentrations: number[],
  weights: number[],
  params: number[],
  model: _FitModelDefinition,
  mse: number,
  uniqueXCount: number,
  fitSucceeded: boolean
): _CovarianceDecomposition {
  const n = concentrations.length;
  const k = model.k;
  const invalid = (): _CovarianceDecomposition => ({
    cov: _nanMatrix(k),
    valid: false,
    colNorm: [],
    vMat: [],
    sigma: [],
  });

  if (
    !fitSucceeded ||
    n <= k ||
    uniqueXCount < k ||
    !Number.isFinite(mse) ||
    mse < 0 ||
    k <= 0
  ) {
    return invalid();
  }

  // Step 1: Build weighted Jacobian J_w (n x k)
  const jw: number[][] = Array.from({ length: n }, () => new Array<number>(k));
  for (let i = 0; i < n; i++) {
    const sw = Math.sqrt(weights[i]);
    const gradRow = model.grad(concentrations[i], params);
    for (let j = 0; j < k; j++) {
      const val = sw * gradRow[j];
      if (!Number.isFinite(val)) {
        return invalid();
      }
      jw[i][j] = val;
    }
  }

  // Step 2: Column-scale J_w -> A so every column has Euclidean norm 1
  const colNorm = new Array<number>(k);
  const a: number[][] = Array.from({ length: n }, () => new Array<number>(k));
  for (let j = 0; j < k; j++) {
    let maxAbs = 0;
    for (let i = 0; i < n; i++) {
      const absVal = Math.abs(jw[i][j]);
      if (absVal > maxAbs) maxAbs = absVal;
    }
    if (maxAbs === 0 || !Number.isFinite(maxAbs)) {
      return invalid();
    }
    let sumSq = 0;
    for (let i = 0; i < n; i++) {
      const scaled = jw[i][j] / maxAbs;
      sumSq += scaled * scaled;
    }
    const norm = maxAbs * Math.sqrt(sumSq);
    if (norm === 0 || !Number.isFinite(norm)) {
      return invalid();
    }
    colNorm[j] = norm;
    for (let i = 0; i < n; i++) {
      a[i][j] = jw[i][j] / norm;
    }
  }

  // Step 3: Householder QR of A (n x k) -> upper-triangular R (k x k)
  for (let col = 0; col < k; col++) {
    let maxAbs = 0;
    for (let i = col; i < n; i++) {
      const absVal = Math.abs(a[i][col]);
      if (absVal > maxAbs) maxAbs = absVal;
    }
    if (maxAbs === 0) {
      return invalid();
    }

    let sumSq = 0;
    for (let i = col; i < n; i++) {
      const s = a[i][col] / maxAbs;
      sumSq += s * s;
    }
    const xNorm = maxAbs * Math.sqrt(sumSq);
    const alpha = a[col][col] >= 0 ? -xNorm : xNorm;

    const vLen = n - col;
    const v = new Array<number>(vLen);
    v[0] = a[col][col] - alpha;
    for (let i = 1; i < vLen; i++) {
      v[i] = a[col + i][col];
    }

    let vNormSq = 0;
    for (let i = 0; i < vLen; i++) vNormSq += v[i] * v[i];
    if (vNormSq === 0) continue;

    a[col][col] = alpha;
    for (let i = col + 1; i < n; i++) a[i][col] = 0;

    for (let j = col + 1; j < k; j++) {
      let dot = 0;
      for (let i = 0; i < vLen; i++) {
        dot += v[i] * a[col + i][j];
      }
      const factor = (2 * dot) / vNormSq;
      for (let i = 0; i < vLen; i++) {
        a[col + i][j] -= factor * v[i];
      }
    }
  }

  // Extract k x k upper-triangular R into B for one-sided Jacobi SVD (R = U * Sigma * V^T)
  const bMat: number[][] = new Array<number[]>(k);
  const vMat: number[][] = new Array<number[]>(k);
  for (let r = 0; r < k; r++) {
    const bRow = new Array<number>(k).fill(0);
    const vRow = new Array<number>(k).fill(0);
    for (let c = r; c < k; c++) {
      bRow[c] = a[r][c];
    }
    vRow[r] = 1;
    bMat[r] = bRow;
    vMat[r] = vRow;
  }

  // Step 4: One-sided Jacobi SVD on R (k <= 5 converges in < 10 sweeps)
  const maxSweeps = 60;
  for (let sweep = 0; sweep < maxSweeps; sweep++) {
    let converged = true;
    for (let p = 0; p < k - 1; p++) {
      for (let q = p + 1; q < k; q++) {
        let app = 0;
        let aqq = 0;
        let apq = 0;
        for (let i = 0; i < k; i++) {
          const bp = bMat[i][p];
          const bq = bMat[i][q];
          app += bp * bp;
          aqq += bq * bq;
          apq += bp * bq;
        }

        const scale = Math.sqrt(app * aqq);
        if (scale === 0 || Math.abs(apq) <= 1e-15 * scale) {
          continue;
        }
        converged = false;

        const tau = (aqq - app) / (2 * apq);
        const t =
          tau >= 0 ? 1 / (tau + Math.hypot(1, tau)) : -1 / (-tau + Math.hypot(1, tau));
        const c = 1 / Math.hypot(1, t);
        const s = t * c;

        for (let i = 0; i < k; i++) {
          const bp = bMat[i][p];
          const bq = bMat[i][q];
          bMat[i][p] = c * bp - s * bq;
          bMat[i][q] = s * bp + c * bq;

          const vp = vMat[i][p];
          const vq = vMat[i][q];
          vMat[i][p] = c * vp - s * vq;
          vMat[i][q] = s * vp + c * vq;
        }
      }
    }
    if (converged) break;
  }

  // Step 5: Extract singular values and verify full numerical rank
  const sigma = new Array<number>(k);
  let sigmaMax = 0;
  for (let r = 0; r < k; r++) {
    let sumSq = 0;
    for (let i = 0; i < k; i++) {
      sumSq += bMat[i][r] * bMat[i][r];
    }
    const sVal = Math.sqrt(sumSq);
    if (!Number.isFinite(sVal)) {
      return invalid();
    }
    sigma[r] = sVal;
    if (sVal > sigmaMax) sigmaMax = sVal;
  }

  const rankTol = Math.max(n, k) * Number.EPSILON * sigmaMax * 10;
  if (!Number.isFinite(sigmaMax) || sigmaMax <= 0) {
    return invalid();
  }
  for (let r = 0; r < k; r++) {
    if (sigma[r] <= rankTol) {
      return invalid();
    }
  }

  // Step 6: Assemble symmetric positive-semidefinite covariance matrix
  const cov: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  for (let i = 0; i < k; i++) {
    for (let j = i; j < k; j++) {
      let sum = 0;
      for (let r = 0; r < k; r++) {
        const invSig = 1 / sigma[r];
        sum += vMat[i][r] * vMat[j][r] * invSig * invSig;
      }
      const val = mse * (sum / (colNorm[i] * colNorm[j]));
      if (!Number.isFinite(val)) {
        return invalid();
      }
      cov[i][j] = val;
      cov[j][i] = val;
    }
  }

  return { cov, valid: true, colNorm, vMat, sigma };
}

/**
 * Creates a standardized failed `FitResult` with non-finite metrics and `NaN` predictions/CIs.
 */
function _createFailedFitResult(
  method: FitModelName,
  model: _FitModelDefinition | undefined,
  actualX: number[],
  actualY: number[],
  uniqueXCount: number,
  outWeights?: number[]
): FitResult {
  const k = model ? model.k : 0;
  const parameters: Record<string, number> = {};
  if (model) {
    for (let i = 0; i < model.paramNames.length; i++) {
      parameters[model.paramNames[i]] = NaN;
    }
  }
  const result: FitResult = {
    method,
    fitSucceeded: false,
    parameters,
    metrics: {
      rss: Infinity,
      rmse: Infinity,
      rse: NaN,
      r2: 0,
      aicc: Infinity,
      bic: Infinity,
    },
    predict: () => NaN,
    predictDeriv: () => NaN,
    getSE: () => NaN,
    getCI: () => ({ low: NaN, high: NaN }),
    actualX,
    actualY,
    uniqueXCount,
    k,
    cov: _nanMatrix(k),
    mse: NaN,
  };
  if (outWeights !== undefined) {
    result.weights = outWeights;
  }
  return result;
}

/**
 * Analytically inverts a fitted calibration curve to solve for positive concentration `x` at `targetSignal`.
 *
 * @param fit - Completed regression fit result.
 * @param targetSignal - Target signal readout (e.g. detection limit `L_D`) to invert.
 * @returns Strictly positive concentration corresponding to `targetSignal`, or `NaN` if out of domain or fit failed.
 */
export function invertFittedSignal(fit: FitResult, targetSignal: number): number {
  if (!fit || !fit.fitSucceeded || !Number.isFinite(fit.metrics.rmse)) return NaN;
  if (!Number.isFinite(targetSignal)) return NaN;
  if (!Object.hasOwn(_FIT_MODELS, fit.method)) return NaN;
  const model = _FIT_MODELS[fit.method];
  const orderedParams = model.paramNames.map((name) => fit.parameters[name]);
  if (orderedParams.some((val) => !Number.isFinite(val))) return NaN;
  const concentration = model.invertSignal(targetSignal, orderedParams);
  return Number.isFinite(concentration) && concentration > 0 ? concentration : NaN;
}

/**
 * Fits a dose-response regression model (`linear`, `langmuir`, `4pl`, or `5pl`) to standard calibration data,
 * supporting optional non-negative finite weights for weighted least squares (WLS).
 *
 * @param concentrations - Array of standard calibrator concentrations (`x`).
 * @param readouts - Array of measured signal readouts (`y`).
 * @param method - Regression model identifier.
 * @param weights - Optional array of non-negative finite observation weights (defaults to `1` for all points).
 * @returns Complete `FitResult` including fitted parameters, metrics, analytical prediction/derivative, `getSE`, and Student-t 95% CI.
 */
export const fitData = (
  concentrations: number[],
  readouts: number[],
  method: FitModelName,
  weights?: number[]
): FitResult => {
  if (!Object.hasOwn(_FIT_MODELS, method)) {
    return _createFailedFitResult(method, undefined, [], [], 0);
  }
  const model = _FIT_MODELS[method];

  const hasCustomWeights = weights !== undefined;
  if (
    !Array.isArray(concentrations) ||
    !Array.isArray(readouts) ||
    concentrations.length !== readouts.length ||
    (hasCustomWeights && (!Array.isArray(weights) || weights.length !== concentrations.length))
  ) {
    return _createFailedFitResult(method, model, [], [], 0);
  }

  // Filter finite (x, y) pairs and positive finite weights
  const filteredX: number[] = [];
  const filteredY: number[] = [];
  const filteredW: number[] = [];
  for (let i = 0; i < concentrations.length; i++) {
    const xi = concentrations[i];
    const yi = readouts[i];
    const wi = hasCustomWeights ? weights[i] : 1;
    if (Number.isFinite(xi) && Number.isFinite(yi) && Number.isFinite(wi) && wi > 0) {
      filteredX.push(xi);
      filteredY.push(yi);
      filteredW.push(wi);
    }
  }

  const n = filteredX.length;
  const uniqueXCount = _countUniqueX(filteredX);

  if (n === 0 || uniqueXCount < 2) {
    return _createFailedFitResult(
      method,
      model,
      filteredX,
      filteredY,
      uniqueXCount,
      hasCustomWeights ? filteredW : undefined
    );
  }

  const { params, rss, fitSucceeded } =
    method === "linear"
      ? _fitLinearLeastSquares(filteredX, filteredY, filteredW)
      : _fitNonlinearModel(filteredX, filteredY, filteredW, method);

  if (!fitSucceeded) {
    return _createFailedFitResult(
      method,
      model,
      filteredX,
      filteredY,
      uniqueXCount,
      hasCustomWeights ? filteredW : undefined
    );
  }

  const metrics = _calculateFitMetrics(filteredY, filteredW, rss, model.k, fitSucceeded);
  const mse = n > model.k ? rss / (n - model.k) : NaN;
  const { cov, valid: covValid, colNorm, vMat, sigma } = _calculateCovarianceMatrix(
    filteredX,
    filteredW,
    params,
    model,
    mse,
    uniqueXCount,
    fitSucceeded
  );

  const parameters: Record<string, number> = {};
  for (let i = 0; i < model.paramNames.length; i++) {
    parameters[model.paramNames[i]] = params[i];
  }

  const tCrit95 = n > model.k ? tinv(0.975, n - model.k) : NaN;
  const sqrtMse = covValid && Number.isFinite(mse) && mse >= 0 ? Math.sqrt(mse) : NaN;

  // Evaluate sqrt(g^T * cov * g) in backward-stable SVD-factored form:
  // sqrt(mse) * ||Sigma^{-1} V^T D^{-1} g||_2 avoids squaring kappa(J) or cancellation.
  const getSE = (val: number): number => {
    if (!covValid || !Number.isFinite(sqrtMse) || Number.isNaN(val)) return NaN;
    const g = model.grad(val, params);
    const scaledG = new Array<number>(model.k);
    for (let i = 0; i < model.k; i++) {
      const gi = g[i];
      if (!Number.isFinite(gi)) return NaN;
      scaledG[i] = gi / colNorm[i];
    }
    let normSq = 0;
    for (let r = 0; r < model.k; r++) {
      let proj = 0;
      for (let i = 0; i < model.k; i++) {
        proj += vMat[i][r] * scaledG[i];
      }
      const term = proj / sigma[r];
      if (!Number.isFinite(term)) return NaN;
      normSq += term * term;
    }
    if (!Number.isFinite(normSq) || normSq < 0) return NaN;
    return sqrtMse * Math.sqrt(normSq);
  };

  const result: FitResult = {
    method,
    fitSucceeded,
    parameters,
    metrics,
    predict: (val: number): number => model.func(val, params),
    predictDeriv: (val: number): number => model.dfdx(val, params),
    getSE,
    getCI: (val: number): { low: number; high: number } => {
      if (!Number.isFinite(tCrit95)) {
        return { low: NaN, high: NaN };
      }
      const pred = model.func(val, params);
      const se = getSE(val);
      if (!Number.isFinite(pred) || !Number.isFinite(se)) {
        return { low: NaN, high: NaN };
      }
      const margin = tCrit95 * se;
      return {
        low: pred - margin,
        high: pred + margin,
      };
    },
    actualX: filteredX,
    actualY: filteredY,
    uniqueXCount,
    k: model.k,
    cov,
    mse,
  };

  if (hasCustomWeights) {
    result.weights = filteredW;
  }

  return result;
};
