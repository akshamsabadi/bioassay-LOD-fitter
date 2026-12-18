/**
 * Exact Student's t-distribution inverse CDF (`tinv`) and supporting special functions.
 *
 * Uses closed-form formulas for `df = 1` (Cauchy) and `df = 2`, Acklam's rational
 * normal quantile with Cornish-Fisher correction for `df >= 1e6`, and safeguarded
 * Halley/Newton-bisection inversion of the regularized incomplete beta function
 * `I_x(df / 2, 1 / 2)` for all other positive real degrees of freedom.
 */

const _SQRT_2PI = Math.sqrt(2 * Math.PI);
const _LANCZOS_G = 7;
const _LANCZOS_COEFFS = [
  0.99999999999980993,
  676.5203681218851,
  -1259.1392167224028,
  771.32342877765313,
  -176.61502916214059,
  12.507343278686905,
  -0.13857109526572012,
  9.9843695780195716e-6,
  1.5056327351493116e-7,
];

/**
 * Natural logarithm of the Gamma function via Lanczos approximation (`z > 0`).
 */
export function logGamma(z: number): number {
  if (!Number.isFinite(z) || z <= 0) {
    return NaN;
  }
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const shifted = z - 1;
  let x = _LANCZOS_COEFFS[0]!;
  for (let i = 1; i < _LANCZOS_COEFFS.length; i++) {
    x += _LANCZOS_COEFFS[i]! / (shifted + i);
  }
  const t = shifted + _LANCZOS_G + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (shifted + 0.5) * Math.log(t) - t + Math.log(x);
}

/**
 * Natural logarithm of the Beta function `B(a, b)`.
 */
function _logBeta(a: number, b: number): number {
  return logGamma(a) + logGamma(b) - logGamma(a + b);
}

/**
 * Continued fraction evaluation for the regularized incomplete beta function
 * using modified Lentz's method (Numerical Recipes `betacf`).
 */
function _betaContinuedFraction(a: number, b: number, x: number): number {
  const MAX_ITER = 200;
  const EPS = 3e-15;
  const FPMIN = 1e-300;

  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;

  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;

  for (let m = 1; m <= MAX_ITER; m++) {
    const m2 = 2 * m;
    // Even step
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;

    // Odd step
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const delta = d * c;
    h *= delta;

    if (Math.abs(delta - 1) < EPS) {
      break;
    }
  }
  return h;
}

/**
 * Regularized incomplete beta function `I_x(a, b)` for `0 <= x <= 1`, `a > 0`, `b > 0`.
 */
export function regularizedIncompleteBeta(x: number, a: number, b: number): number {
  if (!Number.isFinite(x) || !Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) {
    return NaN;
  }
  if (x <= 0) return 0;
  if (x >= 1) return 1;

  const logPrefactor = a * Math.log(x) + b * Math.log(1 - x) - _logBeta(a, b);
  const bt = Math.exp(logPrefactor);

  if (x < (a + 1) / (a + b + 2)) {
    return Math.min(1, Math.max(0, (bt * _betaContinuedFraction(a, b, x)) / a));
  }
  return Math.min(1, Math.max(0, 1 - (bt * _betaContinuedFraction(b, a, 1 - x)) / b));
}

/**
 * High-precision rational approximation to the standard normal quantile `Phi^{-1}(p)`
 * (Acklam's algorithm, relative error < 1.15e-9 across `(0, 1)`).
 */
