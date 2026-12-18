import { fitData, invertFittedSignal, type FitResult } from "./fitting";
import { sampleStdDevVarianceFactor, tinv } from "./tDistribution";
import {
  BLANK_CV_WARNING_THRESHOLD,
  STANDARD_CV_WARNING_THRESHOLD,
  type FitMethod,
  type FitModelName,
  type StandardRow,
} from "../constants";

export { tinv };

/** Default Type I (false positive) error rate `alpha` for the decision limit `L_C`. */
const _DEFAULT_ALPHA = 0.05;

/** Default Type II (false negative) error rate `beta` for the detection limit `L_D`. */
const _DEFAULT_BETA = 0.05;

/** Numerical zero tolerance for denominators and near-zero mean checks. */
const _NUMERIC_ZERO_TOLERANCE = 1e-12;

/** Relative tolerance (in log-ratio space) within which two LOD values are considered equal. */
const _EQUAL_RATIO_TOLERANCE = 0.01;

/** Fold-change threshold above which sensitivity ratios are formatted with 1 decimal place instead of 2. */
const _SINGLE_DECIMAL_RATIO_THRESHOLD = 10;

/** Maximum fold-change rendered in plain numeric format before capping at `>10⁶×`. */
const _MAX_PLAIN_FOLD_CHANGE = 1e6;

/** Minimum acceptable coefficient of determination (`R²`) before triggering a fit quality warning. */
const _MIN_ACCEPTABLE_R2 = 0.95;

/** Minimum fraction of dynamic signal span required for a high-tail drop to qualify as a Hook Effect. */
const _HOOK_EFFECT_MIN_SPAN_FRACTION = 0.1;

/** Minimum signal-to-noise z-score (`drop / SE_diff`) required to flag a statistically significant Hook Effect. */
const _HOOK_EFFECT_MIN_Z = 2.5;

/** Minimum strictly positive mean threshold required to compute a meaningful replicate CV% warning. */
const _NON_ZERO_MEAN_EPSILON = 1e-9;

/** High-to-low concentration SD ratio threshold above which heteroscedasticity warning is emitted in unweighted mode. */
const _HETEROSCEDASTICITY_WARNING_RATIO = 3;

/** Number of Iteratively Reweighted Least Squares (IRLS) iterations for `1/y²` weighting. */
const _IRLS_ITERATIONS = 3;

/** Fraction of total signal span used to floor `1/y²` IRLS weights near zero/negative signals. */
const _WEIGHT_FLOOR_SPAN_FRACTION = 0.01;

/** Absolute minimum floor for `1/y²` IRLS weight denominators. */
const _MIN_WEIGHT_FLOOR = 1e-12;

/** Clamp on shifted log-weights so normalized IRLS weights never overflow/underflow IEEE-754 doubles. */
const _MAX_ABS_LOG_WEIGHT = 500;

/** Maximum number of lowest positive replicate concentration groups pooled in CLSI EP17-A2 `low-conc` mode. */
const _LOW_CONC_POOL_GROUP_LIMIT = 3;

/** Maximum permitted step count in `generateSerialDilutionRows`. */
const _MAX_SERIAL_DILUTION_STEPS = 50;

/** Strict full-token finite decimal/scientific number pattern matching `parseReplicateTokens`. */
const _STRICT_FINITE_NUMBER_REGEX =
  /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/** Replicate signal delimiter pattern matching `parseReplicateTokens` (comma, semicolon, or tab). */
const _SIGNAL_DELIMITER_REGEX = /[,;\t]+/;

/** Ordered list of candidate regression models evaluated during comparison and auto-selection. */
const _CANDIDATE_MODELS: readonly FitModelName[] = [
  "linear",
  "langmuir",
  "4pl",
  "5pl",
];

/** Monotonic counter guaranteeing unique row IDs across rapid `generateSerialDilutionRows` calls. */
let _dilutionRowIdCounter = 0;

/** Single standard calibrator measurement pair (concentration and signal readout). */
export interface StandardData {
  concentration: number;
  readout: number;
}

/** Summary replicate statistics for a single concentration row or blank control. */
export interface ReplicateStats {
  n: number;
  mean: number;
  sd: number;
  cv: number;
}

/** Configuration parameters for generating a geometric serial dilution or multiplication series. */
export interface SerialDilutionOptions {
  startConcentration: number;
  dilutionFactor: number;
  steps: number;
  direction: "dilution" | "serial";
}

/** Optional statistical weighting and replicate variance-pooling configuration for `calculateAdvancedLoD`. */
export interface LoDCalculationOptions {
  weighting?: "none" | "1/y2";
  sdPooling?: "all" | "low-conc";
}

/** Complete statistical output of Currie (1968) / Holstein et al. (2015) Limit of Detection analysis. */
export interface AdvancedLoDResult {
  lc: number;
  ld: number;
  lodConc: number;
  lodCI: { low: number; high: number };
  meanBlank: number;
  sdBlank: number;
  sdPooled: number;
  isDecreasing: boolean;
  weighting: "none" | "1/y2";
  sdPooling: "all" | "low-conc";
  heteroscedasticityRatio: number;
  fit: FitResult;
  comparison: {
    fits: Record<string, FitResult>;
    betterMethod: FitModelName;
  };
}

/** Internal aggregated summary for a distinct positive concentration level. */
interface _ConcentrationGroup {
  conc: number;
  values: number[];
  n: number;
  mean: number;
  sd: number;
  cv: number;
  sumSq: number;
  df: number;
}

/** Internal provenance of the resolved pooled standard deviation for Welch-Satterthwaite df propagation. */
type _PooledNoiseSource = "replicates" | "fit-rse" | "blank-sd";

/**
 * Computes the minimum and maximum of a numeric array iteratively without argument-spread recursion (`SEC-02`).
 */
function _minMax(values: readonly number[]): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return { min, max };
}

/**
 * Strictly parses a trimmed numeric token, rejecting partial numeric strings, hex literals, and non-finite values.
 */
function _parseStrictFiniteNumber(token: string): number {
  const trimmed = token.trim();
  if (!trimmed || !_STRICT_FINITE_NUMBER_REGEX.test(trimmed)) {
    return NaN;
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    return NaN;
  }
  return Object.is(value, -0) ? 0 : value;
}

