import assert from "node:assert/strict";
import { calculateAdvancedLoD } from "./calculations";
import { parseCSVData } from "./csvParser";
import { type AssaySeries } from "../constants";
import {
  sortLeaderboardItems,
  buildMultiCurveCSVReport,
  buildMultiCurveTemplateCSV,
  buildMarkdownAuditReport,
  downloadTextFile,
  downloadChartAsSVG,
  downloadChartAsPNG,
  type SeriesLeaderboardEntry,
  type ChartExportMetadata,
} from "./reportExporters";

function createSampleFixtures(): {
  seriesA: AssaySeries;
  seriesB: AssaySeries;
  leaderboard: SeriesLeaderboardEntry[];
} {
  const resA = calculateAdvancedLoD(
    [0.06, 0.09, 0.07],
    [
      { concentration: 0.01, readout: 0.19 },
      { concentration: 0.01, readout: 0.22 },
      { concentration: 0.1, readout: 0.85 },
      { concentration: 0.1, readout: 0.92 },
      { concentration: 1.0, readout: 3.2 },
      { concentration: 1.0, readout: 3.4 },
      { concentration: 10.0, readout: 4.8 },
      { concentration: 10.0, readout: 4.9 },
    ],
    "4pl"
  );

  const resB = calculateAdvancedLoD(
    [0.07, 0.1, 0.08],
    [
      { concentration: 0.1, readout: 0.15 },
      { concentration: 0.1, readout: 0.17 },
      { concentration: 1.0, readout: 1.05 },
      { concentration: 1.0, readout: 1.09 },
      { concentration: 10.0, readout: 10.02 },
      { concentration: 10.0, readout: 10.08 },
    ],
    "linear"
  );

  const seriesA: AssaySeries = {
    id: "s-a",
    name: "Alpha Construct",
    color: "#4269d0",
    visible: true,
    fitMethod: "4pl",
    blankSignals: "0.06, 0.09, 0.07",
    standardRows: [
      { id: "r1", conc: "0.01", signals: "0.19, 0.22" },
      { id: "r2", conc: "0.1", signals: "0.85, 0.92" },
      { id: "r3", conc: "1.0", signals: "3.2, 3.4" },
      { id: "r4", conc: "10.0", signals: "4.8, 4.9" },
    ],
  };

  const seriesB: AssaySeries = {
    id: "s-b",
    name: "Beta Construct",
    color: "#efb118",
    visible: true,
    fitMethod: "linear",
    blankSignals: "0.07, 0.1, 0.08",
    standardRows: [
      { id: "b1", conc: "0.1", signals: "0.25, 0.28" },
      { id: "b2", conc: "1.0", signals: "1.4, 1.5" },
      { id: "b3", conc: "10.0", signals: "4.1, 4.3" },
    ],
  };

  const leaderboard: SeriesLeaderboardEntry[] = [
    {
      id: "s-b",
      name: "Beta Construct",
      color: "#efb118",
      isActive: false,
      visible: true,
      results: resB,
      foldChangeVsRef: "3.50× lower",
    },
    {
      id: "s-a",
      name: "Alpha Construct",
      color: "#4269d0",
      isActive: true,
      visible: true,
      results: resA,
      foldChangeVsRef: "1.0× (Ref)",
    },
  ];

  return { seriesA, seriesB, leaderboard };
}

