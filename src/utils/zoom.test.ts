import {
  areLogValuesClose,
  areLinearValuesClose,
  computeNiceTicks,
  pixelToDataX,
  pixelToDataY,
  easeOutCubic,
  interpolateDomain,
  computePannedDomain,
  resolveDragZoomDomain,
  computeZoomedXTicks,
  computeAxisBreakSegments,
  computeLodBadgeTiers,
  computeGlobalLogXAxisLayout,
  computeGlobalLinearYAxisLayout,
  type PlotArea,
} from "./zoom";

function assert(condition: boolean, msg: string): void {
  if (!condition) throw new Error(msg);
}

/** Deterministic PRNG (Mulberry32) for reproducible fuzz tests. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function assertStrictlyAscending(arr: number[], label: string): void {
  for (let i = 0; i < arr.length; i++) {
    assert(Number.isFinite(arr[i]), `${label}: non-finite value at index ${i}: ${arr[i]}`);
    assert(!Object.is(arr[i], -0), `${label}: negative zero at index ${i}`);
    if (i > 0) {
      assert(
        arr[i] > arr[i - 1],
        `${label}: not strictly ascending at index ${i} (${arr[i - 1]} >= ${arr[i]})`
      );
    }
  }
}

export function testRelativeComparisonHelpers(): void {
  const scales = [1e-18, 1e-15, 1e-12, 1e-9, 1e-3, 1, 1e6, 1e15];
  for (const s of scales) {
    assert(areLogValuesClose(s, s), `Expected exact equality at scale ${s}`);
    assert(areLogValuesClose(s, s * (1 + 1e-8)), `Expected close values at scale ${s}`);
    assert(!areLogValuesClose(s, s * 1.01), `Expected distinct values at scale ${s}`);
    assert(areLinearValuesClose(s, s * (1 + 1e-8), s), `Expected close linear values at scale ${s}`);
    assert(!areLinearValuesClose(s, s * 1.5, s), `Expected distinct linear values at scale ${s}`);
  }

  // High-offset small-span linear comparison
  assert(!areLinearValuesClose(10000, 10000.0005, 0.001), "High-offset 0.0005 diff must not be close for scale 0.001");
  assert(areLinearValuesClose(10000.0005, 10000.0005 + 1e-11, 0.001), "High-offset 1e-11 diff should be close for scale 0.001");

  // Non-positive and non-finite guards
  assert(!areLogValuesClose(0, 0), "Zero is not valid for log comparison");
  assert(!areLogValuesClose(-1, -1), "Negative values not valid for log comparison");
  assert(!areLogValuesClose(NaN, 1), "NaN rejected by areLogValuesClose");
  assert(!areLogValuesClose(1e-300, 1e300), "Extreme separation rejected by areLogValuesClose");
  assert(areLinearValuesClose(0, 0, 0), "Exact zero linear equality");
  assert(!areLinearValuesClose(0, 1e-10, 1e-9), "1e-10 is 10% of scale 1e-9, must not be close");
  assert(!areLinearValuesClose(NaN, 1, 1), "NaN rejected by areLinearValuesClose");
  assert(!areLinearValuesClose(1, 1, Infinity), "Infinite scale rejected by areLinearValuesClose");

  console.log("✓ testRelativeComparisonHelpers passed!");
}

export function testComputeNiceTicks(): void {
  // Normal case: [0, 1]
  const t1 = computeNiceTicks(0, 1, 5);
  assert(
    JSON.stringify(t1.majorTicks) === JSON.stringify([0, 0.2, 0.4, 0.6, 0.8, 1]),
    `Expected [0, 0.2, 0.4, 0.6, 0.8, 1], got ${JSON.stringify(t1.majorTicks)}`
  );
  assert(t1.allTicks.length >= 6, "Expected at least 6 ticks");
  assert(Math.abs(t1.step - 0.2) < 1e-12, `Expected step 0.2, got ${t1.step}`);

  // Normal case: [0.15, 0.65]
  const t2 = computeNiceTicks(0.15, 0.65, 5);
  assert(t2.majorTicks.length >= 3, "Expected at least 3 major ticks");
  assert(t2.majorTicks[0] >= 0.15, "Expected >= 0.15");
  assert(t2.majorTicks[t2.majorTicks.length - 1] <= 0.65, "Expected <= 0.65");

  // Edge case: [10, 100] with default maxTicks
  const t3 = computeNiceTicks(10, 100);
  assert(t3.majorTicks.length >= 4, "Expected at least 4 major ticks");

  // Degenerate zero span [5, 5] expands cleanly around 5
  const t4 = computeNiceTicks(5, 5, 5);
  assert(t4.majorTicks.length >= 2, "Expected normalized multi-tick range for zero span");
  assertStrictlyAscending(t4.majorTicks, "zero span [5,5]");
  assert(t4.majorTicks[0] <= 5 && t4.majorTicks[t4.majorTicks.length - 1] >= 5, "Expected range spanning 5");

  // Inverted bounds [10, 2] normalized to [2, 10]
  const t5 = computeNiceTicks(10, 2, 5);
  assertStrictlyAscending(t5.majorTicks, "inverted span [10,2]");
  assert(t5.majorTicks.length >= 3 && t5.majorTicks[0] >= 2 && t5.majorTicks[t5.majorTicks.length - 1] <= 10, "Expected normalized [2, 10]");

  // Invalid inputs -> empty arrays
  const t6 = computeNiceTicks(0, 1, 0);
  assert(t6.majorTicks.length === 0 && t6.allTicks.length === 0 && t6.step === 1, "Expected empty for maxTicks <= 0");
  const tNan = computeNiceTicks(NaN, 10, 5);
  assert(tNan.majorTicks.length === 0 && tNan.allTicks.length === 0, "Expected empty for NaN min");
  const tInf = computeNiceTicks(0, Infinity, 5);
  assert(tInf.majorTicks.length === 0 && tInf.allTicks.length === 0, "Expected empty for Infinity max");

  // Regression: exact boundary inclusion (previously skipped exact 0.14 and 0.29)
  const tExactLo = computeNiceTicks(0.14, 0.24, 5);
  assert(tExactLo.majorTicks[0] === 0.14, `Expected exact 0.14 included, got ${tExactLo.majorTicks[0]}`);
  const tExactHi = computeNiceTicks(0.24, 0.29, 5);
  assert(tExactHi.majorTicks[tExactHi.majorTicks.length - 1] === 0.29, `Expected exact 0.29 included, got ${tExactHi.majorTicks}`);

  // Regression: floating-point stagnation [1e17, 1e17 + 16] (must NOT spin 100 identical ticks)
  const tStag = computeNiceTicks(1e17, 1e17 + 16, 5);
  assert(tStag.majorTicks.length === 2, `Expected clean 2-tick output for [1e17, 1e17+16], got ${tStag.majorTicks.length}`);
  assert(tStag.majorTicks[0] === 1e17 && tStag.majorTicks[1] === 1e17 + 16, "Expected exact endpoints for ULP-limited span");

  // Regression: near-2^53 high-offset narrow span keeps inner ticks strictly within [lo, hi]
  const tNearSafe = computeNiceTicks(15572541302535684, 15572541302535784, 10, false);
  assertStrictlyAscending(tNearSafe.majorTicks, "near-2^53 inner ticks");
  assert(
    tNearSafe.majorTicks[0] >= 15572541302535684 &&
      tNearSafe.majorTicks[tNearSafe.majorTicks.length - 1] <= 15572541302535784,
    `Expected near-2^53 inner ticks inside bounds, got [${tNearSafe.majorTicks[0]}, ${tNearSafe.majorTicks[tNearSafe.majorTicks.length - 1]}]`
  );

  // Regression: femtomolar / attomolar scale (must NOT collapse via toFixed(8))
  const tFm = computeNiceTicks(1e-15, 2e-15, 5);
  assertStrictlyAscending(tFm.majorTicks, "fM nice ticks");
  assert(tFm.majorTicks.length === 6, `Expected 6 ticks on [1e-15, 2e-15], got ${JSON.stringify(tFm.majorTicks)}`);
  assert(tFm.majorTicks[0] === 1e-15 && tFm.majorTicks[5] === 2e-15, "Expected exact fM endpoints");

  const tAm = computeNiceTicks(1e-18, 2e-18, 5);
  assertStrictlyAscending(tAm.majorTicks, "aM nice ticks");
  assert(tAm.majorTicks.length === 6, `Expected 6 ticks on [1e-18, 2e-18], got ${JSON.stringify(tAm.majorTicks)}`);

  // Regression: high-offset narrow span
  const tOffset = computeNiceTicks(10000, 10000.5, 5);
  assert(
    JSON.stringify(tOffset.majorTicks) === JSON.stringify([10000, 10000.1, 10000.2, 10000.3, 10000.4, 10000.5]),
    `Unexpected high-offset ticks: ${JSON.stringify(tOffset.majorTicks)}`
  );

  // Extreme overflow span [-1e308, 1e308]
  const tExtreme = computeNiceTicks(-1e308, 1e308, 5);
  assertStrictlyAscending(tExtreme.majorTicks, "extreme [-1e308, 1e308]");
  assert(tExtreme.majorTicks.includes(0), "Expected 0 tick in [-1e308, 1e308]");

  // 500-case deterministic fuzz check (CHART-13)
  const rand = mulberry32(20261218);
  for (let i = 0; i < 500; i++) {
    const exp = -18 + rand() * 36; // 1e-18 .. 1e18
    const scale = Math.pow(10, exp);
    let lo: number;
    let hi: number;
    const mode = i % 5;
    if (mode === 0) {
      // Positive range
      lo = rand() * scale;
      hi = lo + (0.01 + rand() * 10) * scale;
    } else if (mode === 1) {
      // Crossing zero
      lo = -(0.1 + rand() * 5) * scale;
      hi = (0.1 + rand() * 5) * scale;
    } else if (mode === 2) {
      // Negative range
      hi = -rand() * scale;
      lo = hi - (0.01 + rand() * 10) * scale;
    } else if (mode === 3) {
      // High-offset narrow range
      const base = (rand() > 0.5 ? 1 : -1) * (1e4 + rand() * 1e6);
      const narrowSpan = Math.pow(10, -4 + rand() * 4);
      lo = base;
      hi = base + narrowSpan;
    } else {
      // Near-ULP or exact multiple range
      const step = Math.pow(10, Math.floor(-15 + rand() * 30));
      const k = Math.floor((rand() - 0.5) * 1000);
      lo = k * step;
      hi = (k + 1 + Math.floor(rand() * 10)) * step;
    }

    const maxT = 2 + Math.floor(rand() * 8);
    const snap = i % 2 === 0;
    const res = computeNiceTicks(lo, hi, maxT, snap);

    assert(res.majorTicks.length >= 1, `Fuzz #${i}: empty majorTicks for [${lo}, ${hi}]`);
    assertStrictlyAscending(res.majorTicks, `Fuzz #${i} major [${lo}, ${hi}]`);
    assertStrictlyAscending(res.allTicks, `Fuzz #${i} all [${lo}, ${hi}]`);

    const allSet = new Set(res.allTicks);
    for (const m of res.majorTicks) {
      assert(allSet.has(m), `Fuzz #${i}: majorTick ${m} missing from allTicks for [${lo}, ${hi}]`);
    }

    if (snap) {
      assert(res.majorTicks[0] <= lo, `Fuzz #${i}: snap lower ${res.majorTicks[0]} > ${lo}`);
      assert(res.majorTicks[res.majorTicks.length - 1] >= hi, `Fuzz #${i}: snap upper ${res.majorTicks[res.majorTicks.length - 1]} < ${hi}`);
    } else {
      assert(res.majorTicks[0] >= lo, `Fuzz #${i}: inner lower ${res.majorTicks[0]} < ${lo}`);
      assert(res.majorTicks[res.majorTicks.length - 1] <= hi, `Fuzz #${i}: inner upper ${res.majorTicks[res.majorTicks.length - 1]} > ${hi}`);
    }
  }

  console.log("✓ testComputeNiceTicks passed (including 500-case fuzz)!");
}

export function testPixelToDataX(): void {
  const plot: PlotArea = { x: 80, y: 15, width: 600, height: 400 };
  const xDomain: [number, number] = [0.001, 100]; // 5 decades

  // Normal cases: left, right, midpoint
  const xLeft = pixelToDataX(80, plot, xDomain);
  assert(xLeft === 0.001, `Expected exact 0.001, got ${xLeft}`);

  const xRight = pixelToDataX(680, plot, xDomain);
  assert(xRight === 100, `Expected exact 100, got ${xRight}`);

  const xMid = pixelToDataX(380, plot, xDomain);
  assert(areLogValuesClose(xMid, Math.pow(10, -0.5), 1e-6), `Expected ~0.3162, got ${xMid}`);

  // Femtomolar / attomolar conversion
  const fmDomain: [number, number] = [1e-18, 1e-14];
  assert(pixelToDataX(80, plot, fmDomain) === 1e-18, "Expected exact 1e-18 at left edge");
  assert(areLogValuesClose(pixelToDataX(380, plot, fmDomain), 1e-16, 1e-9), "Expected 1e-16 at midpoint");
  assert(pixelToDataX(680, plot, fmDomain) === 1e-14, "Expected exact 1e-14 at right edge");

  // Edge cases: clamping outside plot bounds
  assert(pixelToDataX(10, plot, xDomain) === 0.001, "Expected 0.001 under clamp");
  assert(pixelToDataX(800, plot, xDomain) === 100, "Expected 100 over clamp");

  // Invalid inputs return NaN (CHART-16)
  const zeroWidthPlot: PlotArea = { x: 80, y: 15, width: 0, height: 400 };
  assert(Number.isNaN(pixelToDataX(200, zeroWidthPlot, xDomain)), "Expected NaN when width=0");
  assert(Number.isNaN(pixelToDataX(200, plot, [0, 100])), "Expected NaN when xDomain[0] <= 0");
  assert(Number.isNaN(pixelToDataX(200, plot, [100, 1])), "Expected NaN for inverted xDomain");
  assert(Number.isNaN(pixelToDataX(NaN, plot, xDomain)), "Expected NaN for NaN px");
  assert(Number.isNaN(pixelToDataX(200, plot, [1, Infinity])), "Expected NaN for Infinity domain");

  console.log("✓ testPixelToDataX passed!");
}

export function testPixelToDataY(): void {
  const plot: PlotArea = { x: 80, y: 15, width: 600, height: 400 };
  const yDomain: [number, number] = [0, 10];

  // Normal cases: bottom, top, midpoint
  assert(pixelToDataY(415, plot, yDomain) === 0, "Expected exact 0 at bottom");
  assert(pixelToDataY(15, plot, yDomain) === 10, "Expected exact 10 at top");
  assert(Math.abs(pixelToDataY(215, plot, yDomain) - 5) < 1e-12, "Expected 5 at midpoint");

  // Edge cases: clamping outside plot bounds
  assert(pixelToDataY(500, plot, yDomain) === 0, "Expected 0 under clamp");
  assert(pixelToDataY(0, plot, yDomain) === 10, "Expected 10 over clamp");

  // Overflow-safe interpolation on [-1e308, 1e308] (CHART-16)
  const yHugeMid = pixelToDataY(215, plot, [-1e308, 1e308]);
  assert(Number.isFinite(yHugeMid) && yHugeMid === 0, `Expected finite 0 on [-1e308, 1e308], got ${yHugeMid}`);
  const yHugeQuarter = pixelToDataY(315, plot, [-1e308, 1e308]);
  assert(Number.isFinite(yHugeQuarter) && Math.abs(yHugeQuarter - -5e307) < 1e295, `Expected -5e307, got ${yHugeQuarter}`);

  // Invalid inputs return NaN (CHART-16)
  const zeroHeightPlot: PlotArea = { x: 80, y: 15, width: 600, height: 0 };
  assert(Number.isNaN(pixelToDataY(100, zeroHeightPlot, yDomain)), "Expected NaN when height=0");
  assert(Number.isNaN(pixelToDataY(100, plot, [10, 0])), "Expected NaN for inverted yDomain");
  assert(Number.isNaN(pixelToDataY(NaN, plot, yDomain)), "Expected NaN for NaN py");
  assert(Number.isNaN(pixelToDataY(100, plot, [0, Infinity])), "Expected NaN for Infinity yDomain");

  console.log("✓ testPixelToDataY passed!");
}

export function testComputePannedDomain(): void {
  const plot: PlotArea = { x: 80, y: 15, width: 600, height: 400 };
  const panStart = {
    xDomain: [0.01, 100] as [number, number], // 4 decades
    yDomain: [0, 5] as [number, number],
  };

  // Normal case: drag right by 150px (1 decade left) and down by 80px (+1 unit up)
  const panned = computePannedDomain(panStart, 150, 80, plot);
  assert(areLogValuesClose(panned.x[0], 0.001, 1e-9), `Expected x[0] ~0.001, got ${panned.x[0]}`);
  assert(areLogValuesClose(panned.x[1], 10, 1e-9), `Expected x[1] ~10, got ${panned.x[1]}`);
  assert(Math.abs(panned.y[0] - 1) < 1e-9, `Expected y[0] === 1, got ${panned.y[0]}`);
  assert(Math.abs(panned.y[1] - 6) < 1e-9, `Expected y[1] === 6, got ${panned.y[1]}`);

  // Dynamic clamp: 6 decades past baseXDomain ([0.01, 100] -> lower clamp at 1e-8, preserving 4-decade span)
  const clampedLow = computePannedDomain(panStart, 50000, 0, plot, [0.01, 100]);
  assert(areLogValuesClose(clampedLow.x[0], 1e-8, 1e-9), `Expected lower clamp at 1e-8, got ${clampedLow.x[0]}`);
  assert(areLogValuesClose(clampedLow.x[1], 1e-4, 1e-9), `Expected preserved 4-decade span at 1e-4, got ${clampedLow.x[1]}`);

  const clampedHigh = computePannedDomain(panStart, -50000, 0, plot, [0.01, 100]);
  assert(areLogValuesClose(clampedHigh.x[1], 1e8, 1e-9), `Expected upper clamp at 1e8, got ${clampedHigh.x[1]}`);
  assert(areLogValuesClose(clampedHigh.x[0], 1e4, 1e-9), `Expected preserved 4-decade span at 1e4, got ${clampedHigh.x[0]}`);

  // Femtomolar / sub-pM panning (CHART-01): pure vertical pan must NOT snap X to 1e-12!
  const fmPanStart = {
    xDomain: [1e-16, 1e-12] as [number, number],
    yDomain: [0, 1] as [number, number],
  };
  const fmVert = computePannedDomain(fmPanStart, 0, 100, plot);
  assert(fmVert.x[0] === 1e-16 && fmVert.x[1] === 1e-12, "Pure vertical pan must leave fM X domain untouched");
  const fmHoriz = computePannedDomain(fmPanStart, 150, 0, plot);
  assert(areLogValuesClose(fmHoriz.x[0], 1e-17, 1e-9), `Expected fM pan to 1e-17, got ${fmHoriz.x[0]}`);
  assert(areLogValuesClose(fmHoriz.x[1], 1e-13, 1e-9), `Expected fM pan to 1e-13, got ${fmHoriz.x[1]}`);

  // Wide span > 24 decades preserves logSpan cleanly (CHART-16)
  const widePanStart = {
    xDomain: [1e-20, 1e20] as [number, number], // 40 decades
    yDomain: [0, 10] as [number, number],
  };
  const wideClamped = computePannedDomain(widePanStart, 50000, 0, plot);
  const wideSpan = Math.log10(wideClamped.x[1]) - Math.log10(wideClamped.x[0]);
  assert(Math.abs(wideSpan - 40) < 1e-6, `Expected 40-decade span preserved, got ${wideSpan}`);
  assert(Number.isFinite(wideClamped.x[0]) && wideClamped.x[0] > 0, "Expected finite positive panned domain");

  // Failure cases: invalid plotArea or non-finite deltas return current domain unchanged
  const invalidPlot: PlotArea = { x: 0, y: 0, width: 0, height: 400 };
  const unchanged = computePannedDomain(panStart, 150, 80, invalidPlot);
  assert(unchanged.x[0] === 0.01 && unchanged.x[1] === 100, "Expected unchanged X domain on zero plot width");

  const nanDelta = computePannedDomain(panStart, NaN, Infinity, plot);
  assert(nanDelta.x[0] === 0.01 && nanDelta.y[1] === 5, "Expected unchanged domain on non-finite deltas");

  console.log("✓ testComputePannedDomain passed!");
}

export function testResolveDragZoomDomain(): void {
  const plot: PlotArea = { x: 80, y: 15, width: 600, height: 400 };
  const xDomain: [number, number] = [0.001, 100];
  const yDomain: [number, number] = [0, 10];

  // Normal case: 2D box zoom across center
  const zoom2D = resolveDragZoomDomain(
    { svgStartPx: 200, svgCurrentPx: 560, svgStartPy: 115, svgCurrentPy: 315 },
    plot,
    xDomain,
    yDomain
  );
  assert(zoom2D !== null, "Expected valid 2D zoom domain");
  assert(zoom2D!.x[0] > 0.001 && zoom2D!.x[1] < 100, "Expected narrowed X domain");
  assert(Math.abs(zoom2D!.y[0] - 2.5) < 1e-6 && Math.abs(zoom2D!.y[1] - 7.5) < 1e-6, "Expected Y domain [2.5, 7.5]");

  // 1D horizontal-only drag
  const zoom1DX = resolveDragZoomDomain(
    { svgStartPx: 200, svgCurrentPx: 500, svgStartPy: 200, svgCurrentPy: 203 },
    plot,
    xDomain,
    yDomain
  );
  assert(zoom1DX !== null, "Expected valid 1D X zoom");
  assert(zoom1DX!.y[0] === 0 && zoom1DX!.y[1] === 10, "Expected Y domain preserved during 1D X zoom");

  // 1D vertical-only drag
  const zoom1DY = resolveDragZoomDomain(
    { svgStartPx: 300, svgCurrentPx: 304, svgStartPy: 115, svgCurrentPy: 315 },
    plot,
    xDomain,
    yDomain
  );
  assert(zoom1DY !== null, "Expected valid 1D Y zoom");
  assert(zoom1DY!.x[0] === 0.001 && zoom1DY!.x[1] === 100, "Expected X domain preserved during 1D Y zoom");

  // Regression (CHART-16): eliminate 8-14px dead zone!
  const formerDeadX = resolveDragZoomDomain(
    { svgStartPx: 200, svgCurrentPx: 212, svgStartPy: 200, svgCurrentPy: 205 },
    plot,
    xDomain,
    yDomain
  );
  assert(formerDeadX !== null, "Expected 12x5 drag to trigger 1D X zoom (no dead zone)");
  assert(formerDeadX!.y[0] === 0 && formerDeadX!.y[1] === 10, "Expected Y preserved on 12x5 1D X zoom");

  const formerDeadY = resolveDragZoomDomain(
    { svgStartPx: 200, svgCurrentPx: 205, svgStartPy: 200, svgCurrentPy: 212 },
    plot,
    xDomain,
    yDomain
  );
  assert(formerDeadY !== null, "Expected 5x12 drag to trigger 1D Y zoom (no dead zone)");
  assert(formerDeadY!.x[0] === 0.001 && formerDeadY!.x[1] === 100, "Expected X preserved on 5x12 1D Y zoom");

  // Femtomolar drag zoom
  const zoomFm = resolveDragZoomDomain(
    { svgStartPx: 200, svgCurrentPx: 500, svgStartPy: 115, svgCurrentPy: 315 },
    plot,
    [1e-16, 1e-12],
    [0, 1]
  );
  assert(zoomFm !== null && zoomFm!.x[0] > 1e-16 && zoomFm!.x[1] < 1e-12, "Expected valid fM zoom");

  // Failure cases: sub-threshold click (< 8px both axes) and invalid/NaN inputs
  const tinyClick = resolveDragZoomDomain(
    { svgStartPx: 300, svgCurrentPx: 307, svgStartPy: 200, svgCurrentPy: 207 },
    plot,
    xDomain,
    yDomain
  );
  assert(tinyClick === null, "Expected null for 7x7 sub-threshold drag box");

  const nanBox = resolveDragZoomDomain(
    { svgStartPx: NaN, svgCurrentPx: 300, svgStartPy: 100, svgCurrentPy: 200 },
    plot,
    xDomain,
    yDomain
  );
  assert(nanBox === null, "Expected null for NaN drag coordinates");

  const badDomain = resolveDragZoomDomain(
    { svgStartPx: 200, svgCurrentPx: 400, svgStartPy: 100, svgCurrentPy: 300 },
    plot,
    [0, 100],
    yDomain
  );
  assert(badDomain === null, "Expected null when currentXDomain[0] <= 0");

  console.log("✓ testResolveDragZoomDomain passed!");
}

export function testEaseOutCubic(): void {
  assert(easeOutCubic(0) === 0, "Expected easeOutCubic(0) === 0");
  assert(easeOutCubic(1) === 1, "Expected easeOutCubic(1) === 1");
  assert(Math.abs(easeOutCubic(0.5) - 0.875) < 1e-6, "Expected easeOutCubic(0.5) === 0.875");
  assert(easeOutCubic(-0.5) === 0, "Expected easeOutCubic(-0.5) clamped to 0");
  assert(easeOutCubic(1.5) === 1, "Expected easeOutCubic(1.5) clamped to 1");
  assert(easeOutCubic(NaN) === 0, "Expected easeOutCubic(NaN) === 0");

  let prev = 0;
  for (let i = 1; i <= 20; i++) {
    const curr = easeOutCubic(i / 20);
    assert(curr > prev, `Expected strictly increasing, but ${curr} <= ${prev}`);
    prev = curr;
  }
  console.log("✓ testEaseOutCubic passed!");
}

export function testInterpolateDomain(): void {
  const fromDomain = { x: [0.001, 100] as [number, number], y: [0, 10] as [number, number] };
  const toDomain = { x: [0.1, 10] as [number, number], y: [2, 8] as [number, number] };

  // Normal cases: progress 0, 1, 0.5
  const d0 = interpolateDomain(fromDomain, toDomain, 0);
  assert(d0.x[0] === 0.001 && d0.x[1] === 100, "Expected exact fromDomain.x at p=0");
  assert(d0.y[0] === 0 && d0.y[1] === 10, "Expected exact fromDomain.y at p=0");

  const d1 = interpolateDomain(fromDomain, toDomain, 1);
  assert(d1.x[0] === 0.1 && d1.x[1] === 10, "Expected exact toDomain.x at p=1");
  assert(d1.y[0] === 2 && d1.y[1] === 8, "Expected exact toDomain.y at p=1");

  const dMid = interpolateDomain(fromDomain, toDomain, 0.5);
  assert(areLogValuesClose(dMid.x[0], 0.01, 1e-9), `Expected x[0] ~0.01 at progress 0.5, got ${dMid.x[0]}`);
  assert(areLogValuesClose(dMid.x[1], Math.sqrt(1000), 1e-9), `Expected x[1] ~31.6228, got ${dMid.x[1]}`);
  assert(dMid.y[0] === 1 && dMid.y[1] === 9, "Expected y=[1, 9] at progress 0.5");

  // Regression (CHART-01): femtomolar & attomolar animations must NOT collapse to [1e-12, 1e-12]
  const fmFrom = { x: [1e-16, 1e-12] as [number, number], y: [0, 1] as [number, number] };
  const fmTo = { x: [1e-15, 1e-13] as [number, number], y: [0.2, 0.8] as [number, number] };
  const fmMid = interpolateDomain(fmFrom, fmTo, 0.5);
  assert(areLogValuesClose(fmMid.x[0], Math.pow(10, -15.5), 1e-9), `Expected smooth fM x[0], got ${fmMid.x[0]}`);
  assert(areLogValuesClose(fmMid.x[1], Math.pow(10, -12.5), 1e-9), `Expected smooth fM x[1], got ${fmMid.x[1]}`);
  assert(fmMid.x[0] < fmMid.x[1], "fM animation must not collapse");

  // Failure case: NaN progress falls back to 0
  const dNan = interpolateDomain(fromDomain, toDomain, NaN);
  assert(dNan.y[0] === 0 && dNan.y[1] === 10, "Expected p=0 fallback when progress is NaN");

  console.log("✓ testInterpolateDomain passed!");
}

export function testComputeZoomedXTicksAndBreakSegments(): void {
  const fallback = [0.0001, 0.001, 0.01, 0.1, 1, 10];
  // Normal case: > 2 decades
  const wideTicks = computeZoomedXTicks([0.01, 100], fallback, 0.0002, 0.0005);
  assert(wideTicks.includes(0.01) && wideTicks.includes(1) && wideTicks.includes(100), "Expected powers of 10");
  assertStrictlyAscending(wideTicks, "wideTicks");

  // Edge case: 0.8 to 2 decades (sparse 1, 2, 5 ticks)
  const midTicks = computeZoomedXTicks([0.1, 1], fallback, 0.0002, 0.0005);
  assert(midTicks.includes(0.2) && midTicks.includes(0.5), "Expected 1-2-5 sparse ticks");
  assertStrictlyAscending(midTicks, "midTicks");

  // Edge case: < 0.8 decades (linear nice ticks)
  const narrowTicks = computeZoomedXTicks([1, 2], fallback, 0.0002, 0.0005);
  assert(narrowTicks.length >= 3, "Expected linear nice ticks for narrow zoom");
  assertStrictlyAscending(narrowTicks, "narrowTicks");

  // Regression (CHART-01): nM / fM / aM narrow zoom must NEVER emit 0 on a log axis
  const nmNarrow = computeZoomedXTicks([1e-9, 2e-9], [1e-10, 1e-9, 1e-8], 2e-10, 4e-10);
  assertStrictlyAscending(nmNarrow, "nmNarrow");
  assert(nmNarrow.length >= 4 && nmNarrow.every(t => t > 0), `Expected positive nM ticks, got ${JSON.stringify(nmNarrow)}`);

  const fmNarrow = computeZoomedXTicks([1e-15, 2e-15], [1e-16, 1e-15, 1e-14], 2e-16, 4e-16);
  assertStrictlyAscending(fmNarrow, "fmNarrow");
  assert(fmNarrow.length >= 4 && fmNarrow.every(t => t >= 1e-15 && t <= 2e-15), `Expected positive fM ticks, got ${JSON.stringify(fmNarrow)}`);

  // Regression (CHART-04): Demo Preset 3 1D Y-zoom preserves EXACT break anchors (no toPrecision(8) drift)
  const preset3 = computeGlobalLogXAxisLayout([
    { actualX: [0.1, 0.2, 0.5, 1.0, 2.0, 5.0], lodConc: 0.148, lodCILow: 0.11 },
  ]);
  const preset3YZoom = computeZoomedXTicks(preset3.xDomain, preset3.xTicks, preset3.breakStart, preset3.breakEnd);
  assertStrictlyAscending(preset3YZoom, "preset3YZoom");
  assert(preset3YZoom.includes(preset3.xDomain[0]), "Demo Preset 3: exact zeroX anchor missing");
  assert(preset3YZoom.includes(preset3.breakStart), "Demo Preset 3: exact breakStart anchor missing");
  assert(preset3YZoom.includes(preset3.breakEnd), "Demo Preset 3: exact breakEnd anchor missing");
  assert(
    preset3YZoom.every(
      t => t === preset3.xDomain[0] || t === preset3.breakStart || t === preset3.breakEnd || t > preset3.breakEnd
    ),
    "Demo Preset 3: leaked tick inside blank/break gap"
  );

  // Regression (CHART-04): Demo Preset 4 1D Y-zoom must NOT inject 10^-3 (0.001) inside blank gap
  const preset4 = computeGlobalLogXAxisLayout([
    { actualX: [0.005, 0.02, 0.1, 0.5, 2, 10, 50, 200], lodConc: 0.03, lodCILow: 0.01 },
  ]);
  const preset4YZoom = computeZoomedXTicks(preset4.xDomain, preset4.xTicks, preset4.breakStart, preset4.breakEnd);
  assertStrictlyAscending(preset4YZoom, "preset4YZoom");
  assert(preset4YZoom.includes(preset4.xDomain[0]), "Demo Preset 4: exact zeroX missing");
  assert(preset4YZoom.includes(preset4.breakStart), "Demo Preset 4: exact breakStart missing");
  assert(preset4YZoom.includes(preset4.breakEnd), "Demo Preset 4: exact breakEnd missing");
  assert(!preset4YZoom.some(t => areLogValuesClose(t, 1e-3, 1e-6)), "Demo Preset 4: 10^-3 leaked inside synthetic blank gap!");

  // Regression (CHART-04): narrow zoom overlapping break emits no linear ticks inside gap & no fake minX zeroX
  const narrowBreakOverlap = computeZoomedXTicks([0.00015, 0.0008], fallback, 0.0002, 0.0005, 0.0001);
  assertStrictlyAscending(narrowBreakOverlap, "narrowBreakOverlap");
  assert(!narrowBreakOverlap.includes(0.00015), "Must not push minX as fake zeroX");
  assert(narrowBreakOverlap.includes(0.0002) && narrowBreakOverlap.includes(0.0005), "Must include exact break bounds in range");
  assert(
    narrowBreakOverlap.every(t => t === 0.0002 || t === 0.0005 || t > 0.0005),
    `Linear ticks leaked into break gap: ${JSON.stringify(narrowBreakOverlap)}`
  );

  // Regression (CHART-03): wide 200-decade zoom strides cleanly instead of 1,801 ticks
  const hugeZoom = computeZoomedXTicks([1e-100, 1e100], [1e-100, 1e100], 0, 0);
  assertStrictlyAscending(hugeZoom, "hugeZoom");
  assert(hugeZoom.length <= 20 && hugeZoom.length >= 10, `Expected ~12 strided ticks on [1e-100, 1e100], got ${hugeZoom.length}`);

  // Failure case: invalid domain
  const invalidTicks = computeZoomedXTicks([0, 10], fallback, 0.0002, 0.0005);
  assert(invalidTicks === fallback, "Expected fallbackTicks when minX <= 0");

  // Axis break segments (CHART-02): full span, right, left, AND partial overlaps!
  const segSpan = computeAxisBreakSegments([0.0001, 10], 0, 0.0002, 0.0005);
  assert(segSpan.leftSegment.length === 2 && segSpan.rightSegment.length === 2, "Expected both segments when spanning break");
  assert(segSpan.leftSegment[0].x === 0.0001 && segSpan.leftSegment[1].x === 0.0002, "Expected left [0.0001, 0.0002]");
  assert(segSpan.rightSegment[0].x === 0.0005 && segSpan.rightSegment[1].x === 10, "Expected right [0.0005, 10]");

  const segRight = computeAxisBreakSegments([0.01, 10], 0, 0.0002, 0.0005);
  assert(segRight.leftSegment.length === 0 && segRight.rightSegment.length === 2, "Expected only right segment when zoomed past break");

  // Partial overlap: maxX falls inside (breakStart, breakEnd)
  const segPartialLeft = computeAxisBreakSegments([0.0001, 0.00035], 0, 0.0002, 0.0005);
  assert(
    segPartialLeft.leftSegment.length === 2 &&
      segPartialLeft.leftSegment[0].x === 0.0001 &&
      segPartialLeft.leftSegment[1].x === 0.0002 &&
      segPartialLeft.rightSegment.length === 0,
    "Expected clipped left segment on partial left overlap"
  );

  // Partial overlap: minX falls inside (breakStart, breakEnd)
  const segPartialRight = computeAxisBreakSegments([0.00035, 10], 0, 0.0002, 0.0005);
  assert(
    segPartialRight.leftSegment.length === 0 &&
      segPartialRight.rightSegment.length === 2 &&
      segPartialRight.rightSegment[0].x === 0.0005 &&
      segPartialRight.rightSegment[1].x === 10,
    "Expected clipped right segment on partial right overlap"
  );

  // Wholly inside break gap
  const segInsideGap = computeAxisBreakSegments([0.00025, 0.00045], 0, 0.0002, 0.0005);
  assert(segInsideGap.leftSegment.length === 0 && segInsideGap.rightSegment.length === 0, "Expected empty inside gap");

  // Invalid domain / minY / break
  const segInvalid = computeAxisBreakSegments([10, 1], 0, 0.0002, 0.0005);
  assert(segInvalid.leftSegment.length === 0 && segInvalid.rightSegment.length === 0, "Expected empty segments for inverted domain");
  const segNanY = computeAxisBreakSegments([0.0001, 10], NaN, 0.0002, 0.0005);
  assert(segNanY.leftSegment.length === 0 && segNanY.rightSegment.length === 0, "Expected empty segments for NaN minY");
  const segInvertedBreak = computeAxisBreakSegments([0.0001, 10], 0, 0.0005, 0.0002);
  assert(segInvertedBreak.leftSegment.length === 2 && segInvertedBreak.rightSegment.length === 0, "Expected unbroken axis for invalid break order");

  console.log("✓ testComputeZoomedXTicksAndBreakSegments passed!");
}

export function testLodBadgeTiersAndGlobalAxisLayouts(): void {
  // Single valid curve (or 2 curves where 1 is NaN) returns empty tier map
  assert(computeLodBadgeTiers([{ id: "s1", lodConc: 0.05 }]).size === 0, "Expected empty map for single curve");
  assert(
    computeLodBadgeTiers([
      { id: "s1", lodConc: 0.05 },
      { id: "s2", lodConc: NaN },
    ]).size === 0,
    "Expected empty map when only 1 valid LOD exists"
  );

  // Multi-curve overlapping LODs (< 1 decade apart) get 24px staggered tier offsets (2, 26, 50)
  const tiers = computeLodBadgeTiers([
    { id: "a", lodConc: 0.01 },
    { id: "b", lodConc: 0.02 }, // within 1 decade of 0.01 -> tier 1 (26px)
    { id: "c", lodConc: 0.05 }, // within 1 decade of 0.01 and 0.02 -> tier 2 (50px)
    { id: "d", lodConc: 0.5 },  // > 1 decade from 0.01 -> reuses tier 0 (2px)
  ]);
  assert(tiers.get("a") === 2, `Expected tier 0 offset (2px) for 'a', got ${tiers.get("a")}`);
  assert(tiers.get("b") === 26, `Expected tier 1 offset (26px) for 'b', got ${tiers.get("b")}`);
  assert(tiers.get("c") === 50, `Expected tier 2 offset (50px) for 'c', got ${tiers.get("c")}`);
  assert(tiers.get("d") === 2, `Expected tier 0 offset (2px) reused for 'd', got ${tiers.get("d")}`);

  // Regression (CHART-01 & CHART-14): fM LODs tier properly without 1e-12 clamp
  const fmTiers = computeLodBadgeTiers([
    { id: "f1", lodConc: 1e-15 },
    { id: "f2", lodConc: 2e-15 }, // < 1 decade -> tier 1 (26px)
    { id: "f3", lodConc: 1e-13 }, // 2 decades from 1e-15 -> reuses tier 0 (2px)
  ]);
  assert(fmTiers.get("f1") === 2 && fmTiers.get("f2") === 26 && fmTiers.get("f3") === 2, "Expected fM LODs to tier cleanly");

  // Regression (CHART-14): maxTiers cap prevents unbounded vertical overflow
  const crowded = Array.from({ length: 8 }, (_, i) => ({ id: `c${i}`, lodConc: 1 + i * 0.05 }));
  const cappedDefault = computeLodBadgeTiers(crowded);
  const maxDefaultOffset = Math.max(...Array.from(cappedDefault.values()));
  assert(maxDefaultOffset === 2 + 4 * 24, `Expected max default tier offset 98px (5 tiers), got ${maxDefaultOffset}`);
  assert(cappedDefault.get("c5") === 2, "Expected 6th overlapping badge to reuse oldest tier 0 (2px)");

  const cappedThree = computeLodBadgeTiers(crowded, 3);
  const maxThreeOffset = Math.max(...Array.from(cappedThree.values()));
  assert(maxThreeOffset === 2 + 2 * 24, `Expected max 3-tier offset 50px, got ${maxThreeOffset}`);

  // Global X layout: empty & normal
  const emptyX = computeGlobalLogXAxisLayout([]);
  assert(emptyX.xTicks.length === 0 && emptyX.breakStart === 0, "Expected empty X layout for no series");

  const validX = computeGlobalLogXAxisLayout([
    { actualX: [0.001, 0.01, 0.1, 1, 10], lodConc: 0.005, lodCILow: 0.003 },
  ]);
  assert(validX.xDomain[0] > 0 && validX.xDomain[1] === 15, "Expected valid global log X domain");
  assert(validX.breakStart > validX.xDomain[0] && validX.breakEnd > validX.breakStart, "Expected valid break bounds");
  assertStrictlyAscending(validX.xTicks, "validX.xTicks");

  // Regression (CHART-12): lodCIHigh inclusion + runaway cap
  const withNormalCIHigh = computeGlobalLogXAxisLayout([
    { actualX: [0.01, 0.1, 1, 10], lodConc: 5, lodCILow: 2, lodCIHigh: 12 },
  ]);
  assert(withNormalCIHigh.xDomain[1] === 18, `Expected maxAxisValue = 12 * 1.5 = 18, got ${withNormalCIHigh.xDomain[1]}`);

  const withRunawayCIHigh = computeGlobalLogXAxisLayout([
    { actualX: [0.01, 0.1, 1, 10], lodConc: 5, lodCILow: 2, lodCIHigh: 1e9 },
  ]);
  assert(
    withRunawayCIHigh.xDomain[1] === 1500,
    `Expected runaway lodCIHigh capped at maxStandard*100*1.5 = 1500, got ${withRunawayCIHigh.xDomain[1]}`
  );

  // Regression (CHART-01): aM / fM / pM / nM / M / copies-per-mL layouts
  for (const baseScale of [1e-18, 1e-15, 1e-12, 1e-9, 1, 1e15]) {
    const layout = computeGlobalLogXAxisLayout([
      {
        actualX: [3 * baseScale, 10 * baseScale, 100 * baseScale, 1000 * baseScale],
        lodConc: 5 * baseScale,
        lodCILow: 3 * baseScale,
      },
    ]);
    assertStrictlyAscending(layout.xTicks, `scale ${baseScale}`);
    assert(layout.xTicks[0] === layout.xDomain[0], `scale ${baseScale}: first tick must be zeroX`);
    assert(layout.xTicks[1] === layout.breakStart, `scale ${baseScale}: second tick must be breakStart`);
    assert(layout.xTicks[2] === layout.breakEnd, `scale ${baseScale}: third tick must be breakEnd`);
    assert(
      layout.xTicks.every(t => t >= layout.xDomain[0] && t <= layout.xDomain[1]),
      `scale ${baseScale}: ticks must stay inside xDomain`
    );
    assert(
      layout.xTicks.slice(3).every(t => t > layout.breakEnd),
      `scale ${baseScale}: no ticks allowed inside blank/break gap`
    );
  }

  // Regression (CHART-03): extreme finite inputs must NOT infinite-loop or emit 1,801 ticks
  for (const extremeX of [[1e308], [1.2e308], [1e-323], [1e-323, 1e-322], [1e-100, 1e100], [1e-300, 1e300]]) {
    const layout = computeGlobalLogXAxisLayout([{ actualX: extremeX, lodConc: NaN, lodCILow: NaN }]);
    assert(
      Number.isFinite(layout.xDomain[0]) &&
        Number.isFinite(layout.xDomain[1]) &&
        layout.xDomain[0] >= 1e-300 &&
        layout.xDomain[1] <= 1e300 &&
        layout.xDomain[0] < layout.breakStart &&
        layout.breakStart < layout.breakEnd &&
        layout.breakEnd < layout.xDomain[1],
      `Extreme X layout invalid for ${JSON.stringify(extremeX)}: ${JSON.stringify(layout.xDomain)}`
    );
    assertStrictlyAscending(layout.xTicks, `extreme ${JSON.stringify(extremeX)}`);
    assert(layout.xTicks.length <= 25, `Expected strided tick count <= 25 for ${JSON.stringify(extremeX)}, got ${layout.xTicks.length}`);
  }

  // Regression (SEC-02): 200,000-element arrays must NOT throw RangeError (stack overflow)
  const bigX = new Array<number>(200_000);
  const bigY = new Array<number>(200_000);
  for (let i = 0; i < 200_000; i++) {
    bigX[i] = 0.001 + (i / 200_000) * 100;
    bigY[i] = (i / 200_000) * 5;
  }
  const bigXLayout = computeGlobalLogXAxisLayout([{ actualX: bigX, lodConc: 0.05, lodCILow: 0.02 }]);
  assert(bigXLayout.xDomain[0] > 0 && bigXLayout.xDomain[1] > 100, "Large X array layout failed");
  const bigYLayout = computeGlobalLinearYAxisLayout([{ actualY: bigY, lc: 0.1, ld: 0.2 }]);
  assert(bigYLayout.yDomain[0] <= 0 && bigYLayout.yDomain[1] >= 5, "Large Y array layout failed");

  // Global Y layout: empty, all-NaN, normal, tiny span, high-offset, fuzz invariants (CHART-13)
  const emptyY = computeGlobalLinearYAxisLayout([]);
  assert(emptyY.yDomain[0] === 0 && emptyY.yDomain[1] === 1 && emptyY.yTicks === undefined, "Expected default Y layout for empty series");

  const nanY = computeGlobalLinearYAxisLayout([{ actualY: [NaN, Infinity, -Infinity], lc: NaN, ld: NaN }]);
  assert(nanY.yDomain[0] === 0 && nanY.yDomain[1] === 1 && nanY.yTicks === undefined, "Expected default Y layout for all-NaN");

  const validY = computeGlobalLinearYAxisLayout([
    { actualY: [0.08, 0.5, 2.1, 4.9], lc: 0.12, ld: 0.18 },
  ]);
  assert(validY.yDomain[0] === 0 && validY.yDomain[1] >= 5, "Expected padded global linear Y domain");
  assert(validY.yMajorTicks.length >= 2, "Expected major Y ticks");
  assert(
    validY.yMajorTicks[0] === validY.yDomain[0] && validY.yMajorTicks[validY.yMajorTicks.length - 1] === validY.yDomain[1],
    "Expected yDomain bounds to match outer yMajorTicks"
  );

  // Tiny span < 1e-9 must NOT be inflated 40x
  const tinyY = computeGlobalLinearYAxisLayout([
    { actualY: [0, 2e-12, 5e-12, 1e-11], lc: 1e-12, ld: 1.5e-12 },
  ]);
  assert(tinyY.yDomain[1] <= 2e-11, `Tiny Y span inflated excessively: ${JSON.stringify(tinyY.yDomain)}`);
  assertStrictlyAscending(tinyY.yMajorTicks, "tinyY.yMajorTicks");

  // High-offset narrow Y span
  const offsetY = computeGlobalLinearYAxisLayout([
    { actualY: [10000, 10000.1, 10000.3, 10000.5], lc: 10000.05, ld: 10000.08 },
  ]);
  assertStrictlyAscending(offsetY.yMajorTicks, "offsetY.yMajorTicks");
  assert(offsetY.yMajorTicks.length >= 4, `Expected distinct high-offset Y ticks, got ${JSON.stringify(offsetY.yMajorTicks)}`);
  assert(offsetY.yDomain[0] === offsetY.yMajorTicks[0] && offsetY.yDomain[1] === offsetY.yMajorTicks[offsetY.yMajorTicks.length - 1], "High-offset yDomain mismatch");

  // 200-case fuzz on computeGlobalLinearYAxisLayout
  const rand = mulberry32(99112233);
  for (let i = 0; i < 200; i++) {
    const exp = -14 + rand() * 26;
    const scale = Math.pow(10, exp);
    const offset = (rand() - 0.5) * 10 * scale;
    const vals = [offset, offset + rand() * scale, offset + (0.5 + rand()) * scale];
    const lc = offset + rand() * 0.2 * scale;
    const ld = offset + rand() * 0.4 * scale;
    const minVal = Math.min(...vals, lc, ld);
    const maxVal = Math.max(...vals, lc, ld);
    const yLayout = computeGlobalLinearYAxisLayout([{ actualY: vals, lc, ld }]);

    assert(yLayout.yMajorTicks.length >= 2, `Y fuzz #${i}: < 2 major ticks`);
    assertStrictlyAscending(yLayout.yMajorTicks, `Y fuzz #${i} major`);
    assert(yLayout.yTicks !== undefined, `Y fuzz #${i}: undefined yTicks`);
    assertStrictlyAscending(yLayout.yTicks!, `Y fuzz #${i} all`);
    assert(yLayout.yDomain[0] === yLayout.yMajorTicks[0], `Y fuzz #${i}: yDomain[0] !== yMajorTicks[0]`);
    assert(
      yLayout.yDomain[1] === yLayout.yMajorTicks[yLayout.yMajorTicks.length - 1],
      `Y fuzz #${i}: yDomain[1] !== yMajorTicks.at(-1)`
    );
    assert(yLayout.yDomain[0] <= minVal && yLayout.yDomain[1] >= maxVal, `Y fuzz #${i}: data clipped outside yDomain`);
    const tickSet = new Set(yLayout.yTicks!);
    for (const m of yLayout.yMajorTicks) {
      assert(tickSet.has(m), `Y fuzz #${i}: majorTick ${m} missing from yTicks`);
    }
  }

  console.log("✓ testLodBadgeTiersAndGlobalAxisLayouts passed!");
}

testRelativeComparisonHelpers();
testComputeNiceTicks();
testPixelToDataX();
testPixelToDataY();
testComputePannedDomain();
testResolveDragZoomDomain();
testEaseOutCubic();
testInterpolateDomain();
testComputeZoomedXTicksAndBreakSegments();
testLodBadgeTiersAndGlobalAxisLayouts();

console.log("All selective zoom, pan, and layout unit tests completed successfully!");