/**
 * Normalizes a positive concentration into a canonical IEEE-754 grouping key (`toPrecision(12)`)
 * so floating-point equivalents such as `0.1 + 0.2` and `0.3` map to the same replicate group.
 */
function _normalizeConcKey(conc: number): number {
  return Number(conc.toPrecision(12));
}

/**
 * Calculates the sample mean and unbiased sample standard deviation (`n - 1` denominator) of a numeric array.
 */
function _calculateSampleStats(values: readonly number[]): {
  mean: number;
  sd: number;
  sumSq: number;
} {
  if (values.length === 0) {
    return { mean: NaN, sd: NaN, sumSq: 0 };
  }
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
  }
  const mean = sum / values.length;
  if (values.length === 1) {
    return { mean, sd: 0, sumSq: 0 };
  }
  let sumSq = 0;
  for (let i = 0; i < values.length; i++) {
    const diff = values[i] - mean;
    sumSq += diff * diff;
  }
  return {
    mean,
    sd: Math.sqrt(sumSq / (values.length - 1)),
    sumSq,
  };
}

/**
 * Groups positive finite standard observations by normalized concentration using a `Map` (`SEC-04`),
 * returning groups sorted in ascending concentration order.
 */
function _groupStandardsByConcentration(
  standards: readonly StandardData[]
): _ConcentrationGroup[] {
  const groupMap = new Map<number, number[]>();
  for (let i = 0; i < standards.length; i++) {
    const s = standards[i];
    if (
      !Number.isFinite(s.concentration) ||
      s.concentration <= 0 ||
      !Number.isFinite(s.readout)
    ) {
      continue;
    }
    const key = _normalizeConcKey(s.concentration);
    let bucket = groupMap.get(key);
    if (!bucket) {
      bucket = [];
      groupMap.set(key, bucket);
    }
    bucket.push(s.readout);
  }

  const groups: _ConcentrationGroup[] = [];
  groupMap.forEach((values, conc) => {
    const { mean, sd, sumSq } = _calculateSampleStats(values);
    const cv =
      Math.abs(mean) > _NUMERIC_ZERO_TOLERANCE ? (sd / Math.abs(mean)) * 100 : 0;
    groups.push({
      conc,
      values,
      n: values.length,
      mean,
      sd,
      cv,
      sumSq,
      df: Math.max(0, values.length - 1),
    });
  });

  groups.sort((a, b) => a.conc - b.conc);
  return groups;
}

/**
 * Pools replicate standard deviation across an array of concentration groups with `n >= 2`.
 */
function _poolGroupStandardDeviation(groups: readonly _ConcentrationGroup[]): {
  sd: number;
  df: number;
} {
  let sumSq = 0;
  let df = 0;
  for (let i = 0; i < groups.length; i++) {
    if (groups[i].df > 0) {
      sumSq += groups[i].sumSq;
      df += groups[i].df;
    }
  }
  return {
    sd: df > 0 ? Math.sqrt(sumSq / df) : 0,
    df,
  };
}

/**
 * Computes the high-to-low concentration SD ratio (`maxConcSD / lowConcSD`) across positive
 * concentration groups that have at least 2 replicates (`n >= 2`).
 */
function _computeHeteroscedasticityRatio(
  groups: readonly _ConcentrationGroup[],
  validBlanks: readonly number[],
  sdBlank: number
): number {
  const repGroups = groups.filter((g) => g.n >= 2);
  if (repGroups.length < 2) {
    return 1;
  }

  let maxConcSD = 0;
  for (let i = 0; i < repGroups.length; i++) {
    if (repGroups[i].sd > maxConcSD) {
      maxConcSD = repGroups[i].sd;
    }
  }
  if (maxConcSD <= 0) {
    return 1;
  }

  const lowCount = Math.min(
    _LOW_CONC_POOL_GROUP_LIMIT,
    Math.floor(repGroups.length / 2)
  );
  const { sd: lowConcSD } = _poolGroupStandardDeviation(
    repGroups.slice(0, lowCount)
  );

  if (lowConcSD > 0) {
    return Math.max(1, maxConcSD / lowConcSD);
  }
  if (validBlanks.length >= 2 && Number.isFinite(sdBlank) && sdBlank > 0) {
    return Math.max(1, maxConcSD / sdBlank);
  }
  return Infinity;
}

/**
 * Builds geometric-mean-1 normalized `1 / max(|yHat|, yFloor)^2` IRLS weights.
 * Geometric-mean normalization keeps `sum(ln w_i) = 0`, preserving exact WLS parameter
 * estimates, covariance, and cross-model Gaussian log-likelihood (AICc/BIC) comparability.
 */
function _buildNormalizedInverseSqWeights(
  predictions: readonly number[],
  yFloor: number
): { weights: number[]; meanLogW: number } {
  const n = predictions.length;
  if (n === 0) {
    return { weights: [], meanLogW: 0 };
  }
  const logW = new Array<number>(n);
  let sumLogW = 0;
  for (let i = 0; i < n; i++) {
    const denom = Math.max(Math.abs(predictions[i]), yFloor);
    const lw = -2 * Math.log(denom);
    logW[i] = lw;
    sumLogW += lw;
  }
  const meanLogW = sumLogW / n;
  const weights = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const shifted = Math.max(
      -_MAX_ABS_LOG_WEIGHT,
      Math.min(_MAX_ABS_LOG_WEIGHT, logW[i] - meanLogW)
    );
    weights[i] = Math.exp(shifted);
  }
  return { weights, meanLogW };
}

/**
 * Fits a single regression model either unweighted (`"none"`) or via 3-iteration `1/y²` IRLS (`"1/y2"`).
 */