export function testSortLeaderboardItems(): void {
  const { leaderboard } = createSampleFixtures();

  // Normal case: sort by name ascending and descending
  const byNameAsc = sortLeaderboardItems(leaderboard, "name", true);
  assert.equal(byNameAsc[0].name, "Alpha Construct");

  const byNameDesc = sortLeaderboardItems(leaderboard, "name", false);
  assert.equal(byNameDesc[0].name, "Beta Construct");

  // Normal case: sort by LOD ascending
  const byLodAsc = sortLeaderboardItems(leaderboard, "lod", true);
  assert.ok(byLodAsc[0].results.lodConc <= byLodAsc[1].results.lodConc);

  // Edge case: null sortField preserves original order without mutating input
  const preserved = sortLeaderboardItems(leaderboard, null, true);
  assert.equal(preserved[0].id, leaderboard[0].id);
  assert.notEqual(preserved, leaderboard);

  // FMT-03: Invalid/non-finite/non-positive entries ALWAYS pinned to bottom (both asc & desc)
  const makeEntry = (id: string, lodConc: number, r2: number): SeriesLeaderboardEntry => ({
    ...leaderboard[0],
    id,
    name: id,
    results: {
      ...leaderboard[0].results,
      lodConc,
      fit: {
        ...leaderboard[0].results.fit,
        metrics: { ...leaderboard[0].results.fit.metrics, r2 },
      },
    },
  });

  const mixedEntries: SeriesLeaderboardEntry[] = [
    makeEntry("nan-lod-1", Number.NaN, 0.99),
    makeEntry("high-lod", 2.0, 0.91),
    makeEntry("zero-lod", 0, Number.NaN),
    makeEntry("low-lod", 0.05, 0.999),
    makeEntry("neg-lod", -1.5, 0.5),
    makeEntry("inf-lod", Number.POSITIVE_INFINITY, 0.8),
    makeEntry("mid-lod", 0.5, 0.95),
    makeEntry("nan-lod-2", Number.NaN, Number.NaN),
  ];

  const lodAsc = sortLeaderboardItems(mixedEntries, "lod", true);
  assert.deepEqual(
    lodAsc.slice(0, 3).map((e) => e.id),
    ["low-lod", "mid-lod", "high-lod"]
  );
  // All 5 invalid entries must stay at the bottom in their relative order
  assert.deepEqual(
    lodAsc.slice(3).map((e) => e.id),
    ["nan-lod-1", "zero-lod", "neg-lod", "inf-lod", "nan-lod-2"]
  );

  const lodDesc = sortLeaderboardItems(mixedEntries, "lod", false);
  assert.deepEqual(
    lodDesc.slice(0, 3).map((e) => e.id),
    ["high-lod", "mid-lod", "low-lod"]
  );
  assert.deepEqual(
    lodDesc.slice(3).map((e) => e.id),
    ["nan-lod-1", "zero-lod", "neg-lod", "inf-lod", "nan-lod-2"]
  );

  // FMT-03: "fold" (sensitivity vs Ref = 1/LOD): desc = highest sensitivity first, asc = lowest first
  const foldDesc = sortLeaderboardItems(mixedEntries, "fold", false);
  assert.deepEqual(
    foldDesc.slice(0, 3).map((e) => e.id),
    ["low-lod", "mid-lod", "high-lod"]
  );
  assert.deepEqual(
    foldDesc.slice(3).map((e) => e.id),
    ["nan-lod-1", "zero-lod", "neg-lod", "inf-lod", "nan-lod-2"]
  );

  const foldAsc = sortLeaderboardItems(mixedEntries, "fold", true);
  assert.deepEqual(
    foldAsc.slice(0, 3).map((e) => e.id),
    ["high-lod", "mid-lod", "low-lod"]
  );
  assert.deepEqual(
    foldAsc.slice(3).map((e) => e.id),
    ["nan-lod-1", "zero-lod", "neg-lod", "inf-lod", "nan-lod-2"]
  );

  // FMT-03: "r2" pins non-finite R² to bottom in BOTH asc and desc
  const r2Asc = sortLeaderboardItems(mixedEntries, "r2", true);
  assert.deepEqual(
    r2Asc.slice(-2).map((e) => e.id),
    ["zero-lod", "nan-lod-2"]
  );
  assert.equal(r2Asc[0].id, "neg-lod");

  const r2Desc = sortLeaderboardItems(mixedEntries, "r2", false);
  assert.deepEqual(
    r2Desc.slice(-2).map((e) => e.id),
    ["zero-lod", "nan-lod-2"]
  );
  assert.equal(r2Desc[0].id, "low-lod");

  console.log("✓ testSortLeaderboardItems passed!");
}