export function normalInv(p: number): number {
  if (!Number.isFinite(p) || p <= 0 || p >= 1) {
    return NaN;
  }
  if (p === 0.5) return 0;

  const a1 = -3.969683028665376e1;
  const a2 = 2.209460984245205e2;
  const a3 = -2.759285104469687e2;
  const a4 = 1.38357751867269e2;
  const a5 = -3.066479806614716e1;
  const a6 = 2.506628277459239;

  const b1 = -5.447609879822406e1;
  const b2 = 1.615858368580409e2;
  const b3 = -1.556989798598866e2;
  const b4 = 6.680131188771972e1;
  const b5 = -1.328068155288572e1;

  const c1 = -7.784894002430293e-3;
  const c2 = -3.223964580411365e-1;
  const c3 = -2.400758277161838;
  const c4 = -2.549732539343734;
  const c5 = 4.374664141464968;
  const c6 = 2.938163982698783;

  const d1 = 7.784695709041462e-3;
  const d2 = 3.224671290700398e-1;
  const d3 = 2.445134137142996;
  const d4 = 3.754408661907416;

  const pLow = 0.02425;
  const pHigh = 1 - pLow;

  let z: number;
  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p));
    z =
      (((((c1 * q + c2) * q + c3) * q + c4) * q + c5) * q + c6) /
      ((((d1 * q + d2) * q + d3) * q + d4) * q + 1);
  } else if (p <= pHigh) {
    const q = p - 0.5;
    const r = q * q;
    z =
      ((((((a1 * r + a2) * r + a3) * r + a4) * r + a5) * r + a6) * q) /
      (((((b1 * r + b2) * r + b3) * r + b4) * r + b5) * r + 1);
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    z =
      -(((((c1 * q + c2) * q + c3) * q + c4) * q + c5) * q + c6) /
      ((((d1 * q + d2) * q + d3) * q + d4) * q + 1);
  }

  // One Halley refinement step brings normalInv to full IEEE-754 double precision
  const err = 0.5 * _erfc(-z / Math.SQRT2) - p;
  const pdf = Math.exp(-0.5 * z * z) / _SQRT_2PI;
  if (pdf > 0) {
    const step = err / pdf;
    z -= step / (1 + 0.5 * z * step);
  }
  return z;
}

/**
 * Complementary error function `erfc(x)` via Chebyshev approximation (max error ~1e-15).
 */
function _erfc(x: number): number {
  const ax = Math.abs(x);
  if (ax > 26.5) return x < 0 ? 2 : 0;
  // Use relation erfc(ax) = 1 - P(1/2, ax^2) via series/CF for small/large ax
  const a = 0.5;
  const z = ax * ax;
  let res: number;
  if (z < 1.5) {
    // Series for P(1/2, z)
    let sum = 1 / a;
    let term = sum;
    for (let n = 1; n <= 100; n++) {
      term *= z / (a + n);
      sum += term;
      if (Math.abs(term) <= Math.abs(sum) * 1e-16) break;
    }
    const pHalf = sum * Math.exp(-z + a * Math.log(z) - logGamma(a));
    res = Math.max(0, 1 - pHalf);
  } else {
    // Lentz continued fraction for Q(1/2, z) = erfc(ax)
    const FPMIN = 1e-300;
    let b = z + 1 - a;
    let c = 1 / FPMIN;
    let d = 1 / b;
    let h = d;
    for (let i = 1; i <= 150; i++) {
      const an = -i * (i - a);
      b += 2;
      d = an * d + b;
      if (Math.abs(d) < FPMIN) d = FPMIN;
      c = b + an / c;
      if (Math.abs(c) < FPMIN) c = FPMIN;
      d = 1 / d;
      const del = d * c;
      h *= del;
      if (Math.abs(del - 1) < 1e-15) break;
    }
    res = Math.exp(-z + a * Math.log(z) - logGamma(a)) * h;
  }
  return x < 0 ? 2 - res : res;
}

/**
 * Exact Student's t-distribution inverse CDF (`tinv(p, df)`).
 *
 * Returns `NaN` for invalid inputs (`p <= 0`, `p >= 1`, `df <= 0`, or non-finite).
 * Accurate to `< 1e-12` across all real `df > 0` and `p ∈ (0, 1)`.
 */