function _fitModelWithWeighting(
  fitX: number[],
  fitY: number[],
  model: FitModelName,
  weighting: "none" | "1/y2",
  yFloor: number
): { fit: FitResult; meanLogW: number } {
  if (weighting === "none" || fitX.length === 0) {
    return { fit: fitData(fitX, fitY, model), meanLogW: 0 };
  }

  let currentPredictions: number[] = fitY;
  let bestFit: FitResult | null = null;
  let bestMeanLogW = 0;

  for (let iter = 0; iter < _IRLS_ITERATIONS; iter++) {
    const { weights, meanLogW } = _buildNormalizedInverseSqWeights(
      currentPredictions,
      yFloor
    );
    const candidateFit = fitData(fitX, fitY, model, weights);
    if (candidateFit.fitSucceeded) {
      bestFit = candidateFit;
      bestMeanLogW = meanLogW;
      const nextPredictions = new Array<number>(fitX.length);
      for (let i = 0; i < fitX.length; i++) {
        const pred = candidateFit.predict(fitX[i]);
        nextPredictions[i] = Number.isFinite(pred) ? pred : fitY[i];
      }
      currentPredictions = nextPredictions;
    } else if (bestFit === null) {
      bestFit = candidateFit;
      bestMeanLogW = meanLogW;
    } else {
      break;
    }
  }

  if (bestFit === null || !bestFit.fitSucceeded) {
    const fallback = fitData(fitX, fitY, model);
    if (fallback.fitSucceeded) {
      return { fit: fallback, meanLogW: 0 };
    }
  }
  return {
    fit: bestFit ?? fitData(fitX, fitY, model),
    meanLogW: bestMeanLogW,
  };
}

/**
 * Picks the lowest information-criterion model (AICc or BIC) among candidates, breaking near-ties
 * (including exact `-Infinity` ties) in favor of the more parsimonious model (smallest `k`).
 */
function _pickLowestCriterionModel(
  candidates: readonly FitModelName[],
  fits: Record<FitModelName, FitResult>,
  criterion: "aicc" | "bic"
): FitModelName | null {
  let bestMethod: FitModelName | null = null;
  let bestScore = Infinity;
  let bestK = Infinity;

  for (let i = 0; i < candidates.length; i++) {
    const m = candidates[i];
    const fit = fits[m];
    const score = fit.metrics[criterion];
    if (Number.isNaN(score) || score === Infinity) {
      continue;
    }
    if (bestMethod === null) {
      bestMethod = m;
      bestScore = score;
      bestK = fit.k;
      continue;
    }
    const isEqualTie =
      score === bestScore ||
      (Number.isFinite(score) &&
        Number.isFinite(bestScore) &&
        Math.abs(score - bestScore) <= 1e-9);
    if (isEqualTie) {
      if (fit.k < bestK) {
        bestMethod = m;
        bestScore = score;
        bestK = fit.k;
      }
    } else if (score < bestScore) {
      bestMethod = m;
      bestScore = score;
      bestK = fit.k;
    }
  }

  return bestMethod;
}

/**
 * Selects the best-fitting model among candidate regression models using AICc (with BIC fallback for
 * small sample sizes where higher-parameter identifiable models lack finite AICc), disqualifying failed
 * or non-identifiable models (`uniqueXCount < k`) and preferring `linear` on flat/zero-variance data.
 */
function _selectBestFitModel(
  fits: Record<FitModelName, FitResult>,
  fitY: readonly number[]
): FitModelName {
  if (fitY.length > 0) {
    const { min: minY, max: maxY } = _minMax(fitY);
    const yScale = Math.max(1, Math.abs(minY), Math.abs(maxY));
    if (maxY - minY <= Number.EPSILON * 16 * yScale) {
      return "linear";
    }
  }

  const eligible = _CANDIDATE_MODELS.filter((m) => {
    if (!Object.hasOwn(fits, m)) return false;
    const fit = fits[m];
    return (
      fit.fitSucceeded &&
      Number.isFinite(fit.metrics.rmse) &&
      fit.uniqueXCount >= fit.k &&
      fit.actualX.length >= fit.k
    );
  });

  if (eligible.length === 0) {
    const anySucceeded = _CANDIDATE_MODELS.find(
      (m) =>
        Object.hasOwn(fits, m) &&
        fits[m].fitSucceeded &&
        Number.isFinite(fits[m].metrics.rmse)
    );
    return anySucceeded ?? "linear";
  }

  const bestAiccMethod = _pickLowestCriterionModel(eligible, fits, "aicc");
  if (bestAiccMethod !== null) {
    const bestAiccFit = fits[bestAiccMethod];
    // At very small n (e.g. n = 5..6), linear may be the only model with finite AICc while fitting
    // a sigmoidal curve poorly (R² < 0.85). Allow BIC comparison across identifiable models with
    // positive residual df (n > k) if another eligible model achieves R² > 0.95.
    if (Number.isFinite(bestAiccFit.metrics.r2) && bestAiccFit.metrics.r2 < 0.85) {
      const strongNonlinear = eligible.filter(
        (m) =>
          fits[m].actualX.length > fits[m].k &&
          Number.isFinite(fits[m].metrics.r2) &&
          fits[m].metrics.r2 > 0.95
      );
      if (strongNonlinear.length > 0) {
        const bicCandidates = eligible.filter(
          (m) => fits[m].actualX.length > fits[m].k
        );
        const bestBic = _pickLowestCriterionModel(bicCandidates, fits, "bic");
        if (bestBic !== null) {
          return bestBic;
        }
      }
    }
    return bestAiccMethod;
  }

  const bicPool = eligible.filter((m) => fits[m].actualX.length > fits[m].k);
  const bestBicMethod = _pickLowestCriterionModel(
    bicPool.length > 0 ? bicPool : eligible,
    fits,
    "bic"
  );
  if (bestBicMethod !== null) {
    return bestBicMethod;
  }

  let bestMethod = eligible[0];
  let bestR2 = -Infinity;
  let bestK = fits[bestMethod].k;
  for (let i = 0; i < eligible.length; i++) {
    const m = eligible[i];
    const r2 = fits[m].metrics.r2;
    if (
      Number.isFinite(r2) &&
      (r2 > bestR2 + 1e-9 || (Math.abs(r2 - bestR2) <= 1e-9 && fits[m].k < bestK))
    ) {
      bestR2 = r2;
      bestMethod = m;
      bestK = fits[m].k;
    }
  }
  return bestMethod;
}

/**
 * Resolves the pooled standard deviation, effective degrees of freedom, and variance source for `L_D`.
 * Supports Holstein et al. (2015) global pooling (`"all"`) and CLSI EP17-A2 low-concentration pooling
 * (`"low-conc"`), falling back to unbiased regression RSE (`Math.sqrt(fit.mse)`) or `sdBlank` with
 * proper degrees of freedom when no positive concentration has replicates.
 */