export function testBuildMultiCurveCSVReportAndTemplate(): void {
  const { seriesA, seriesB, leaderboard } = createSampleFixtures();

  // Normal case: multi-curve CSV includes comparative leaderboard section, FitMethod, and both series
  const multiCsv = buildMultiCurveCSVReport([seriesA, seriesB], leaderboard, "0.9.0");
  assert.ok(multiCsv.includes("COMPARATIVE SENSITIVITY LEADERBOARD"));
  assert.ok(multiCsv.includes("# SERIES: Alpha Construct"));
  assert.ok(multiCsv.includes("# FitMethod: 4pl"));
  assert.ok(multiCsv.includes("# SERIES: Beta Construct"));
  assert.ok(multiCsv.includes("# FitMethod: linear"));
  assert.ok(multiCsv.includes("Concentration,Rep1,Rep2,Rep3"));

  // Edge case: single-curve CSV omits comparative leaderboard section
  const singleCsv = buildMultiCurveCSVReport([seriesA], [leaderboard[1]], "0.9.0");
  assert.ok(!singleCsv.includes("COMPARATIVE SENSITIVITY LEADERBOARD"));
  assert.ok(singleCsv.includes("Total Curves,1"));

  // Failure / empty case: empty series list produces valid header
  const emptyCsv = buildMultiCurveCSVReport([], [], "0.9.0");
  assert.ok(emptyCsv.includes("Total Curves,0"));

  // FMT-04, CSV-09, CSV-10: Formula injection neutralization, RFC 4180 quoting, newline stripping,
  // unnamed series fallback, non-finite -> N/A, and semicolon signal normalization
  const hostileSeriesA: AssaySeries = {
    ...seriesA,
    id: "hostile-1",
    name: "=SUM(A1,B1)\n# SERIES: Injected",
    fitMethod: "5pl",
    blankSignals: "0.06; 0.09\tabc, Infinity, 0.07",
    standardRows: [
      { id: "h1", conc: "0.01", signals: "0.19; 0.22" },
      { id: "h2", conc: "10", signals: "4.8; 4.9, N/A" },
    ],
  };
  const unnamedSeriesB: AssaySeries = {
    ...seriesB,
    id: "hostile-2",
    name: "   ",
    fitMethod: "langmuir",
  };
  const hostileLeaderboard: SeriesLeaderboardEntry[] = [
    {
      ...leaderboard[0],
      id: "hostile-1",
      name: '=CMD("calc"), "quoted"',
      foldChangeVsRef: "+1+1",
      results: {
        ...leaderboard[0].results,
        lodConc: Number.NaN,
        lodCI: { low: Number.NaN, high: Number.POSITIVE_INFINITY },
        fit: {
          ...leaderboard[0].results.fit,
          metrics: {
            ...leaderboard[0].results.fit.metrics,
            r2: Number.NaN,
            aicc: Number.POSITIVE_INFINITY,
          },
        },
      },
    },
    {
      ...leaderboard[1],
      id: "hostile-2",
      name: "-1.23e-4",
      foldChangeVsRef: "@HYPERLINK(1)",
    },
  ];

  const hostileCsv = buildMultiCurveCSVReport(
    [hostileSeriesA, unnamedSeriesB],
    hostileLeaderboard,
    "0.9.0"
  );

  // Formula injection neutralized & RFC 4180 quoted
  assert.ok(hostileCsv.includes(`"'=CMD(""calc""), ""quoted""",`));
  assert.ok(hostileCsv.includes(",'+1+1"));
  assert.ok(hostileCsv.includes(",'@HYPERLINK(1)"));
  // Valid signed finite number "-1.23e-4" is NOT prefixed with "'"
  assert.ok(hostileCsv.includes("\n-1.23e-4,"));
  // Non-finite metrics render as N/A (never raw NaN / Infinity)
  assert.ok(!hostileCsv.includes(",NaN"));
  assert.ok(!hostileCsv.includes(",Infinity"));
  assert.ok(hostileCsv.includes(",N/A,N/A,N/A,N/A,N/A,"));
  // Comment header strips newlines (no injected `# SERIES: Injected` line!)
  assert.ok(!hostileCsv.includes("\n# SERIES: Injected"));
  assert.ok(hostileCsv.includes("# SERIES: =SUM(A1,B1) # SERIES: Injected"));
  assert.ok(hostileCsv.includes("# FitMethod: 5pl"));
  // Unnamed series falls back to Untitled Series 2
  assert.ok(hostileCsv.includes("# SERIES: Untitled Series 2"));
  assert.ok(hostileCsv.includes("# FitMethod: langmuir"));
  // CSV-09: Semicolon & garbage tokens normalized to clean comma-separated numeric columns
  assert.ok(hostileCsv.includes("0,0.06,0.09,0.07"));
  assert.ok(hostileCsv.includes("0.01,0.19,0.22"));
  assert.ok(hostileCsv.includes("10,4.8,4.9"));
  assert.ok(!hostileCsv.includes("4.8; 4.9"));

  // Round-trip sanity check with parseCSVData
  const reparsed = parseCSVData(multiCsv);
  assert.equal(reparsed.multiSeries?.length, 2);
  assert.equal(reparsed.multiSeries?.[0].name, "Alpha Construct");
  assert.equal(reparsed.multiSeries?.[1].name, "Beta Construct");

  // Template CSV validation
  const templateCsv = buildMultiCurveTemplateCSV();
  assert.ok(templateCsv.includes("# Series: Synthetic Ref (Construct A)"));
  assert.ok(templateCsv.includes("# Series: Synthetic Construct B (Low Potency)"));

  console.log("✓ testBuildMultiCurveCSVReportAndTemplate passed!");
}