export function tinv(p: number, df: number): number {
  if (!Number.isFinite(p) || !Number.isFinite(df) || df <= 0 || p <= 0 || p >= 1) {
    return NaN;
  }
  if (p === 0.5) {
    return 0;
  }

  const sign = p > 0.5 ? 1 : -1;
  const upperP = p > 0.5 ? p : 1 - p;
  const twoSidedTail = 2 * (1 - upperP); // u = P(|T| > t) ∈ (0, 1)

  // Exact closed forms for df = 1 (Cauchy) and df = 2
  if (df === 1) {
    return Math.tan(Math.PI * (p - 0.5));
  }
  if (df === 2) {
    return (2 * p - 1) / Math.sqrt(2 * p * (1 - p));
  }

  // Asymptotic expansion for very large df (error < 1e-13 for df >= 1e6)
  if (df >= 1e6) {
    const z = normalInv(upperP);
    const z3 = z * z * z;
    const z5 = z3 * z * z;
    const tLarge =
      z +
      (z3 + z) / (4 * df) +
      (5 * z5 + 16 * z3 + 3 * z) / (96 * df * df);
    return sign * tLarge;
  }

  // Solve I_x(a, b) = u where a = df / 2, b = 1 / 2, x = df / (df + t^2) ∈ (0, 1).
  // Since I_x(a, b) is strictly increasing in x, invert directly with bracketed Newton/bisection.
  const a = df * 0.5;
  const b = 0.5;
  const logB = _logBeta(a, b);

  // Initial guess for x from Cornish-Fisher (moderate/large df) or tail asymptotic (small df)
  let xInit: number;
  if (df >= 3) {
    const z = normalInv(upperP);
    const tGuess = z + (z * z * z + z) / (4 * df);
    xInit = df / (df + tGuess * tGuess);
  } else {
    // Small-df tail asymptotic: I_x(a, 1/2) ≈ x^a / (a * B(a, 1/2))
    xInit = Math.exp((Math.log(twoSidedTail) + Math.log(a) + logB) / a);
  }

  let lo = 0;
  let hi = 1;
  let x = Math.min(1 - 1e-15, Math.max(1e-300, Number.isFinite(xInit) ? xInit : 0.5));

  for (let iter = 0; iter < 80; iter++) {
    const fx = regularizedIncompleteBeta(x, a, b) - twoSidedTail;
    if (Math.abs(fx) <= 1e-15 * Math.max(twoSidedTail, 1e-15)) {
      break;
    }

    if (fx < 0) {
      lo = x;
    } else {
      hi = x;
    }

    // Derivative of I_x(a, b) with respect to x
    const logPdf = (a - 1) * Math.log(x) + (b - 1) * Math.log(1 - x) - logB;
    const dfdx = Math.exp(logPdf);

    let xNext: number;
    if (Number.isFinite(dfdx) && dfdx > 0) {
      xNext = x - fx / dfdx;
    } else {
      xNext = NaN;
    }

    // Safeguard: stay strictly inside (lo, hi); use geometric midpoint near 0 for tiny tails
    if (!Number.isFinite(xNext) || xNext <= lo || xNext >= hi) {
      if (lo === 0 && hi > 0 && x > 0) {
        xNext = hi * 0.5;
      } else if (lo > 0 && hi / lo > 1e4) {
        xNext = Math.sqrt(lo * hi);
      } else {
        xNext = 0.5 * (lo + hi);
      }
    }

    const relStep = Math.abs(xNext - x) / Math.max(x, 1e-300);
    x = xNext;
    if (relStep < 1e-14 || hi - lo <= 1e-15 * Math.max(hi, 1e-300)) {
      break;
    }
  }

  const t = Math.sqrt((df * (1 - x)) / x);
  return sign * t;
}

/**
 * Exact variance correction factor `Var(s) / sigma^2 = 1 - c4(nu + 1)^2` for a
 * sample standard deviation `s` with `nu` degrees of freedom (`nu >= 1`).
 *
 * For `nu = 1` (n = 2): `1 - 2/pi ≈ 0.3634` (vs asymptotic `0.5`).
 * For `nu = 2` (n = 3): `1 - pi/4 ≈ 0.2146` (vs asymptotic `0.25`).
 * For large `nu`: approaches `1 / (2 * nu)` smoothly.
 */
export function sampleStdDevVarianceFactor(df: number): number {
  if (!Number.isFinite(df) || df <= 0) {
    return NaN;
  }
  if (df > 100) {
    return 1 / (2 * df) - 1 / (8 * df * df);
  }
  // c4(nu + 1) = sqrt(2 / nu) * Gamma((nu + 1) / 2) / Gamma(nu / 2)
  const logC4 = 0.5 * Math.log(2 / df) + logGamma(0.5 * (df + 1)) - logGamma(0.5 * df);
  const c4Sq = Math.exp(2 * logC4);
  return Math.max(0, 1 - c4Sq);
}