function _resolvePooledNoise(
  groups: readonly _ConcentrationGroup[],
  fit: FitResult,
  validBlanks: readonly number[],
  sdBlank: number,
  sdPooling: "all" | "low-conc",
  weighting: "none" | "1/y2",
  meanLogW: number,
  yFloor: number,
  meanBlank: number,
  lc: number
): { sdPooled: number; dfPooled: number; source: _PooledNoiseSource } {
  const repGroups = groups.filter((g) => g.n >= 2);
  const targetGroups =
    sdPooling === "low-conc"
      ? repGroups.slice(0, _LOW_CONC_POOL_GROUP_LIMIT)
      : repGroups;

  // Under heteroscedastic 1/y² weighting + low-conc pooling, signal variance scales with y²,
  // so pooling raw signal variance across low standards whose mean spans 3×–10× overestimates
  // local noise at L_C. Pool the within-group relative variance (CV²) over the lowest groups
  // and evaluate local SD at the detection boundary yRef = max(|L_C|, |meanBlank|, yFloor).
  if (weighting === "1/y2" && sdPooling === "low-conc" && targetGroups.length > 0) {
    let weightedRelVarSum = 0;
    let relDf = 0;
    for (let i = 0; i < targetGroups.length; i++) {
      const g = targetGroups[i];
      if (g.df > 0 && Number.isFinite(g.mean) && Math.abs(g.mean) > yFloor) {
        const relSd = g.sd / Math.abs(g.mean);
        weightedRelVarSum += g.df * relSd * relSd;
        relDf += g.df;
      }
    }
    const yRef = Math.max(
      Number.isFinite(lc) ? Math.abs(lc) : 0,
      Number.isFinite(meanBlank) ? Math.abs(meanBlank) : 0,
      yFloor
    );
    if (relDf > 0 && Number.isFinite(yRef) && yRef > 0) {
      return {
        sdPooled: Math.sqrt(weightedRelVarSum / relDf) * yRef,
        dfPooled: relDf,
        source: "replicates",
      };
    }
  }

  const { sd: sdPooledRaw, df: dfPooledRaw } =
    _poolGroupStandardDeviation(targetGroups);

  if (dfPooledRaw > 0) {
    return {
      sdPooled: sdPooledRaw,
      dfPooled: dfPooledRaw,
      source: "replicates",
    };
  }

  if (
    fit.fitSucceeded &&
    Number.isFinite(fit.metrics.rse) &&
    fit.actualX.length > fit.k
  ) {
    let resolvedRse = fit.metrics.rse;
    if (weighting === "1/y2") {
      const yLow = Math.max(
        Number.isFinite(meanBlank) ? Math.abs(meanBlank) : 0,
        yFloor
      );
      const shiftedLogWLow = Math.max(
        -_MAX_ABS_LOG_WEIGHT,
        Math.min(_MAX_ABS_LOG_WEIGHT, -2 * Math.log(yLow) - meanLogW)
      );
      const wLow = Math.exp(shiftedLogWLow);
      if (Number.isFinite(wLow) && wLow > 0) {
        resolvedRse = fit.metrics.rse / Math.sqrt(wLow);
      }
    }
    return {
      sdPooled: resolvedRse,
      dfPooled: Math.max(1, fit.actualX.length - fit.k),
      source: "fit-rse",
    };
  }

  return {
    sdPooled: sdBlank,
    dfPooled: Math.max(1, validBlanks.length - 1),
    source: "blank-sd",
  };
}

/**
 * Determines whether the calibration curve decreases with increasing concentration (competitive assay)
 * directly from observed grouped data, comparing the blank/low-concentration baseline against the
 * peak-magnitude deviation across higher concentrations so high-dose Hook Effects do not flip polarity.
 */
function _isDecreasingResponseCurve(
  groups: readonly _ConcentrationGroup[],
  validBlanks: readonly number[],
  meanBlank: number
): boolean {
  if (groups.length === 0) {
    return false;
  }
  const hasBlanks = validBlanks.length > 0 && Number.isFinite(meanBlank);
  const lowSignal = hasBlanks ? meanBlank : groups[0].mean;
  const upperGroups = hasBlanks ? groups : groups.slice(1);
  if (upperGroups.length === 0) {
    return false;
  }

  let peakDeviation = 0;
  for (let i = 0; i < upperGroups.length; i++) {
    const deviation = upperGroups[i].mean - lowSignal;
    if (Math.abs(deviation) > Math.abs(peakDeviation)) {
      peakDeviation = deviation;
    }
  }
  return peakDeviation < 0;
}

/**
 * Computes the 95% confidence interval for the Limit of Detection (`lodConc`) in log-concentration space
 * via the full first-order Delta Method, propagating both curve regression variance `SE_fit²` and
 * detection-threshold variance `Var(L_D)` with Welch-Satterthwaite effective degrees of freedom.
 */