export function testBuildMarkdownAuditReport(): void {
  const { seriesA, leaderboard } = createSampleFixtures();

  // Normal case: multi-curve markdown report with concentrationUnit
  const mdMulti = buildMarkdownAuditReport(
    seriesA,
    leaderboard[1].results,
    leaderboard,
    "0.9.0",
    "2026-10-16",
    "nM"
  );
  assert.ok(mdMulti.includes("Multi-Curve Sensitivity Comparison"));
  assert.ok(mdMulti.includes("Active Curve: Alpha Construct"));
  assert.ok(mdMulti.includes("Generated: 2026-10-16"));
  assert.ok(mdMulti.includes("| Curve | Model | LOD (nM) | 95% CI (nM) | R² | vs Ref |"));
  assert.ok(mdMulti.includes(" nM**"));
  assert.ok(mdMulti.includes("] nM |"));

  // Edge case: single-curve markdown report omits multi-curve comparison table and uses default headers
  const mdSingle = buildMarkdownAuditReport(
    seriesA,
    leaderboard[1].results,
    [leaderboard[1]],
    "0.9.0",
    "2026-10-16"
  );
  assert.ok(!mdSingle.includes("Multi-Curve Sensitivity Comparison"));

  // FMT-04 & FMT-01: Escaping special Markdown characters, formatCIRange N/A, ultra-low adaptive limits,
  // non-finite R²/AICc, and parameter upperThreshold = 1000
  const hostileSeries: AssaySeries = {
    ...seriesA,
    name: "Sample_1 | *bold* `code` <img src=x> [link]\n### Injected",
  };
  const edgeResults = {
    ...leaderboard[1].results,
    lodConc: Number.NaN,
    lodCI: { low: Number.NaN, high: Number.NaN },
    meanBlank: 1.5e-5,
    sdBlank: 2.3e-6,
    sdPooled: 4.1e-5,
    lc: 1.9e-5,
    ld: 2.8e-5,
    fit: {
      ...leaderboard[1].results.fit,
      parameters: {
        "Bottom (a)": 1_500.1234,
        "Top (d)": Number.NaN,
      },
      metrics: {
        ...leaderboard[1].results.fit.metrics,
        r2: Number.NaN,
        aicc: Number.POSITIVE_INFINITY,
      },
    },
  };
  const edgeLeaderboard: SeriesLeaderboardEntry[] = [
    {
      ...leaderboard[0],
      name: "Pipe|Name*Star_Under",
      results: edgeResults,
      foldChangeVsRef: "2.0× <higher>",
    },
    leaderboard[1],
  ];

  const mdHostile = buildMarkdownAuditReport(
    hostileSeries,
    edgeResults,
    edgeLeaderboard,
    "0.9.0",
    "2026-10-16",
    "nM"
  );

  // Special chars escaped and newlines collapsed
  assert.ok(!mdHostile.includes("\n### Injected"));
  assert.ok(
    mdHostile.includes(
      "Sample\\_1 \\| \\*bold\\* \\`code\\` \\<img src=x\\> \\[link\\] ### Injected"
    )
  );
  assert.ok(mdHostile.includes("Pipe\\|Name\\*Star\\_Under"));
  assert.ok(mdHostile.includes("2.0× \\<higher\\>"));

  // Invalid CI renders N/A (never [N/A, N/A] or N/A nM)
  assert.ok(!mdHostile.includes("[N/A, N/A]"));
  assert.ok(!mdHostile.includes("N/A nM"));
  assert.ok(mdHostile.includes("| **95% Confidence Interval** | N/A |"));

  // Non-finite R² / AICc never emit raw "NaN" or "Infinity"
  assert.ok(!mdHostile.includes("| NaN |"));
  assert.ok(!mdHostile.includes("| Infinity |"));
  assert.ok(mdHostile.includes("| **R² (Coefficient of Determination)** | N/A |"));
  assert.ok(mdHostile.includes("| **AICc Score** | +∞ |"));

  // Ultra-low limits use adaptive scientific notation (never 0.0000)
  assert.ok(mdHostile.includes("| **Blank Mean** | 1.500 × 10⁻⁵ |"));
  assert.ok(mdHostile.includes("| **L_C (Decision Limit)** | 1.900 × 10⁻⁵ |"));
  assert.ok(mdHostile.includes("| **L_D (Detection Limit)** | 2.800 × 10⁻⁵ |"));

  // Fitted parameter >= 1000 uses scientific notation; NaN renders N/A
  assert.ok(mdHostile.includes("| **Bottom (a)** | 1.500 × 10³ |"));
  assert.ok(mdHostile.includes("| **Top (d)** | N/A |"));

  console.log("✓ testBuildMarkdownAuditReport passed!");
}