function _calculateDeltaMethodConfidenceInterval(
  fit: FitResult,
  lodConc: number,
  ld: number,
  ySpan: number,
  nBlank: number,
  sdBlank: number,
  tAlpha: number,
  sdPooled: number,
  dfPooled: number,
  tBeta: number,
  pooledSource: _PooledNoiseSource
): { low: number; high: number } {
  if (!Number.isFinite(lodConc) || lodConc <= 0 || !Number.isFinite(ld)) {
    return { low: NaN, high: NaN };
  }

  const seFit = fit.getSE(lodConc);
  const varFit = Number.isFinite(seFit) && seFit >= 0 ? seFit * seFit : 0;

  const dfBlank = nBlank > 1 ? nBlank - 1 : 0;
  let varBlank = 0;
  if (
    dfBlank > 0 &&
    Number.isFinite(sdBlank) &&
    sdBlank > 0 &&
    Number.isFinite(tAlpha)
  ) {
    const vfBlank = sampleStdDevVarianceFactor(dfBlank);
    const sB2 = sdBlank * sdBlank;
    varBlank = sB2 / nBlank + tAlpha * tAlpha * sB2 * vfBlank;
  }

  let varPooled = 0;
  if (
    dfPooled > 0 &&
    Number.isFinite(sdPooled) &&
    sdPooled > 0 &&
    Number.isFinite(tBeta)
  ) {
    const vfPooled = sampleStdDevVarianceFactor(dfPooled);
    const sP2 = sdPooled * sdPooled;
    varPooled = tBeta * tBeta * sP2 * vfPooled;
  }

  const varSignal = varFit + varBlank + varPooled;
  const deriv = fit.predictDeriv(lodConc);
  const logSlope = Math.abs(lodConc * deriv);
  const minLogSlope = 1e-12 * Math.max(ySpan, Math.abs(ld), 1e-300);

  if (
    !Number.isFinite(varSignal) ||
    varSignal < 0 ||
    !Number.isFinite(logSlope) ||
    logSlope <= minLogSlope
  ) {
    return { low: NaN, high: NaN };
  }

  const dfFit = Math.max(1, fit.actualX.length - fit.k);
  const safeDfBlank = Math.max(1, dfBlank);
  const safeDfPooled = Math.max(1, dfPooled);

  let wsDenom = 0;
  if (pooledSource === "fit-rse") {
    const combinedFitVar = varFit + varPooled;
    wsDenom =
      (combinedFitVar * combinedFitVar) / dfFit +
      (varBlank * varBlank) / safeDfBlank;
  } else if (pooledSource === "blank-sd") {
    const combinedBlankVar = varBlank + varPooled;
    wsDenom =
      (varFit * varFit) / dfFit +
      (combinedBlankVar * combinedBlankVar) / safeDfBlank;
  } else {
    wsDenom =
      (varFit * varFit) / dfFit +
      (varBlank * varBlank) / safeDfBlank +
      (varPooled * varPooled) / safeDfPooled;
  }

  const dfEff =
    varSignal > 0 && wsDenom > 0
      ? Math.max(1, (varSignal * varSignal) / wsDenom)
      : Math.max(1, safeDfPooled);

  const seLog = Math.sqrt(varSignal) / logSlope;
  const tCrit = tinv(0.975, dfEff);
  const halfLog = tCrit * seLog;

  if (!Number.isFinite(halfLog) || halfLog < 0) {
    return { low: NaN, high: NaN };
  }

  const logLod = Math.log(lodConc);
  const logLow = logLod - halfLog;
  const logHigh = logLod + halfLog;
  const maxLogDouble = Math.log(Number.MAX_VALUE);

  const rawLow = logLow < -744 ? Number.MIN_VALUE : Math.exp(logLow);
  const rawHigh =
    logHigh >= maxLogDouble ? Number.MAX_VALUE : Math.exp(logHigh);

  const low = Math.min(lodConc, Math.max(Number.MIN_VALUE, rawLow));
  const high = Math.max(
    lodConc,
    Number.isFinite(rawHigh) ? rawHigh : Number.MAX_VALUE
  );

  return { low, high };
}

/**
 * Performs comprehensive Limit of Detection (LOD) and Decision Limit (LC) estimation
 * following Currie (1968) and Holstein et al. (2015), including zero-blank anchored regression,
 * optional heteroscedastic `1/y²` IRLS weighting and low-concentration SD pooling,
 * multi-model AICc/BIC comparison, and full log-scale Delta Method 95% CI propagation.
 *
 * @param blanks - Array of zero-concentration blank signal readouts.
 * @param standards - Array of standard calibrator concentration-readout pairs.
 * @param method - Explicit regression model name or `'auto'` for AICc-based selection.
 * @param alpha - False-positive error rate `alpha` in `(0, 1)` (default `0.05`).
 * @param beta - False-negative error rate `beta` in `(0, 1)` (default `0.05`).
 * @param options - Optional weighting (`"none" | "1/y2"`) and SD pooling (`"all" | "low-conc"`) settings.
 * @returns Complete `AdvancedLoDResult` containing `lc`, `ld`, `lodConc`, `lodCI`, noise metrics, and fitted models.
 */