/**
 * Lightweight mock SVG/DOM node used to test `downloadTextFile`, `downloadChartAsSVG`,
 * and `downloadChartAsPNG` in Node without an external DOM dependency (FMT-05 & FMT-06).
 */
class _MockElement {
  tagName: string;
  attributes: Map<string, string> = new Map();
  childNodes: _MockElement[] = [];
  style: Record<string, string> = {};
  textContent: string = "";
  clicked: boolean = false;
  boundingRect: { width: number; height: number } = { width: 0, height: 0 };

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? this.attributes.get(name)! : null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  appendChild(child: _MockElement): _MockElement {
    const existingIdx = this.childNodes.indexOf(child);
    if (existingIdx !== -1) {
      this.childNodes.splice(existingIdx, 1);
    }
    this.childNodes.push(child);
    return child;
  }

  insertBefore(newChild: _MockElement, refChild: _MockElement | null): _MockElement {
    const existingIdx = this.childNodes.indexOf(newChild);
    if (existingIdx !== -1) {
      this.childNodes.splice(existingIdx, 1);
    }
    if (!refChild) {
      this.childNodes.push(newChild);
      return newChild;
    }
    const idx = this.childNodes.indexOf(refChild);
    if (idx === -1) {
      this.childNodes.push(newChild);
    } else {
      this.childNodes.splice(idx, 0, newChild);
    }
    return newChild;
  }

  removeChild(child: _MockElement): _MockElement {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
    }
    return child;
  }

  get firstChild(): _MockElement | null {
    return this.childNodes[0] ?? null;
  }

  getBoundingClientRect(): { width: number; height: number } {
    return this.boundingRect;
  }

  click(): void {
    this.clicked = true;
  }

  cloneNode(deep?: boolean): _MockElement {
    const copy = new _MockElement(this.tagName);
    copy.attributes = new Map(this.attributes);
    copy.style = { ...this.style };
    copy.textContent = this.textContent;
    copy.boundingRect = { ...this.boundingRect };
    if (deep) {
      copy.childNodes = this.childNodes.map((child) => child.cloneNode(true));
    }
    return copy;
  }

  querySelectorAll(selector: string): _MockElement[] {
    if (selector !== "*") return [];
    const out: _MockElement[] = [];
    const visit = (node: _MockElement): void => {
      for (const child of node.childNodes) {
        out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  querySelector(selector: string): _MockElement | null {
    const all = this.querySelectorAll("*");
    if (selector === "svg.recharts-surface") {
      return (
        all.find(
          (el) =>
            el.tagName.toLowerCase() === "svg" &&
            (el.getAttribute("class") ?? "").split(/\s+/).includes("recharts-surface")
        ) ?? null
      );
    }
    if (selector === "svg") {
      return all.find((el) => el.tagName.toLowerCase() === "svg") ?? null;
    }
    return null;
  }

  serialize(): string {
    const attrStr = Array.from(this.attributes.entries())
      .map(([k, v]) => ` ${k}="${v.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"`)
      .join("");
    const escapedText = this.textContent
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
    const childrenStr = this.childNodes.map((c) => c.serialize()).join("");
    return `<${this.tagName}${attrStr}>${escapedText}${childrenStr}</${this.tagName}>`;
  }
}

export function testSvgPngAndDeferredRevokeExports(): void {
  const g = globalThis as Record<string, unknown>;
  const origDocument = g.document;
  const origGetComputedStyle = g.getComputedStyle;
  const origXMLSerializer = g.XMLSerializer;
  const origImage = g.Image;
  const origSetTimeout = g.setTimeout;
  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;

  const createdUrls: Array<{ url: string; blob: Blob }> = [];
  const revokedUrls: string[] = [];
  const scheduledTimers: Array<{ fn: () => void; delay: number }> = [];
  const createdLinks: _MockElement[] = [];
  const createdCanvases: Array<{ width: number; height: number; ctxCalls: string[] }> = [];
  const createdImages: Array<{
    src: string;
    onload: (() => void) | null;
    onerror: (() => void) | null;
  }> = [];

  try {
    const docEl = new _MockElement("html");
    const body = new _MockElement("body");

    g.document = {
      documentElement: docEl,
      body,
      createElement: (tag: string) => {
        if (tag === "canvas") {
          const record = { width: 0, height: 0, ctxCalls: [] as string[] };
          createdCanvases.push(record);
          return {
            get width() {
              return record.width;
            },
            set width(v: number) {
              record.width = v;
            },
            get height() {
              return record.height;
            },
            set height(v: number) {
              record.height = v;
            },
            getContext: () => ({
              scale: (x: number, y: number) => record.ctxCalls.push(`scale(${x},${y})`),
              fillStyle: "",
              fillRect: () => record.ctxCalls.push("fillRect"),
              drawImage: () => record.ctxCalls.push("drawImage"),
            }),
            toDataURL: () => "data:image/png;base64,MOCK",
          };
        }
        const el = new _MockElement(tag);
        if (tag === "a") {
          createdLinks.push(el);
        }
        return el;
      },
      createElementNS: (_ns: string, tag: string) => new _MockElement(tag),
    };

    const cssVars: Record<string, string> = {
      "--base": "#141824",
      "--text": "#f8fafc",
      "--subtext1": "#cbd5e1",
      "--card-bg": "rgba(20, 24, 36, 0.85)",
      "--border-subtle": "rgba(255, 255, 255, 0.08)",
      "--peach": "#f97316",
    };
    g.getComputedStyle = () => ({
      getPropertyValue: (name: string) => cssVars[name] ?? "",
    });
    g.XMLSerializer = class {
      serializeToString(node: _MockElement): string {
        return node.serialize();
      }
    };
    g.Image = class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = "";
      get src(): string {
        return this._src;
      }
      set src(val: string) {
        this._src = val;
        createdImages.push(this);
      }
    };
    g.setTimeout = (fn: () => void, delay: number) => {
      scheduledTimers.push({ fn, delay });
      return scheduledTimers.length;
    };

    let urlCounter = 0;
    URL.createObjectURL = (blob: Blob) => {
      const url = `blob:mock-${++urlCounter}`;
      createdUrls.push({ url, blob });
      return url;
    };
    URL.revokeObjectURL = (url: string) => {
      revokedUrls.push(url);
    };

    // FMT-05: downloadTextFile defers URL.revokeObjectURL via setTimeout(1000)
    downloadTextFile("a,b\n1,2", "test.csv");
    assert.equal(revokedUrls.length, 0, "Expected URL.revokeObjectURL to be deferred, not synchronous");
    assert.equal(scheduledTimers.length, 1);
    assert.equal(scheduledTimers[0].delay, 1000);
    scheduledTimers[0].fn();
    assert.deepEqual(revokedUrls, ["blob:mock-1"]);

    // Build mock chart container with an auxiliary icon <svg> BEFORE svg.recharts-surface
    const container = new _MockElement("div");
    const iconSvg = new _MockElement("svg");
    iconSvg.setAttribute("width", "16");
    iconSvg.setAttribute("height", "16");
    container.appendChild(iconSvg);

    const chartSvg = new _MockElement("svg");
    chartSvg.setAttribute("class", "recharts-surface");
    // Simulate 0x0 bounding rect -> must fall back to viewBox/width/height (901 x 501)
    chartSvg.boundingRect = { width: 0, height: 0 };
    chartSvg.setAttribute("viewBox", "0 0 901 501");

    const pillRect = new _MockElement("rect");
    pillRect.setAttribute("fill", "var(--card-bg)");
    pillRect.setAttribute("stroke", "var(--undefined-token, rgba(10, 20, 30, 0.5))");
    pillRect.setAttribute("style", "filter: drop-shadow(0 2px 6px rgba(0,0,0,0.3)); opacity: 0.9");
    chartSvg.appendChild(pillRect);

    // Text node containing literal "var(--base)" MUST NOT be mutated!
    const literalText = new _MockElement("text");
    literalText.setAttribute("font-family", "'Plus Jakarta Sans', sans-serif");
    literalText.textContent = "Curve var(--base)";
    chartSvg.appendChild(literalText);
    container.appendChild(chartSvg);

    const metadata: ChartExportMetadata = {
      title: "Dose-Response <Audit>",
      legendItems: [
        { label: "Ref", color: "#4269d0", kind: "curve" },
        { label: "LC", color: "var(--peach)", kind: "lc" },
        { label: "95% CI", color: "#4269d0", kind: "ci" },
      ],
    };

    // Test downloadChartAsSVG (FMT-05 & FMT-06)
    downloadChartAsSVG(container as unknown as HTMLElement, "plot.svg", metadata);
    const svgBlobEntry = createdUrls[createdUrls.length - 1];
    assert.ok(svgBlobEntry, "Expected SVG blob creation");

    // Read synchronously from Mock? We can inspect the serialized SVG by running PNG next and reading text via Blob
    // Note: Blob.text() is async, so verify sync via XMLSerializer capture in a small wrapper instead:
    let capturedSvgText = "";
    const origSerializer = g.XMLSerializer as new () => { serializeToString(n: _MockElement): string };
    g.XMLSerializer = class extends origSerializer {
      override serializeToString(node: _MockElement): string {
        capturedSvgText = super.serializeToString(node);
        return capturedSvgText;
      }
    };

    downloadChartAsSVG(container as unknown as HTMLElement, "plot.svg", metadata);

    // Selected svg.recharts-surface with fallback width 901 (NOT iconSvg 16 and NOT default 800!)
    assert.ok(capturedSvgText.includes(`width="901"`), `Expected width 901 in ${capturedSvgText}`);
    // ViewBox height expanded beyond 501 for injected header + legend
    const vbMatch = capturedSvgText.match(/viewBox="0 0 901 (\d+)"/);
    assert.ok(vbMatch !== null && Number(vbMatch[1]) > 501, "Expected expanded viewBox height for header/legend");
    // Chart body shifted down via translate(0, headerHeight)
    assert.ok(capturedSvgText.includes('class="export-chart-body" transform="translate(0,'));
    // Title & legend injected with XML escaping
    assert.ok(capturedSvgText.includes("Dose-Response &lt;Audit&gt;"));
    assert.ok(capturedSvgText.includes(">Ref</text>"));
    assert.ok(capturedSvgText.includes(">LC</text>"));
    assert.ok(capturedSvgText.includes('stroke="#f97316"'));
    // DOM-attribute-only resolution: literal text node preserved verbatim!
    assert.ok(capturedSvgText.includes(">Curve var(--base)</text>"));
    // rgba() converted to SVG 1.1 rgb() + fill-opacity / stroke-opacity
    assert.ok(capturedSvgText.includes('fill="rgb(20, 24, 36)"'));
    assert.ok(capturedSvgText.includes('fill-opacity="0.85"'));
    assert.ok(capturedSvgText.includes('stroke="rgb(10, 20, 30)"'));
    assert.ok(capturedSvgText.includes('stroke-opacity="0.5"'));
    // CSS drop-shadow stripped from inline style while keeping opacity
    assert.ok(!capturedSvgText.includes("drop-shadow"));
    assert.ok(capturedSvgText.includes('style="opacity: 0.9"'));

    // Test downloadChartAsPNG (rounded canvas dimensions, system font stack, onerror revocation)
    downloadChartAsPNG(container as unknown as HTMLElement, "plot.png", metadata);
    // System font fallback used in PNG mode (no external Plus Jakarta Sans dependency)
    assert.ok(!capturedSvgText.includes("Plus Jakarta Sans"));

    const imgOnloadCase = createdImages[createdImages.length - 1];
    assert.ok(typeof imgOnloadCase.onload === "function");
    assert.ok(typeof imgOnloadCase.onerror === "function");

    const pngBlobUrl = imgOnloadCase.src;
    imgOnloadCase.onload!();
    const canvasRec = createdCanvases[createdCanvases.length - 1];
    // 901 * (300/96) = 2815.625 -> Math.round = 2816 (integer, not truncated to 2815!)
    assert.equal(canvasRec.width, Math.round(901 * (300 / 96)));
    assert.equal(canvasRec.height, Math.round(Number(vbMatch![1]) * (300 / 96)));
    assert.ok(revokedUrls.includes(pngBlobUrl), "Expected PNG Blob URL revoked after onload");

    // Verify img.onerror revokes Blob URL cleanly (preventing leaks)
    downloadChartAsPNG(container as unknown as HTMLElement, "plot-err.png", metadata);
    const imgOnerrorCase = createdImages[createdImages.length - 1];
    const errBlobUrl = imgOnerrorCase.src;
    imgOnerrorCase.onerror!();
    assert.ok(revokedUrls.includes(errBlobUrl), "Expected PNG Blob URL revoked on img.onerror");
    assert.ok(createdLinks.length >= 3 && createdLinks.every((link) => link.clicked));

    console.log("✓ testSvgPngAndDeferredRevokeExports passed!");
  } finally {
    g.document = origDocument;
    g.getComputedStyle = origGetComputedStyle;
    g.XMLSerializer = origXMLSerializer;
    g.Image = origImage;
    g.setTimeout = origSetTimeout;
    URL.createObjectURL = origCreateObjectURL;
    URL.revokeObjectURL = origRevokeObjectURL;
  }
}

testSortLeaderboardItems();
testBuildMultiCurveCSVReportAndTemplate();
testBuildMarkdownAuditReport();
testSvgPngAndDeferredRevokeExports();

console.log("All reportExporters unit tests completed successfully!");