export const calculateAdvancedLoD = (
  blanks: number[],
  standards: StandardData[],
  method: FitMethod = "auto",
  alpha: number = _DEFAULT_ALPHA,
  beta: number = _DEFAULT_BETA,
  options?: LoDCalculationOptions
): AdvancedLoDResult => {
  const weighting: "none" | "1/y2" = options?.weighting ?? "none";
  const sdPooling: "all" | "low-conc" = options?.sdPooling ?? "all";

  const validBlanks = blanks.filter((v) => Number.isFinite(v));
  const validStandards = standards.filter(
    (s) =>
      Number.isFinite(s.concentration) &&
      s.concentration > 0 &&
      Number.isFinite(s.readout)
  );

  const groups = _groupStandardsByConcentration(validStandards);
  const { mean: meanBlank, sd: sdBlank } = _calculateSampleStats(validBlanks);
  const heteroscedasticityRatio = _computeHeteroscedasticityRatio(
    groups,
    validBlanks,
    sdBlank
  );

  // Include blank observations at x = 0 alongside positive standards (Holstein et al. 2015)
  const fitX: number[] = new Array<number>(
    validBlanks.length + validStandards.length
  );
  const fitY: number[] = new Array<number>(
    validBlanks.length + validStandards.length
  );
  for (let i = 0; i < validBlanks.length; i++) {
    fitX[i] = 0;
    fitY[i] = validBlanks[i];
  }
  for (let i = 0; i < validStandards.length; i++) {
    fitX[validBlanks.length + i] = validStandards[i].concentration;
    fitY[validBlanks.length + i] = validStandards[i].readout;
  }

  const { min: minFitY, max: maxFitY } =
    fitY.length > 0 ? _minMax(fitY) : { min: 0, max: 0 };
  const ySpan = Number.isFinite(maxFitY - minFitY) ? maxFitY - minFitY : 0;
  const meanBlankAbs = Number.isFinite(meanBlank) ? Math.abs(meanBlank) : 0;
  const yFloor =
    meanBlankAbs > _MIN_WEIGHT_FLOOR
      ? Math.max(0.5 * meanBlankAbs, 1e-6 * ySpan, _MIN_WEIGHT_FLOOR)
      : Math.max(_WEIGHT_FLOOR_SPAN_FRACTION * ySpan, _MIN_WEIGHT_FLOOR);

  const linearOutcome = _fitModelWithWeighting(
    fitX,
    fitY,
    "linear",
    weighting,
    yFloor
  );
  const langmuirOutcome = _fitModelWithWeighting(
    fitX,
    fitY,
    "langmuir",
    weighting,
    yFloor
  );
  const fourPlOutcome = _fitModelWithWeighting(
    fitX,
    fitY,
    "4pl",
    weighting,
    yFloor
  );
  const fivePlOutcome = _fitModelWithWeighting(
    fitX,
    fitY,
    "5pl",
    weighting,
    yFloor
  );

  const fits: Record<FitModelName, FitResult> = {
    linear: linearOutcome.fit,
    langmuir: langmuirOutcome.fit,
    "4pl": fourPlOutcome.fit,
    "5pl": fivePlOutcome.fit,
  };
  const meanLogWMap: Record<FitModelName, number> = {
    linear: linearOutcome.meanLogW,
    langmuir: langmuirOutcome.meanLogW,
    "4pl": fourPlOutcome.meanLogW,
    "5pl": fivePlOutcome.meanLogW,
  };

  const betterMethod = _selectBestFitModel(fits, fitY);
  const resolvedMethod: FitModelName =
    method === "auto"
      ? betterMethod
      : Object.hasOwn(fits, method)
        ? method
        : betterMethod;
  const fit = fits[resolvedMethod];
  const selectedMeanLogW = meanLogWMap[resolvedMethod];

  const isDecreasing = _isDecreasingResponseCurve(
    groups,
    validBlanks,
    meanBlank
  );

  const validAlpha = Number.isFinite(alpha) && alpha > 0 && alpha < 1;
  const validBeta = Number.isFinite(beta) && beta > 0 && beta < 1;

  const tAlpha =
    validBlanks.length > 0 && validAlpha
      ? tinv(1 - alpha, Math.max(1, validBlanks.length - 1))
      : NaN;
  const lc =
    validBlanks.length > 0 && validAlpha
      ? isDecreasing
        ? meanBlank - tAlpha * sdBlank
        : meanBlank + tAlpha * sdBlank
      : NaN;

  const { sdPooled, dfPooled, source: pooledSource } = _resolvePooledNoise(
    groups,
    fit,
    validBlanks,
    sdBlank,
    sdPooling,
    weighting,
    selectedMeanLogW,
    yFloor,
    meanBlank,
    lc
  );

  if (validBlanks.length === 0 || !validAlpha || !validBeta) {
    return {
      lc: NaN,
      ld: NaN,
      lodConc: NaN,
      lodCI: { low: NaN, high: NaN },
      meanBlank,
      sdBlank,
      sdPooled,
      isDecreasing,
      weighting,
      sdPooling,
      heteroscedasticityRatio,
      fit,
      comparison: { fits, betterMethod },
    };
  }

  const tBeta = tinv(1 - beta, Math.max(1, dfPooled));
  const ld = isDecreasing ? lc - tBeta * sdPooled : lc + tBeta * sdPooled;

  const isFlatData =
    fitY.length > 0 &&
    ySpan <= Number.EPSILON * 16 * Math.max(1, Math.abs(minFitY), Math.abs(maxFitY));

  const lodConc =
    isFlatData || !fit.fitSucceeded ? NaN : invertFittedSignal(fit, ld);
  const lodCI = _calculateDeltaMethodConfidenceInterval(
    fit,
    lodConc,
    ld,
    ySpan,
    validBlanks.length,
    sdBlank,
    tAlpha,
    sdPooled,
    dfPooled,
    tBeta,
    pooledSource
  );

  return {
    lc,
    ld,
    lodConc,
    lodCI,
    meanBlank,
    sdBlank,
    sdPooled,
    isDecreasing,
    weighting,
    sdPooling,
    heteroscedasticityRatio,
    fit,
    comparison: { fits, betterMethod },
  };
};

/**
 * Formats a human-readable relative sensitivity fold-change string comparing `currentLod` against `refLod`.
 * Note that a lower LOD concentration indicates higher analytical sensitivity.
 * Uses a symmetric log-ratio tolerance (`|ln(refLod / currentLod)| < 0.01`) for `"1.0× (Equal)"` and guards
 * extreme ratios against IEEE-754 overflow.
 *
 * @param currentLod - Estimated LOD concentration of the evaluated curve.
 * @param refLod - Estimated LOD concentration of the reference curve.
 * @param isReference - Whether the evaluated curve is the designated reference series itself.
 * @returns Formatted comparison string (e.g. `"1.0× (Ref)"`, `"1.0× (Equal)"`, `"2.50× higher"`, `">10⁶× higher"`, or `"—"`).
 */
export const computeSensitivityFoldChange = (
  currentLod: number,
  refLod: number,
  isReference = false
): string => {
  if (
    !Number.isFinite(currentLod) ||
    !Number.isFinite(refLod) ||
    currentLod <= 0 ||
    refLod <= 0
  ) {
    return "—";
  }
  if (isReference) {
    return "1.0× (Ref)";
  }
  const logRatio = Math.log(currentLod) - Math.log(refLod);
  if (Math.abs(logRatio) < _EQUAL_RATIO_TOLERANCE) {
    return "1.0× (Equal)";
  }
  const direction = logRatio > 0 ? "lower" : "higher";
  const absLogRatio = Math.abs(logRatio);
  if (absLogRatio > Math.log(_MAX_PLAIN_FOLD_CHANGE)) {
    return `>10⁶× ${direction}`;
  }
  const fold = Math.exp(absLogRatio);
  if (!Number.isFinite(fold) || fold > _MAX_PLAIN_FOLD_CHANGE) {
    return `>10⁶× ${direction}`;
  }
  const formatted =
    fold >= _SINGLE_DECIMAL_RATIO_THRESHOLD
      ? fold.toFixed(1)
      : fold.toFixed(2);
  return `${formatted}× ${direction}`;
};

/**
 * Parses a comma-, semicolon-, or tab-separated string of replicate signal readouts
 * into an array of strictly valid finite numbers (matching `parseReplicateTokens`).
 *
 * @param rawSignals - Delimited signal string (e.g. `"0.12, 0.15, 0.14"` or `"0.12; 0.15\t0.14"`).
 * @returns Array of valid finite numeric signal values.
 */
export function parseSignalNumbers(rawSignals: string): number[] {
  if (!rawSignals || !rawSignals.trim()) {
    return [];
  }
  const tokens = rawSignals.split(_SIGNAL_DELIMITER_REGEX);
  const values: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const val = _parseStrictFiniteNumber(tokens[i]);
    if (Number.isFinite(val)) {
      values.push(val);
    }
  }
  return values;
}

/**
 * Computes replicate summary statistics (`n`, `mean`, `sd`, and percentage coefficient of variation `cv`)
 * from a delimited signal string.
 *
 * @param rawSignals - Comma-, semicolon-, or tab-separated replicate signals string.
 * @returns `ReplicateStats` object, or `null` if no valid numeric replicates are present.
 */
export function computeReplicateStats(rawSignals: string): ReplicateStats | null {
  const values = parseSignalNumbers(rawSignals);
  if (values.length === 0) {
    return null;
  }
  const { mean, sd } = _calculateSampleStats(values);
  const cv =
    Math.abs(mean) > _NUMERIC_ZERO_TOLERANCE ? (sd / Math.abs(mean)) * 100 : 0;
  return { n: values.length, mean, sd, cv };
}

/**
 * Shared predicate determining whether a blank or standard row exceeds a replicate CV% warning threshold.
 * Guards against non-positive concentrations (when `conc` is provided) and near-zero/negative baseline-subtracted
 * means where relative CV% is undefined or explodes (`UI-09`, `STAT-11`).
 *
 * @param rawSignals - Delimited replicate signals string.
 * @param threshold - Warning threshold in percent (e.g. `20` for standards, `50` for blanks).
 * @param conc - Optional standard concentration; if provided, must be finite and strictly positive.
 * @returns `true` if replicate count `>= 2`, mean `> 1e-9`, and `cv > threshold`.
 */
export function hasHighReplicateCV(
  rawSignals: string,
  threshold: number,
  conc?: number
): boolean {
  if (conc !== undefined && (!Number.isFinite(conc) || conc <= 0)) {
    return false;
  }
  if (!Number.isFinite(threshold) || threshold < 0) {
    return false;
  }
  const stats = computeReplicateStats(rawSignals);
  return (
    stats !== null &&
    stats.n >= 2 &&
    stats.mean > _NON_ZERO_MEAN_EPSILON &&
    stats.cv > threshold
  );
}

/**
 * Detects a statistically significant high-concentration Hook Effect reversal after the curve peak.
 * Requires at least one step before the peak, a drop exceeding 10% of the dynamic signal span,
 * and `drop / SE_diff > 2.5` (stabilizing small-df variance estimates with tail-region pooled variance).
 */
function _hasSignificantHookEffect(
  groupedStandards: readonly _ConcentrationGroup[],
  results: AdvancedLoDResult,
  blankMean: number
): boolean {
  const m = groupedStandards.length;
  if (m < 3) {
    return false;
  }

  const isDecreasing = results.isDecreasing;
  let peakIdx = 0;
  for (let i = 1; i < m; i++) {
    if (
      isDecreasing
        ? groupedStandards[i].mean < groupedStandards[peakIdx].mean
        : groupedStandards[i].mean > groupedStandards[peakIdx].mean
    ) {
      peakIdx = i;
    }
  }

  // Must rise (or fall) before the peak AND have at least one point strictly after the peak
  if (peakIdx < 1 || peakIdx >= m - 1) {
    return false;
  }

  const peakGroup = groupedStandards[peakIdx];
  const baseline = Number.isFinite(blankMean)
    ? isDecreasing
      ? Math.max(blankMean, groupedStandards[0].mean)
      : Math.min(blankMean, groupedStandards[0].mean)
    : groupedStandards[0].mean;

  const dynamicSpan = isDecreasing
    ? baseline - peakGroup.mean
    : peakGroup.mean - baseline;
  if (!Number.isFinite(dynamicSpan) || dynamicSpan <= _NON_ZERO_MEAN_EPSILON) {
    return false;
  }

  let tailIdx = peakIdx + 1;
  for (let j = peakIdx + 2; j < m; j++) {
    if (
      isDecreasing
        ? groupedStandards[j].mean > groupedStandards[tailIdx].mean
        : groupedStandards[j].mean < groupedStandards[tailIdx].mean
    ) {
      tailIdx = j;
    }
  }

  const tailGroup = groupedStandards[tailIdx];
  const drop = isDecreasing
    ? tailGroup.mean - peakGroup.mean
    : peakGroup.mean - tailGroup.mean;

  if (drop <= _HOOK_EFFECT_MIN_SPAN_FRACTION * dynamicSpan) {
    return false;
  }

  // Within-group replicate SD across all groups (uncontaminated by curve lack-of-fit)
  const { sd: withinGroupSd, df: withinGroupDf } =
    _poolGroupStandardDeviation(groupedStandards);
  const fallbackSd =
    withinGroupDf > 0
      ? withinGroupSd
      : Number.isFinite(results.sdBlank) && results.sdBlank > 0
        ? results.sdBlank
        : 0;

  // Tail-region pooled variance stabilizes noisy small-df (n = 2..3) plateau SDs on monotonic curves
  const { sd: tailRegionSd, df: tailRegionDf } = _poolGroupStandardDeviation(
    groupedStandards.slice(peakIdx)
  );
  const tailRegionVar = tailRegionDf > 0 ? tailRegionSd * tailRegionSd : 0;

  const varPeak =
    peakGroup.n >= 2
      ? Math.max(peakGroup.sd * peakGroup.sd, tailRegionVar)
      : fallbackSd * fallbackSd;
  const varTail =
    tailGroup.n >= 2
      ? Math.max(tailGroup.sd * tailGroup.sd, tailRegionVar)
      : fallbackSd * fallbackSd;

  const seDiff = Math.sqrt(varPeak / peakGroup.n + varTail / tailGroup.n);
  if (seDiff <= 1e-15) {
    return drop > _HOOK_EFFECT_MIN_SPAN_FRACTION * dynamicSpan;
  }

  return drop / seDiff > _HOOK_EFFECT_MIN_Z;
}

/**
 * Evaluates automated bioanalytical quality checks on fitted curve results and replicate variance,
 * checking convergence/R² goodness-of-fit, unresolved LOD, heteroscedasticity, blank and grouped
 * standard replicate CV%, and statistically significant high-concentration Hook Effect reversals.
 *
 * @param results - Computed `AdvancedLoDResult` for the series, or `null` if not yet fitted.
 * @param standardRows - Standard calibrator rows for the series.
 * @param blankSignals - Optional delimited blank signal replicates string.
 * @returns Array of human-readable diagnostic warning messages (empty if all checks pass).
 */
export function computeAssayQualityChecks(
  results: AdvancedLoDResult | null,
  standardRows: readonly StandardRow[],
  blankSignals?: string
): string[] {
  if (!results) {
    return [];
  }
  const warnings: string[] = [];

  if (!results.fit.fitSucceeded || !Number.isFinite(results.fit.metrics.r2)) {
    warnings.push(
      "Curve fit failed to converge cleanly. Inspect data or try a different regression model."
    );
  } else if (results.fit.metrics.r2 < _MIN_ACCEPTABLE_R2) {
    warnings.push(
      `Poor fit quality (R² = ${results.fit.metrics.r2.toFixed(4)}). Consider manual model selection.`
    );
  }

  if (!Number.isFinite(results.lodConc)) {
    warnings.push(
      "LOD could not be determined: detection threshold L_D lies outside the fitted curve's dynamic range."
    );
  }

  if (
    results.weighting === "none" &&
    results.heteroscedasticityRatio >= _HETEROSCEDASTICITY_WARNING_RATIO
  ) {
    const ratioLabel = Number.isFinite(results.heteroscedasticityRatio)
      ? `${results.heteroscedasticityRatio.toFixed(1)}×`
      : ">10×";
    warnings.push(
      `Strong heteroscedasticity detected (high-to-low SD ratio ${ratioLabel}): consider enabling Heteroscedastic (1/y²) mode for tighter low-concentration LOD.`
    );
  }

  let blankMean = results.meanBlank;
  if (blankSignals) {
    const blankStats = computeReplicateStats(blankSignals);
    if (blankStats) {
      blankMean = blankStats.mean;
      if (hasHighReplicateCV(blankSignals, BLANK_CV_WARNING_THRESHOLD)) {
        warnings.push(
          `High blank replicate variance (CV = ${blankStats.cv.toFixed(1)}%). Check blank baseline purity.`
        );
      }
    }
  }

  // Group standard rows by normalized positive concentration so duplicate rows are merged
  const combinedStandards: StandardData[] = [];
  for (let i = 0; i < standardRows.length; i++) {
    const conc = _parseStrictFiniteNumber(standardRows[i].conc);
    if (!Number.isFinite(conc) || conc <= 0) continue;
    const signals = parseSignalNumbers(standardRows[i].signals);
    for (let j = 0; j < signals.length; j++) {
      combinedStandards.push({ concentration: conc, readout: signals[j] });
    }
  }
  const groupedStandards = _groupStandardsByConcentration(combinedStandards);

  for (let i = 0; i < groupedStandards.length; i++) {
    const group = groupedStandards[i];
    if (
      group.n >= 2 &&
      group.mean > _NON_ZERO_MEAN_EPSILON &&
      group.cv > STANDARD_CV_WARNING_THRESHOLD
    ) {
      warnings.push(
        `High replicate variance at concentration ${group.conc} (CV = ${group.cv.toFixed(1)}%). Check for pipetting errors.`
      );
    }
  }

  if (_hasSignificantHookEffect(groupedStandards, results, blankMean)) {
    warnings.push(
      "Non-monotonic response detected (Hook Effect / signal drop at high concentration)."
    );
  }

  return warnings;
}

/**
 * Generates an ascending-sorted array of `StandardRow` entries following a geometric dilution or multiplication series.
 * Validates finite positive inputs, integer step counts in `[1, 50]`, finite positive generated values,
 * adaptive significant-digit precision to prevent duplicate concentrations, and collision-free row IDs.
 *
 * @param options - Serial dilution parameters (`startConcentration`, `dilutionFactor`, `steps`, `direction`).
 * @returns Ascending-sorted `StandardRow[]` with empty signal strings ready for data entry.
 * @throws {Error} If inputs are invalid, steps are outside `[1, 50]`, or concentrations overflow/underflow.
 */
export function generateSerialDilutionRows(
  options: SerialDilutionOptions
): StandardRow[] {
  const { startConcentration, dilutionFactor, steps, direction } = options;
  if (!Number.isFinite(startConcentration) || startConcentration <= 0) {
    throw new Error(
      `Invalid starting concentration (${startConcentration}): must be a finite number greater than 0.`
    );
  }
  if (!Number.isFinite(dilutionFactor) || dilutionFactor <= 1) {
    throw new Error(
      `Invalid dilution factor (${dilutionFactor}): must be a finite number strictly greater than 1.`
    );
  }
  if (
    !Number.isInteger(steps) ||
    steps < 1 ||
    steps > _MAX_SERIAL_DILUTION_STEPS
  ) {
    throw new Error(
      `Invalid step count (${steps}): must be an integer between 1 and ${_MAX_SERIAL_DILUTION_STEPS}.`
    );
  }

  const rawValues = new Array<number>(steps);
  const logStart = Math.log(startConcentration);
  const logFactor = Math.log(dilutionFactor);

  for (let i = 0; i < steps; i++) {
    const factorPow = Math.pow(dilutionFactor, i);
    let val: number;
    if (Number.isFinite(factorPow) && factorPow > 0) {
      val =
        direction === "dilution"
          ? startConcentration / factorPow
          : startConcentration * factorPow;
    } else {
      const logVal =
        direction === "dilution"
          ? logStart - i * logFactor
          : logStart + i * logFactor;
      val = Math.exp(logVal);
    }

    if (!Number.isFinite(val) || val <= 0) {
      throw new Error(
        `Serial dilution step ${i + 1} produced an out-of-range concentration (${val}): adjust starting concentration, dilution factor, or step count.`
      );
    }
    rawValues[i] = val;
  }

  // Adaptive precision so closely spaced dilution factors (e.g. 1.0005) never collapse to duplicates
  const relGap = (dilutionFactor - 1) / dilutionFactor;
  let sigFigs = Math.min(
    15,
    Math.max(4, Math.ceil(-Math.log10(Math.max(relGap, Number.EPSILON))) + 2)
  );

  let formattedValues: string[] = [];
  while (sigFigs <= 15) {
    formattedValues = rawValues.map((val) =>
      Number(val.toPrecision(sigFigs)).toString()
    );
    const uniqueCount = new Set(formattedValues).size;
    if (uniqueCount === steps) {
      break;
    }
    if (sigFigs >= 15) {
      throw new Error(
        `Dilution factor (${dilutionFactor}) is too close to 1 to produce ${steps} distinct numeric concentrations.`
      );
    }
    sigFigs++;
  }

  const batchStamp = Date.now().toString(36);
  const batchSeq = ++_dilutionRowIdCounter;
  const newRows: StandardRow[] = formattedValues.map((formatted, idx) => ({
    id: `dil-${batchStamp}-${batchSeq}-${idx}`,
    conc: formatted,
    signals: "",
  }));

  newRows.sort((a, b) => Number(a.conc) - Number(b.conc));
  return newRows;
}
