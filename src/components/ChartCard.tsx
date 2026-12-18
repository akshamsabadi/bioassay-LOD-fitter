import React, { useRef, useState, useMemo, useEffect, useCallback } from "react";
import {
  Scatter,
  XAxis,
  YAxis,
  CartesianGrid,
  ResponsiveContainer,
  Line,
  ComposedChart,
  ReferenceLine,
  ReferenceArea,
  Area,
  Tooltip,
  usePlotArea,
} from "recharts";
import { type AdvancedLoDResult } from "../utils/calculations";
import { formatAdaptiveNumber, formatScientificUnicode } from "../utils/formatters";
import { APP_VERSION } from "../constants";
import {
  areLinearValuesClose,
  areLogValuesClose,
  computeNiceTicks,
  easeOutCubic,
  interpolateDomain,
  computePannedDomain,
  resolveDragZoomDomain,
  computeZoomedXTicks,
  computeAxisBreakSegments,
  computeLodBadgeTiers,
  type PlotArea,
} from "../utils/zoom";
import {
  downloadChartAsSVG,
  downloadChartAsPNG,
  type ChartExportLegendItem,
  type ChartExportMetadata,
} from "../utils/reportExporters";

export type { PlotArea };

/** Default fallback chart container width in pixels prior to ResizeObserver measurement. */
const _DEFAULT_CHART_WIDTH_PX = 700;

/** Default fallback chart container height in pixels prior to ResizeObserver measurement. */
const _DEFAULT_CHART_HEIGHT_PX = 500;

/** Left margin configured on the Recharts `ComposedChart`. */
const _CHART_MARGIN_LEFT_PX = 28;

/** Explicit Y-axis width (in pixels) providing clearance between wide scientific ticks and the rotated Y-axis title. */
const _Y_AXIS_WIDTH_PX = 72;

/** Fallback left X coordinate of the plot area when SVG clipRect is unavailable (`margin.left + yAxisWidth`). */
const _FALLBACK_PLOT_LEFT_PX = _CHART_MARGIN_LEFT_PX + _Y_AXIS_WIDTH_PX;

/** Fallback top Y coordinate of the plot area when SVG clipRect is unavailable. */
const _FALLBACK_PLOT_TOP_PX = 24;

/** Fallback right margin subtracted from container width when estimating plot area. */
const _FALLBACK_PLOT_RIGHT_MARGIN_PX = 35;

/** Fallback bottom margin subtracted from container height when estimating plot area. */
const _FALLBACK_PLOT_BOTTOM_MARGIN_PX = 65;

/** Minimum fallback plot area width/height in pixels. */
const _MIN_PLOT_DIMENSION_PX = 10;

/** Default decade span fallback when active X domain bounds are non-positive. */
const _DEFAULT_VISIBLE_DECADES = 4;

/** Number of log-spaced interpolation steps across the left (blank-segment) zoomed curve. */
const _ZOOM_LEFT_GRID_STEPS = 25;

/** Number of log-spaced interpolation steps when rendering zoomed fitted curves. */
const _ZOOM_CURVE_GRID_STEPS = 120;

/** Duration (in milliseconds) of the cubic ease-out zoom transition animation. */
const _ZOOM_ANIMATION_DURATION_MS = 240;

/** Fallback delay (in milliseconds) to clear `wasPanningRef` if the browser does not emit `contextmenu`. */
const _PAN_CONTEXT_SUPPRESS_TIMEOUT_MS = 150;

/** Pixel tolerance around the plot boundary for initiating mouse drag/pan gestures. */
const _PLOT_HIT_PADDING_PX = 4;

/** Minimum pointer displacement (in pixels) before a left-click drag starts a zoom box. */
const _DRAG_START_THRESHOLD_PX = 5;

/** Height (in pixels) of the pill badge rendered at the top of each LOD reference line. */
const _LOD_PILL_HEIGHT_PX = 20;

/** Top offset (in pixels) of the LOD pill badge relative to the top of the plot area. */
const _LOD_PILL_TOP_OFFSET_PX = -12;

/** Minimum width or height (in pixels) required before rendering the visual drag-zoom box. */
const _MIN_ZOOM_BOX_RENDER_PX = 2;

/** Distance from the right edge of the chart frame (in pixels) at which the scatter tooltip flips left. */
const _SCATTER_TOOLTIP_RIGHT_FLIP_MARGIN_PX = 195;

/** Horizontal offset (in pixels) when the scatter point tooltip is flipped to the left of the cursor. */
const _SCATTER_TOOLTIP_LEFT_OFFSET_PX = 185;

/** Horizontal offset (in pixels) when the scatter point tooltip is placed to the right of the cursor. */
const _SCATTER_TOOLTIP_RIGHT_OFFSET_PX = 15;

/** Vertical upward offset (in pixels) for the scatter point tooltip relative to the data point. */
const _SCATTER_TOOLTIP_TOP_OFFSET_PX = 15;

/** Estimated width (in pixels) of `_ScatterPointTooltip` used for horizontal viewport clamping. */
const _SCATTER_TOOLTIP_EST_WIDTH_PX = 185;

/** Estimated height (in pixels) of `_ScatterPointTooltip` with a series header row. */
const _SCATTER_TOOLTIP_EST_HEIGHT_MULTI_PX = 96;

/** Estimated height (in pixels) of `_ScatterPointTooltip` without a series header row. */
const _SCATTER_TOOLTIP_EST_HEIGHT_SINGLE_PX = 72;

/** Minimum padding (in pixels) keeping `_ScatterPointTooltip` inside all four edges of the chart canvas. */
const _SCATTER_TOOLTIP_EDGE_PADDING_PX = 8;

/** Maximum character length for an LOD pill badge label before truncation with an ellipsis. */
const _MAX_LOD_LABEL_CHARS = 18;

/** Prefix character count preserved when truncating a long LOD pill badge label. */
const _TRUNCATED_LOD_LABEL_CHARS = 15;

/** Approximate width per character (in pixels) used to size the SVG LOD pill badge. */
const _LOD_LABEL_CHAR_WIDTH_PX = 6.4;

/** Horizontal padding (in pixels) added to the estimated text width of an LOD pill badge. */
const _LOD_PILL_HORIZONTAL_PADDING_PX = 16;

/** Minimum width (in pixels) of an SVG LOD pill badge. */
const _LOD_PILL_MIN_WIDTH_PX = 42;

/** Maximum width (in pixels) of an SVG LOD pill badge. */
const _LOD_PILL_MAX_WIDTH_PX = 136;

/** Horizontal margin (in pixels) keeping LOD pill badges inside the plot area bounds. */
const _LOD_PILL_EDGE_PADDING_PX = 6;

/** Recharts 3.8 `ZIndexLayer` z-index placing LOD pill badges above scatter dots (600). */
const _LOD_LABEL_Z_INDEX = 2000;

/** Recharts 3.8 `ZIndexLayer` z-index placing custom broken X-axis segments at the axis layer (500). */
const _CUSTOM_X_AXIS_Z_INDEX = 500;

/** Maximum visible decades at which minor X-axis ticks display numeric labels during deep zoom. */
const _ZOOMED_MINOR_LABEL_MAX_DECADES = 1.5;

/** Upper threshold for formatting zoomed minor X-axis tick labels in scientific notation. */
const _SCIENTIFIC_FORMAT_UPPER_BOUND = 1000;

/** Lower threshold for formatting zoomed minor X-axis tick labels in scientific notation. */
const _SCIENTIFIC_FORMAT_LOWER_BOUND = 0.01;

/** Upper threshold for formatting Y-axis tick labels in scientific notation. */
const _Y_AXIS_SCIENTIFIC_UPPER_BOUND = 10000;

/** Lower threshold for formatting Y-axis tick labels in scientific notation. */
const _Y_AXIS_SCIENTIFIC_LOWER_BOUND = 0.001;

/** Maximum decimal places rendered on dynamic linear/scientific Y-axis tick labels. */
const _MAX_Y_TICK_DECIMALS = 6;

/** Vertical baseline offset (in pixels) when placing an $L_C$ or $L_D$ label above its horizontal line. */
const _THRESHOLD_LABEL_ABOVE_OFFSET_PX = -4;

/** Vertical baseline offset (in pixels) when placing an $L_C$ or $L_D$ label below its horizontal line. */
const _THRESHOLD_LABEL_BELOW_OFFSET_PX = 10;

/** Minimum baseline separation (in pixels) enforced between $L_C$ and $L_D$ right-margin labels. */
const _MIN_THRESHOLD_LABEL_BASELINE_GAP_PX = 16;

/** Relative log10-decade tolerance for matching positive logarithmic ticks and break anchors. */
const _LOG_TICK_MATCH_TOL = 1e-6;

/** Relative log10-decade tolerance for detecting blank (`zeroX`) hover in `_CustomTooltip`. */
const _TOOLTIP_ZERO_MATCH_TOL = 1e-4;

/** Relative tolerance (fraction of active Y-span) for matching minor vs major Y-axis ticks. */
const _LINEAR_TICK_MATCH_TOL = 1e-6;

/** Relative log10/linear tolerance for checking domain equality prior to zoom animation. */
const _DOMAIN_REL_TOL = 1e-9;

/** Tolerance for detecting integer log10 exponents on major X-axis ticks. */
const _MAJOR_EXPONENT_EPSILON = 0.0001;

/**
 * Checks whether a `[breakStart, breakEnd]` axis-break pair defines a valid positive open interval.
 */
function _hasValidAxisBreak(breakStart: number, breakEnd: number): boolean {
  return (
    Number.isFinite(breakStart) &&
    Number.isFinite(breakEnd) &&
    breakStart > 0 &&
    breakEnd > breakStart
  );
}

/**
 * Checks whether a hovered scatter point record refers to the same replicate dot as `payload`.
 */
function _isSameScatterPoint(pt: HoveredPointData, payload: ChartScatterPoint): boolean {
  if (pt.pointId && payload.pointId) {
    return pt.pointId === payload.pointId;
  }
  if (
    pt.rowId !== undefined &&
    payload.rowId !== undefined &&
    pt.repIndex !== undefined &&
    payload.repIndex !== undefined
  ) {
    return (
      pt.rowId === payload.rowId &&
      pt.repIndex === payload.repIndex &&
      pt.seriesId === payload.seriesId
    );
  }
  return pt.id === payload.id && pt.seriesId === payload.seriesId;
}

/**
 * Computes a collision-free vertical baseline coordinate for right-margin $L_C$ / $L_D$ labels,
 * supporting both increasing (sandwich) and decreasing (competitive) assays.
 */
function _computeThresholdLabelY(
  viewBoxY: number,
  plotArea: PlotArea | undefined,
  placeAbove: boolean,
  ownValue: number | undefined,
  otherValue: number | undefined,
  otherVisible: boolean | undefined,
  yDomain: [number, number] | undefined
): number {
  let extraShift = 0;
  if (
    otherVisible &&
    ownValue !== undefined &&
    otherValue !== undefined &&
    Number.isFinite(ownValue) &&
    Number.isFinite(otherValue) &&
    yDomain &&
    Number.isFinite(yDomain[0]) &&
    Number.isFinite(yDomain[1]) &&
    yDomain[1] > yDomain[0] &&
    plotArea &&
    Number.isFinite(plotArea.height) &&
    plotArea.height > 0
  ) {
    const ySpan = yDomain[1] - yDomain[0];
    const lineGapPx = (Math.abs(ownValue - otherValue) / ySpan) * plotArea.height;
    const baseBaselineGap =
      lineGapPx + (_THRESHOLD_LABEL_BELOW_OFFSET_PX - _THRESHOLD_LABEL_ABOVE_OFFSET_PX);
    if (baseBaselineGap < _MIN_THRESHOLD_LABEL_BASELINE_GAP_PX) {
      extraShift = (_MIN_THRESHOLD_LABEL_BASELINE_GAP_PX - baseBaselineGap) / 2;
    }
  }

  const rawY = placeAbove
    ? viewBoxY + _THRESHOLD_LABEL_ABOVE_OFFSET_PX - extraShift
    : viewBoxY + _THRESHOLD_LABEL_BELOW_OFFSET_PX + extraShift;

  if (
    plotArea &&
    Number.isFinite(plotArea.y) &&
    Number.isFinite(plotArea.height) &&
    plotArea.height > 0
  ) {
    const minY = plotArea.y + 4;
    const maxY = plotArea.y + plotArea.height + 10;
    return Math.max(minY, Math.min(rawY, maxY));
  }
  return rawY;
}

/**
 * Internal Recharts helper component that observes the active plot area and forwards
 * positive dimensions to the parent `ChartCard`.
 */
const PlotAreaWatcher: React.FC<{ onPlotArea: (area: PlotArea) => void }> = ({ onPlotArea }) => {
  const plotArea = usePlotArea();
  useEffect(() => {
    if (plotArea && plotArea.width > 0 && plotArea.height > 0) {
      onPlotArea({
        x: plotArea.x,
        y: plotArea.y,
        width: plotArea.width,
        height: plotArea.height,
      });
    }
  }, [plotArea, onPlotArea]);
  return null;
};

interface XAxisTickProps {
  x?: number;
  y?: number;
  payload?: {
    value: number;
  };
  zeroX: number;
  breakStart: number;
  breakEnd: number;
  isZoomed?: boolean;
  decades?: number;
}

/**
 * Custom SVG tick renderer for the logarithmic X-axis with synthetic zero and axis-break ticks.
 */
const CustomXAxisTick = ({
  x = 0,
  y = 0,
  payload,
  zeroX,
  breakStart,
  breakEnd,
  isZoomed,
  decades,
}: XAxisTickProps): React.ReactElement | null => {
  if (!payload) return null;
  const val = payload.value;
  if (!Number.isFinite(val)) return null;

  const hasValidBreak = _hasValidAxisBreak(breakStart, breakEnd);
  if (
    hasValidBreak &&
    (areLogValuesClose(val, breakStart, _LOG_TICK_MATCH_TOL) ||
      areLogValuesClose(val, breakEnd, _LOG_TICK_MATCH_TOL))
  ) {
    return (
      <g>
        <line x1={x} y1={y - 16} x2={x} y2={y} stroke="var(--subtext1)" strokeWidth={1.2} />
      </g>
    );
  }

  if (
    val === 0 ||
    (Number.isFinite(zeroX) && zeroX > 0 && areLogValuesClose(val, zeroX, _LOG_TICK_MATCH_TOL))
  ) {
    return (
      <g>
        <line x1={x} y1={y - 6} x2={x} y2={y} stroke="var(--subtext1)" strokeWidth={1.2} />
        <text
          x={x}
          y={y + 18}
          fill="var(--subtext1)"
          textAnchor="middle"
          fontSize={11}
          fontWeight={500}
          fontFamily="'Plus Jakarta Sans', sans-serif"
        >
          0
        </text>
      </g>
    );
  }

  if (val < 0) return null;

  const rawExponent = Math.log10(val);
  const isMajor = Math.abs(rawExponent - Math.round(rawExponent)) < _MAJOR_EXPONENT_EPSILON;

  if (!isMajor) {
    if (isZoomed && decades !== undefined && decades < _ZOOMED_MINOR_LABEL_MAX_DECADES) {
      let label = "";
      if (
        Math.abs(val) >= _SCIENTIFIC_FORMAT_UPPER_BOUND ||
        (Math.abs(val) > 0 && Math.abs(val) < _SCIENTIFIC_FORMAT_LOWER_BOUND)
      ) {
        label = formatScientificUnicode(
          val,
          2,
          undefined,
          _SCIENTIFIC_FORMAT_UPPER_BOUND,
          _SCIENTIFIC_FORMAT_LOWER_BOUND
        );
      } else {
        label = parseFloat(val.toFixed(4)).toString();
      }
      return (
        <g>
          <line x1={x} y1={y - 6} x2={x} y2={y} stroke="var(--subtext1)" strokeWidth={1.2} />
          <text
            x={x}
            y={y + 18}
            fill="var(--subtext1)"
            textAnchor="middle"
            fontSize={10}
            fontWeight={500}
            fontFamily="'Plus Jakarta Sans', sans-serif"
          >
            {label}
          </text>
        </g>
      );
    }
    return (
      <g>
        <line
          x1={x}
          y1={y - 3.5}
          x2={x}
          y2={y}
          stroke="var(--subtext0)"
          strokeWidth={1}
          opacity={0.65}
        />
      </g>
    );
  }

  const exponent = Math.round(rawExponent);

  return (
    <g>
      <line x1={x} y1={y - 6} x2={x} y2={y} stroke="var(--subtext1)" strokeWidth={1.2} />
      <text
        x={x}
        y={y + 18}
        fill="var(--subtext1)"
        textAnchor="middle"
        fontSize={11}
        fontWeight={500}
        fontFamily="'Plus Jakarta Sans', sans-serif"
      >
        <tspan>10</tspan>
        <tspan dy="-0.45em" fontSize={8.5}>
          {exponent}
        </tspan>
      </text>
    </g>
  );
};

interface YAxisTickProps {
  x?: number;
  y?: number;
  payload?: {
    value: number;
  };
  tickStep?: number;
}

/**
 * Custom SVG tick renderer for the linear Y-axis with step-adaptive decimal precision
 * and cross-browser SVG scientific superscripts.
 */
const _CustomYAxisTick = ({
  x = 0,
  y = 0,
  payload,
  tickStep,
}: YAxisTickProps): React.ReactElement | null => {
  if (!payload) return null;
  const val = payload.value;
  if (!Number.isFinite(val)) return null;

  const absVal = Math.abs(val);
  const effectiveStep =
    tickStep !== undefined && Number.isFinite(tickStep) && tickStep > 0 ? tickStep : 0;

  let label = "0";
  let mantissa = "";
  let exponent: number | null = null;

  if (val === 0) {
    label = "0";
  } else if (
    absVal >= _Y_AXIS_SCIENTIFIC_UPPER_BOUND ||
    absVal < _Y_AXIS_SCIENTIFIC_LOWER_BOUND
  ) {
    const valExp = Math.floor(Math.log10(absVal));
    const stepExp = effectiveStep > 0 ? Math.floor(Math.log10(effectiveStep)) : valExp - 1;
    let sciDecimals = Math.max(1, Math.min(_MAX_Y_TICK_DECIMALS, valExp - stepExp));
    if (effectiveStep > 0) {
      const scaledStep = effectiveStep / Math.pow(10, stepExp);
      if (Math.abs(scaledStep - Math.round(scaledStep)) > 1e-4) {
        sciDecimals = Math.min(_MAX_Y_TICK_DECIMALS, sciDecimals + 1);
      }
    }
    const expStr = val.toExponential(sciDecimals);
    const [m, e] = expStr.split("e");
    mantissa = /^-0(?:\.0+)?$/.test(m) ? m.slice(1) : m;
    exponent = parseInt(e, 10);
  } else {
    let fracDecimals = 0;
    if (effectiveStep > 0) {
      const stepExp = Math.floor(Math.log10(effectiveStep));
      fracDecimals = stepExp < 0 ? -stepExp : 0;
      const scaledStep = effectiveStep / Math.pow(10, stepExp);
      if (Math.abs(scaledStep - Math.round(scaledStep)) > 1e-4) {
        fracDecimals += 1;
      }
      fracDecimals = Math.min(_MAX_Y_TICK_DECIMALS, Math.max(0, fracDecimals));
    } else {
      fracDecimals = 4;
    }

    let rounded = Number(val.toFixed(fracDecimals));
    if (effectiveStep > 0 && Math.abs(val - rounded) > effectiveStep * 1e-3) {
      const extraDecimals = Math.min(_MAX_Y_TICK_DECIMALS, fracDecimals + 2);
      rounded = Number(val.toFixed(extraDecimals));
    }
    const normalized = Object.is(rounded, -0) ? 0 : rounded;
    label = normalized.toString();
  }

  return (
    <g>
      <line x1={x} y1={y} x2={x - 6} y2={y} stroke="var(--subtext1)" strokeWidth={1.2} />
      <text
        x={x - 10}
        y={y + 3.5}
        fill="var(--subtext1)"
        textAnchor="end"
        fontSize={11}
        fontWeight={500}
        fontFamily="'Plus Jakarta Sans', sans-serif"
        className="tabular-nums"
      >
        {exponent !== null ? (
          <>
            <tspan>{mantissa}×10</tspan>
            <tspan dy="-0.45em" fontSize={8.5}>
              {exponent}
            </tspan>
          </>
        ) : (
          label
        )}
      </text>
    </g>
  );
};

interface ViewBoxProps {
  viewBox?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

interface ThresholdLabelProps extends ViewBoxProps {
  isDecreasing?: boolean;
  ownValue?: number;
  otherValue?: number;
  otherVisible?: boolean;
  yDomain?: [number, number];
}

/**
 * Renders the right-margin $L_C$ label beside the critical decision limit line,
 * flipping above the line on decreasing (competitive) assays to prevent collision with $L_D$.
 */
const CustomLcLabel = ({
  viewBox,
  isDecreasing = false,
  ownValue,
  otherValue,
  otherVisible = false,
  yDomain,
}: ThresholdLabelProps): React.ReactElement | null => {
  const plotArea = usePlotArea();
  if (!viewBox) return null;

  const placeAbove =
    otherVisible &&
    ownValue !== undefined &&
    otherValue !== undefined &&
    Number.isFinite(ownValue) &&
    Number.isFinite(otherValue) &&
    ownValue !== otherValue
      ? ownValue > otherValue
      : Boolean(isDecreasing);

  const labelY = _computeThresholdLabelY(
    viewBox.y,
    plotArea,
    placeAbove,
    ownValue,
    otherValue,
    otherVisible,
    yDomain
  );

  return (
    <g style={{ pointerEvents: "none" }}>
      <text
        x={viewBox.x + viewBox.width + 5}
        y={labelY}
        fill="var(--peach)"
        fontSize={10}
        fontWeight={700}
        fontFamily="'Plus Jakarta Sans', sans-serif"
      >
        L<tspan dy="0.3em" fontSize={7.5}>C</tspan>
      </text>
    </g>
  );
};

/**
 * Renders the right-margin $L_D$ label beside the detection limit signal line,
 * flipping below the line on decreasing (competitive) assays to prevent collision with $L_C$.
 */
const CustomLdLabel = ({
  viewBox,
  isDecreasing = false,
  ownValue,
  otherValue,
  otherVisible = false,
  yDomain,
}: ThresholdLabelProps): React.ReactElement | null => {
  const plotArea = usePlotArea();
  if (!viewBox) return null;

  const placeAbove =
    otherVisible &&
    ownValue !== undefined &&
    otherValue !== undefined &&
    Number.isFinite(ownValue) &&
    Number.isFinite(otherValue) &&
    ownValue !== otherValue
      ? ownValue > otherValue
      : !isDecreasing;

  const labelY = _computeThresholdLabelY(
    viewBox.y,
    plotArea,
    placeAbove,
    ownValue,
    otherValue,
    otherVisible,
    yDomain
  );

  return (
    <g style={{ pointerEvents: "none" }}>
      <text
        x={viewBox.x + viewBox.width + 5}
        y={labelY}
        fill="var(--green)"
        fontSize={10}
        fontWeight={700}
        fontFamily="'Plus Jakarta Sans', sans-serif"
      >
        L<tspan dy="0.3em" fontSize={7.5}>D</tspan>
      </text>
    </g>
  );
};

interface LodLabelProps {
  viewBox?: {
    x?: number;
    y?: number;
    width?: number;
    height?: number;
  };
  labelText?: string;
  color?: string;
  offsetY?: number;
  opacity?: number;
}

/**
 * Renders the rounded pill badge at the top of a vertical LOD reference line,
 * clamped inside the live `usePlotArea()` horizontal bounds.
 */
const CustomLodLabel = ({
  viewBox,
  labelText = "LOD",
  color = "var(--yellow)",
  offsetY = 0,
  opacity = 1,
}: LodLabelProps): React.ReactElement | null => {
  const plotArea = usePlotArea();
  if (
    !viewBox ||
    typeof viewBox.x !== "number" ||
    Number.isNaN(viewBox.x) ||
    typeof viewBox.y !== "number" ||
    Number.isNaN(viewBox.y)
  ) {
    return null;
  }

  const displayLabel =
    labelText.length > _MAX_LOD_LABEL_CHARS
      ? labelText.slice(0, _TRUNCATED_LOD_LABEL_CHARS) + "…"
      : labelText;
  const pillWidth = Math.min(
    Math.max(
      displayLabel.length * _LOD_LABEL_CHAR_WIDTH_PX + _LOD_PILL_HORIZONTAL_PADDING_PX,
      _LOD_PILL_MIN_WIDTH_PX
    ),
    _LOD_PILL_MAX_WIDTH_PX
  );
  const halfWidth = pillWidth / 2;

  let x = viewBox.x;
  if (plotArea && Number.isFinite(plotArea.width) && plotArea.width > 0) {
    const minX = plotArea.x + halfWidth + _LOD_PILL_EDGE_PADDING_PX;
    const maxX = plotArea.x + plotArea.width - halfWidth - _LOD_PILL_EDGE_PADDING_PX;
    x = minX <= maxX ? Math.max(minX, Math.min(x, maxX)) : plotArea.x + plotArea.width / 2;
  } else if (typeof viewBox.width === "number" && viewBox.width > 0) {
    const minX = halfWidth + _LOD_PILL_EDGE_PADDING_PX;
    const maxX = viewBox.width - halfWidth - _LOD_PILL_EDGE_PADDING_PX;
    if (minX <= maxX) {
      x = Math.max(minX, Math.min(x, maxX));
    }
  }
  const y = viewBox.y + _LOD_PILL_TOP_OFFSET_PX + offsetY;

  return (
    <g style={{ pointerEvents: "none", opacity }}>
      <rect
        x={x - halfWidth}
        y={y}
        width={pillWidth}
        height={_LOD_PILL_HEIGHT_PX}
        rx={7}
        ry={7}
        fill="var(--card-bg)"
        stroke={color}
        strokeWidth={1.5}
        style={{ filter: "drop-shadow(0 2px 6px rgba(0,0,0,0.3))" }}
      />
      <text
        x={x}
        y={y + 13.5}
        fill={color}
        fontSize={10}
        fontWeight={700}
        textAnchor="middle"
        fontFamily="'Plus Jakarta Sans', sans-serif"
      >
        {displayLabel}
      </text>
    </g>
  );
};

interface LodLineShapeProps {
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  stroke?: string;
  strokeWidth?: number;
  strokeDasharray?: string;
  strokeOpacity?: number;
  offsetY?: number;
}

/**
 * Custom vertical LOD dashed line renderer clipped cleanly beneath its staggered pill badge.
 */
const _CustomLodLineShape = ({
  x1,
  y1,
  x2,
  y2,
  stroke,
  strokeWidth,
  strokeDasharray,
  strokeOpacity,
  offsetY = 0,
}: LodLineShapeProps): React.ReactElement<SVGElement> => {
  if (typeof x1 !== "number" || typeof y1 !== "number" || typeof y2 !== "number") {
    return <line stroke="none" />;
  }
  const chartTop = Math.min(y1, y2);
  const chartBottom = Math.max(y1, y2);
  const pillBottom = chartTop + _LOD_PILL_TOP_OFFSET_PX + offsetY + _LOD_PILL_HEIGHT_PX;
  return (
    <line
      x1={x1}
      y1={Math.min(pillBottom, chartBottom)}
      x2={x2}
      y2={chartBottom}
      stroke={stroke}
      strokeWidth={strokeWidth}
      strokeDasharray={strokeDasharray || "4 4"}
      strokeOpacity={strokeOpacity}
      style={{ pointerEvents: "none" }}
    />
  );
};

/**
 * Renders a short horizontal tick mark along the Y-axis for minor subdivisions.
 */
const _CustomMinorYAxisTickLabel = ({
  viewBox,
}: Partial<ViewBoxProps>): React.ReactElement | null => {
  if (!viewBox || typeof viewBox.x !== "number" || typeof viewBox.y !== "number") return null;
  return (
    <line
      x1={viewBox.x}
      y1={viewBox.y}
      x2={viewBox.x - 3.5}
      y2={viewBox.y}
      stroke="var(--subtext0)"
      strokeWidth={1}
      opacity={0.65}
    />
  );
};

/**
 * Sampled point along a fitted regression curve and its 95% confidence band.
 */
export interface ChartCurvePoint {
  x: number;
  trend?: number;
  ciRange?: [number, number] | number[];
}

/**
 * Individual measured replicate data point plotted as a scatter dot.
 */
export interface ChartScatterPoint {
  x: number;
  y: number;
  actualX: number | string;
  id: string;
  pointId?: string;
  rowId?: string;
  repIndex?: number;
  repValue?: number;
  seriesId?: string;
  seriesName?: string;
  color?: string;
}

/**
 * Two-point line segment endpoint used for $L_C$, $L_D$, and axis-break segments.
 */
export interface ChartLinePoint {
  x: number;
  y: number;
}

/**
 * Metadata for the currently hovered scatter replicate point.
 */
export interface HoveredPointData {
  id: string;
  pointId?: string;
  rowId?: string;
  repIndex?: number;
  y: number;
  cx: number;
  cy: number;
  conc: number | string;
  seriesId?: string;
  seriesName?: string;
}

/**
 * Props passed to the custom SVG scatter dot renderer.
 */
export interface ScatterDotProps {
  cx?: number;
  cy?: number;
  payload?: ChartScatterPoint;
  hoveredPoint?: HoveredPointData | null;
  setHoveredPoint?: (pt: HoveredPointData | null) => void;
  tableHoveredRowId?: string | null;
  hoveredPointId?: string | undefined;
  seriesColor?: string;
  isDimmed?: boolean;
  isSingleCurve?: boolean;
  isAnimating?: boolean;
  isActiveSeries?: boolean;
  onPointEnter?: (pt: HoveredPointData) => void;
  onPointLeave?: (payload: ChartScatterPoint) => void;
}

/**
 * Custom interactive SVG scatter dot supporting per-replicate hover halos and active-curve sidebar row highlighting.
 */
const _CustomScatterDot = React.memo(function _CustomScatterDot(
  props: ScatterDotProps
): React.ReactElement | null {
  const {
    cx = 0,
    cy = 0,
    payload,
    hoveredPoint,
    setHoveredPoint,
    tableHoveredRowId,
    hoveredPointId,
    seriesColor,
    isDimmed,
    isSingleCurve,
    isAnimating,
    isActiveSeries,
    onPointEnter,
    onPointLeave,
  } = props;
  if (!payload || !Number.isFinite(cx) || !Number.isFinite(cy)) return null;

  const isDirectlyHovered = hoveredPoint
    ? _isSameScatterPoint(hoveredPoint, payload)
    : hoveredPointId
      ? payload.id === hoveredPointId
      : false;

  const isTableHovered =
    Boolean(isActiveSeries) && Boolean(tableHoveredRowId)
      ? payload.rowId === tableHoveredRowId ||
        payload.id === tableHoveredRowId ||
        (tableHoveredRowId === "blank" &&
          (payload.actualX === 0 || payload.rowId === "blank" || payload.id.endsWith("-blank")))
      : false;

  const isSelected = isDirectlyHovered || (!hoveredPoint && isTableHovered);
  const color = isSingleCurve ? "var(--red)" : seriesColor || payload.color || "var(--red)";

  return (
    <g opacity={isDimmed ? 0.25 : 1} style={isDimmed ? { pointerEvents: "none" } : undefined}>
      {isSelected && (
        <circle
          cx={cx}
          cy={cy}
          r={9}
          fill="none"
          stroke="var(--pink)"
          strokeWidth={1.5}
          className="pulsing-halo"
          style={{ pointerEvents: "none" }}
        />
      )}
      <circle
        cx={cx}
        cy={cy}
        r={isSelected ? 6 : 4}
        fill={isSelected ? "var(--pink)" : color}
        onMouseEnter={() => {
          if (isAnimating || isDimmed) return;
          const nextPoint: HoveredPointData = {
            id: payload.id,
            pointId: payload.pointId,
            rowId: payload.rowId,
            repIndex: payload.repIndex,
            y: payload.y,
            cx,
            cy,
            conc: payload.actualX,
            seriesId: payload.seriesId,
            seriesName: payload.seriesName,
          };
          if (onPointEnter) {
            onPointEnter(nextPoint);
          } else if (setHoveredPoint) {
            setHoveredPoint(nextPoint);
          }
        }}
        onMouseLeave={() => {
          if (onPointLeave) {
            onPointLeave(payload);
          } else if (setHoveredPoint && hoveredPoint && _isSameScatterPoint(hoveredPoint, payload)) {
            setHoveredPoint(null);
          }
        }}
        style={{
          cursor: isDimmed ? "default" : "pointer",
          transition: "all 0.15s ease",
          pointerEvents: isDimmed ? "none" : "all",
        }}
      />
    </g>
  );
});

/**
 * Precomputed curve, scatter, and threshold line series data for rendering a visible curve on the chart.
 */
export interface MultiCurvePlotSeries {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  isActive: boolean;
  results: AdvancedLoDResult;
  leftChartData: ChartCurvePoint[];
  rightChartData: ChartCurvePoint[];
  scatterData: ChartScatterPoint[];
  lcLeftData: ChartLinePoint[];
  lcRightData: ChartLinePoint[];
  ldLeftData: ChartLinePoint[];
  ldRightData: ChartLinePoint[];
}

/**
 * Props for the `ChartCard` component.
 */
export interface ChartCardProps {
  plotTitle: string;
  activeResults?: AdvancedLoDResult;
  activeSeriesName?: string;
  curveSeriesList: MultiCurvePlotSeries[];
  xAxisLabel: string;
  yAxisLabel: string;
  breakStart: number;
  breakEnd: number;
  xTicks: number[];
  xDomain: [number, number];
  yDomain: [number, number];
  yTicks: number[] | undefined;
  yMajorTicks: number[];
  leftAxisData: ChartLinePoint[];
  rightAxisData: ChartLinePoint[];
  hoveredPoint: HoveredPointData | null;
  setHoveredPoint: (point: HoveredPointData | null) => void;
  tableHoveredRowId: string | null;
  hoveredSeriesId: string | null;
  setHoveredSeriesId: (id: string | null) => void;
  onSelectSeries?: (id: string) => void;
}

interface ChartLegendProps {
  curveSeriesList: MultiCurvePlotSeries[];
  showCI: boolean;
  showLc: boolean;
  showLd: boolean;
  showLodZone: boolean;
  hoveredSeriesId: string | null;
  setHoveredSeriesId: (id: string | null) => void;
  onSelectSeries?: (id: string) => void;
}

/**
 * Interactive floating chart legend for single-curve and multi-curve overlays.
 */
const _ChartLegend: React.FC<ChartLegendProps> = ({
  curveSeriesList,
  showCI,
  showLc,
  showLd,
  showLodZone,
  hoveredSeriesId,
  setHoveredSeriesId,
  onSelectSeries,
}) => {
  if (curveSeriesList.length === 1) {
    const singleSeries = curveSeriesList[0];
    const curveColor = singleSeries.color;
    const hasValidLod =
      Number.isFinite(singleSeries.results?.lodConc) && singleSeries.results.lodConc > 0;
    const hasValidLodZone =
      Number.isFinite(singleSeries.results?.lodCI?.low) &&
      Number.isFinite(singleSeries.results?.lodCI?.high) &&
      singleSeries.results.lodCI.high > singleSeries.results.lodCI.low;

    return (
      <div className="custom-chart-legend">
        {hasValidLod && (
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <span style={{ width: "14px", height: "0", borderTop: "2px dashed var(--yellow)" }} />
            <span style={{ fontWeight: 600, color: "var(--yellow)" }}>LOD</span>
          </div>
        )}
        {showLodZone && hasValidLodZone && (
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <span
              style={{
                width: "10px",
                height: "10px",
                backgroundColor: "color-mix(in srgb, var(--yellow) 22%, transparent)",
                border: "1px dashed var(--yellow)",
                borderRadius: "var(--radius-xs)",
              }}
            />
            <span style={{ color: "var(--subtext1)" }}>95% CI LOD</span>
          </div>
        )}
        {showLc && (
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <span style={{ width: "14px", height: "0", borderTop: "2px dashed var(--peach)" }} />
            <span style={{ color: "var(--subtext1)" }}>
              L<sub>C</sub>
            </span>
          </div>
        )}
        {showLd && (
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <span style={{ width: "14px", height: "0", borderTop: "2px dashed var(--green)" }} />
            <span style={{ color: "var(--subtext1)" }}>
              L<sub>D</sub>
            </span>
          </div>
        )}
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <span
            style={{
              width: "14px",
              height: "2.5px",
              backgroundColor: curveColor,
              borderRadius: "var(--radius-pill)",
            }}
          />
          <span style={{ color: "var(--subtext1)" }}>Model Fit</span>
        </div>
        {showCI && (
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <span
              style={{
                width: "10px",
                height: "10px",
                backgroundColor: `color-mix(in srgb, ${curveColor} 22%, transparent)`,
                border: `1px solid ${curveColor}`,
                borderRadius: "var(--radius-xs)",
              }}
            />
            <span style={{ color: "var(--subtext1)" }}>95% CI Fit</span>
          </div>
        )}
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <span style={{ color: "var(--red)", fontSize: "11px", lineHeight: "1" }}>●</span>
          <span style={{ color: "var(--subtext1)" }}>Measured Data</span>
        </div>
      </div>
    );
  }

  return (
    <div className="custom-chart-legend">
      {curveSeriesList.map(s => {
        const isHovered = hoveredSeriesId === s.id;
        return (
          <div
            key={s.id}
            onClick={() => onSelectSeries && onSelectSeries(s.id)}
            onMouseEnter={() => setHoveredSeriesId(s.id)}
            onMouseLeave={() => setHoveredSeriesId(null)}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              cursor: "pointer",
              padding: "3px 8px",
              borderRadius: "var(--radius-sm)",
              backgroundColor: s.isActive ? "var(--surface1)" : isHovered ? "var(--surface0)" : "transparent",
              border: s.isActive ? `1px solid ${s.color}` : "1px solid transparent",
              transition: "all 0.15s ease",
            }}
            title={`Click to focus ${s.name} (LOD: ${formatScientificUnicode(s.results.lodConc, 2)})`}
          >
            <span style={{ width: "10px", height: "3px", backgroundColor: s.color, borderRadius: "var(--radius-pill)" }} />
            <span style={{ width: "10px", height: "0", borderTop: `2px dashed ${s.color}` }} />
            <span style={{ fontWeight: s.isActive ? 700 : 500, color: s.isActive ? "var(--text)" : "var(--subtext1)" }}>
              {s.name}
            </span>
          </div>
        );
      })}

      {(showLc || showLd || showLodZone || showCI) && (
        <div
          style={{
            borderTop: "1px solid var(--border-subtle)",
            paddingTop: "6px",
            marginTop: "2px",
            display: "flex",
            flexDirection: "column",
            gap: "6px",
          }}
        >
          {showLc && (
            <div style={{ display: "flex", alignItems: "center", gap: "8px", padding: "0 6px" }}>
              <span style={{ width: "12px", height: "0", borderTop: "2px dashed var(--peach)" }} />
              <span style={{ color: "var(--subtext1)" }}>
                L<sub>C</sub>
              </span>
            </div>
          )}
          {showLd && (
            <div style={{ display: "flex", alignItems: "center", gap: "8px", padding: "0 6px" }}>
              <span style={{ width: "12px", height: "0", borderTop: "2px dashed var(--green)" }} />
              <span style={{ color: "var(--subtext1)" }}>
                L<sub>D</sub>
              </span>
            </div>
          )}
          {showCI && (
            <div style={{ display: "flex", alignItems: "center", gap: "8px", padding: "0 6px" }}>
              <span
                style={{
                  width: "10px",
                  height: "10px",
                  backgroundColor: "color-mix(in srgb, var(--overlay1) 22%, transparent)",
                  border: "1px solid var(--overlay1)",
                  borderRadius: "var(--radius-xs)",
                }}
              />
              <span style={{ color: "var(--subtext1)" }}>95% CI Fit</span>
            </div>
          )}
          {showLodZone && (
            <div style={{ display: "flex", alignItems: "center", gap: "8px", padding: "0 6px" }}>
              <span
                style={{
                  width: "10px",
                  height: "10px",
                  backgroundColor: "color-mix(in srgb, var(--overlay1) 22%, transparent)",
                  border: "1px dashed var(--overlay1)",
                  borderRadius: "var(--radius-xs)",
                }}
              />
              <span style={{ color: "var(--subtext1)" }}>95% CI LOD</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

interface CustomTooltipProps {
  active?: boolean;
  payload?: ReadonlyArray<{
    value?: unknown;
    payload?: {
      x?: number;
      actualX?: number | string;
    };
  }>;
  label?: string | number;
  coordinate?: { x: number; y: number };
  curveSeriesList: MultiCurvePlotSeries[];
  zeroX: number;
  breakStart: number;
  breakEnd?: number;
  hoveredPoint?: HoveredPointData | null;
  isInteracting?: boolean;
}

/**
 * Crosshair tooltip displaying predicted signals across all visible curves at the hovered concentration.
 */
const _CustomTooltip: React.FC<CustomTooltipProps> = ({
  active,
  payload,
  label,
  curveSeriesList,
  zeroX,
  breakStart,
  breakEnd,
  hoveredPoint,
  isInteracting,
}) => {
  if (isInteracting || hoveredPoint || !active) return null;

  const lineEntry = payload?.find(
    p => p?.payload && typeof p.payload.x === "number" && Number.isFinite(p.payload.x)
  );
  let x = lineEntry?.payload?.x;
  let actualX = lineEntry?.payload?.actualX;

  if (x === undefined || !Number.isFinite(x)) {
    const p0 = payload?.[0]?.payload as (ChartCurvePoint & Partial<ChartScatterPoint>) | undefined;
    if (p0 && typeof p0.x === "number" && Number.isFinite(p0.x)) {
      x = p0.x;
      actualX = p0.actualX;
    }
  }

  if (x === undefined || !Number.isFinite(x)) {
    if (typeof label === "number" && Number.isFinite(label)) {
      x = label;
    } else if (typeof label === "string") {
      const parsedLabel = Number(label);
      if (Number.isFinite(parsedLabel)) {
        x = parsedLabel;
      }
    }
  }

  if (x === undefined || !Number.isFinite(x)) return null;

  const hasValidBreak =
    breakEnd !== undefined && _hasValidAxisBreak(breakStart, breakEnd);
  const isNearZeroX =
    Number.isFinite(zeroX) && zeroX > 0 && areLogValuesClose(x, zeroX, _TOOLTIP_ZERO_MATCH_TOL);
  const isInLeftBlankSegment =
    hasValidBreak &&
    (x <= breakStart || areLogValuesClose(x, breakStart, _LOG_TICK_MATCH_TOL));

  const parsedActualX =
    actualX !== undefined
      ? typeof actualX === "number"
        ? actualX
        : actualX.trim() !== ""
          ? Number(actualX)
          : NaN
      : undefined;

  const isBlank =
    parsedActualX !== undefined && Number.isFinite(parsedActualX)
      ? parsedActualX === 0
      : x === 0 || isNearZeroX || isInLeftBlankSegment;

  const concValue =
    parsedActualX !== undefined && Number.isFinite(parsedActualX) ? parsedActualX : x;

  const displayConc = isBlank ? "0 (Blank)" : formatScientificUnicode(concValue, 3);
  const evalX = isBlank ? 0 : concValue;

  return (
    <div className="custom-chart-tooltip">
      <div
        style={{
          display: "flex",
          borderBottom: "1px solid var(--border-subtle)",
          paddingBottom: "4px",
          marginBottom: "2px",
          justifyContent: "space-between",
        }}
      >
        <span style={{ color: "var(--subtext0)", fontWeight: 600, fontSize: "0.72rem" }}>
          Concentration
        </span>
        <span
          style={{ fontWeight: 700, fontFamily: "'Plus Jakarta Sans', sans-serif" }}
          className="tabular-nums"
        >
          {displayConc}
        </span>
      </div>

      {curveSeriesList.map(s => {
        const pred = s.results.fit.predict(evalX);
        return (
          <div
            key={s.id}
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: "14px",
            }}
          >
            <span
              style={{
                display: "flex",
                alignItems: "center",
                gap: "6px",
                color: "var(--text)",
                fontWeight: s.isActive ? 700 : 500,
              }}
            >
              <span
                style={{
                  width: "7px",
                  height: "7px",
                  borderRadius: "50%",
                  backgroundColor: s.color,
                  flexShrink: 0,
                }}
              />
              {s.name}:
            </span>
            <span
              style={{ fontWeight: 700, fontFamily: "'Plus Jakarta Sans', sans-serif" }}
              className="tabular-nums"
            >
              {Number.isFinite(pred) ? formatAdaptiveNumber(pred, 3) : "—"}
            </span>
          </div>
        );
      })}
    </div>
  );
};

interface DragBoxOverlayState {
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  svgStartPx: number;
  svgStartPy: number;
  svgCurrentPx: number;
  svgCurrentPy: number;
}

/**
 * Renders the translucent selection rectangle during a left-click drag-to-zoom gesture.
 */
const _ZoomSelectionBox: React.FC<{ dragBox: DragBoxOverlayState | null }> = ({ dragBox }) => {
  if (!dragBox) return null;
  const boxLeft = Math.min(dragBox.startX, dragBox.currentX);
  const boxTop = Math.min(dragBox.startY, dragBox.currentY);
  const boxWidth = Math.abs(dragBox.currentX - dragBox.startX);
  const boxHeight = Math.abs(dragBox.currentY - dragBox.startY);
  if (boxWidth < _MIN_ZOOM_BOX_RENDER_PX && boxHeight < _MIN_ZOOM_BOX_RENDER_PX) return null;
  return (
    <div
      className="chart-zoom-box"
      style={{
        left: boxLeft,
        top: boxTop,
        width: boxWidth,
        height: boxHeight,
      }}
    />
  );
};

/**
 * Renders the floating tooltip anchored to an individual hovered replicate scatter point,
 * clamped inside both horizontal and vertical chart bounds.
 */
const _ScatterPointTooltip: React.FC<{
  hoveredPoint: HoveredPointData | null;
  isInteracting: boolean;
  chartWidth: number;
  chartHeight: number;
}> = ({ hoveredPoint, isInteracting, chartWidth, chartHeight }) => {
  if (!hoveredPoint || isInteracting || hoveredPoint.cx == null || hoveredPoint.cy == null) {
    return null;
  }
  const frameWidth = chartWidth || _DEFAULT_CHART_WIDTH_PX;
  const frameHeight = chartHeight || _DEFAULT_CHART_HEIGHT_PX;

  const isRight = hoveredPoint.cx > frameWidth - _SCATTER_TOOLTIP_RIGHT_FLIP_MARGIN_PX;
  const rawLeft = isRight
    ? hoveredPoint.cx - _SCATTER_TOOLTIP_LEFT_OFFSET_PX
    : hoveredPoint.cx + _SCATTER_TOOLTIP_RIGHT_OFFSET_PX;
  const maxLeft = Math.max(
    _SCATTER_TOOLTIP_EDGE_PADDING_PX,
    frameWidth - _SCATTER_TOOLTIP_EST_WIDTH_PX - _SCATTER_TOOLTIP_EDGE_PADDING_PX
  );
  const left = Math.max(_SCATTER_TOOLTIP_EDGE_PADDING_PX, Math.min(rawLeft, maxLeft));

  const estHeight = hoveredPoint.seriesName
    ? _SCATTER_TOOLTIP_EST_HEIGHT_MULTI_PX
    : _SCATTER_TOOLTIP_EST_HEIGHT_SINGLE_PX;
  const rawTop = hoveredPoint.cy - _SCATTER_TOOLTIP_TOP_OFFSET_PX;
  const maxTop = Math.max(
    _SCATTER_TOOLTIP_EDGE_PADDING_PX,
    frameHeight - estHeight - _SCATTER_TOOLTIP_EDGE_PADDING_PX
  );
  const top = Math.max(_SCATTER_TOOLTIP_EDGE_PADDING_PX, Math.min(rawTop, maxTop));

  const rawConc =
    typeof hoveredPoint.conc === "number"
      ? hoveredPoint.conc
      : hoveredPoint.conc.trim() !== ""
        ? Number(hoveredPoint.conc)
        : NaN;
  const formattedConc =
    rawConc === 0
      ? "0 (Blank)"
      : Number.isFinite(rawConc)
        ? formatScientificUnicode(rawConc, 3)
        : String(hoveredPoint.conc);
  const formattedSignal = Number.isFinite(hoveredPoint.y)
    ? formatAdaptiveNumber(hoveredPoint.y, 4)
    : "—";

  return (
    <div
      className="scatter-point-tooltip"
      style={{
        position: "absolute",
        left,
        top,
        backgroundColor: "var(--card-glass)",
        backdropFilter: "var(--glass-blur)",
        WebkitBackdropFilter: "var(--glass-blur)",
        border: "1px solid var(--pink)",
        borderRadius: "var(--radius-sm)",
        padding: "10px 14px",
        fontSize: "0.78rem",
        color: "var(--text)",
        pointerEvents: "none",
        zIndex: 100,
        boxShadow: "var(--shadow-md)",
        display: "flex",
        flexDirection: "column",
        gap: "4px",
      }}
    >
      {hoveredPoint.seriesName && (
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            gap: "16px",
            borderBottom: "1px solid var(--border-subtle)",
            paddingBottom: "3px",
          }}
        >
          <span style={{ color: "var(--subtext0)" }}>Curve</span>
          <span style={{ fontWeight: 700, color: "var(--text)" }}>{hoveredPoint.seriesName}</span>
        </div>
      )}
      <div style={{ display: "flex", justifyContent: "space-between", gap: "16px" }}>
        <span style={{ color: "var(--subtext0)" }}>Concentration</span>
        <span
          style={{
            fontWeight: 700,
            color: "var(--text)",
            fontFamily: "'Plus Jakarta Sans', sans-serif",
          }}
          className="tabular-nums"
        >
          {formattedConc}
        </span>
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", gap: "16px" }}>
        <span style={{ color: "var(--subtext0)" }}>Signal</span>
        <span
          style={{
            fontWeight: 700,
            color: "var(--pink)",
            fontFamily: "'Plus Jakarta Sans', sans-serif",
          }}
          className="tabular-nums"
        >
          {formattedSignal}
        </span>
      </div>
    </div>
  );
};

interface _ZoomedSeriesData {
  leftChartData: ChartCurvePoint[];
  rightChartData: ChartCurvePoint[];
  lcLeftData: ChartLinePoint[];
  lcRightData: ChartLinePoint[];
  ldLeftData: ChartLinePoint[];
  ldRightData: ChartLinePoint[];
}

/**
 * Interactive multi-curve dose-response chart card supporting selective drag-to-zoom,
 * right-click panning, double-click reset, layer visibility toggles, and SVG/PNG exports.
 */
export const ChartCard: React.FC<ChartCardProps> = ({
  plotTitle,
  activeResults,
  activeSeriesName,
  curveSeriesList,
  xAxisLabel,
  yAxisLabel,
  breakStart,
  breakEnd,
  xTicks,
  xDomain,
  yDomain,
  yTicks,
  yMajorTicks,
  leftAxisData,
  rightAxisData,
  hoveredPoint,
  setHoveredPoint,
  tableHoveredRowId,
  hoveredSeriesId,
  setHoveredSeriesId,
  onSelectSeries,
}) => {
  const chartRef = useRef<HTMLDivElement>(null);
  const canvasWrapRef = useRef<HTMLDivElement>(null);
  const [chartSize, setChartSize] = useState<{ width: number; height: number }>({
    width: _DEFAULT_CHART_WIDTH_PX,
    height: _DEFAULT_CHART_HEIGHT_PX,
  });
  const chartDimensionsRef = useRef<{ width: number; height: number }>({
    width: _DEFAULT_CHART_WIDTH_PX,
    height: _DEFAULT_CHART_HEIGHT_PX,
  });

  const activeSeries = useMemo<MultiCurvePlotSeries | undefined>(() => {
    const byFlag = curveSeriesList.find(s => s.isActive);
    if (byFlag) return byFlag;
    if (activeResults) {
      const byResults = curveSeriesList.find(s => s.results === activeResults);
      if (byResults) return byResults;
    }
    if (activeSeriesName) {
      const byName = curveSeriesList.find(s => s.name === activeSeriesName);
      if (byName) return byName;
    }
    return curveSeriesList[0];
  }, [curveSeriesList, activeResults, activeSeriesName]);

  // Derive effective hover ID so removing/hiding a hovered curve never leaves remaining curves dimmed.
  const effectiveHoveredSeriesId = useMemo<string | null>(() => {
    if (hoveredSeriesId === null) return null;
    return curveSeriesList.some(s => s.id === hoveredSeriesId) ? hoveredSeriesId : null;
  }, [curveSeriesList, hoveredSeriesId]);

  // Sort back-to-front so active and hovered curves render last (on top of overlapping curves).
  const orderedCurveSeriesList = useMemo<MultiCurvePlotSeries[]>(() => {
    if (curveSeriesList.length <= 1) return curveSeriesList;
    const getPriority = (s: MultiCurvePlotSeries): number => {
      if (effectiveHoveredSeriesId !== null && s.id === effectiveHoveredSeriesId) return 2;
      if (activeSeries && s.id === activeSeries.id) return 1;
      return 0;
    };
    return [...curveSeriesList].sort((a, b) => getPriority(a) - getPriority(b));
  }, [curveSeriesList, effectiveHoveredSeriesId, activeSeries]);

  // Allocate a strictly unique token per base-domain transition so cycling A -> B -> A
  // can never resurrect stale zoom state or permanently lock out animations/tooltips.
  const baseDomainKey = `${xDomain[0]},${xDomain[1]},${yDomain[0]},${yDomain[1]}`;
  const domainToken = useMemo(() => ({ key: baseDomainKey }), [baseDomainKey]);
  const domainEpochRef = useRef<{ epoch: number; key: string }>({
    epoch: 0,
    key: baseDomainKey,
  });

  const [zoomState, setZoomState] = useState<{
    token: { key: string };
    domain: { x: [number, number]; y: [number, number] };
  } | null>(null);
  const zoomDomain = useMemo<{ x: [number, number]; y: [number, number] } | null>(() => {
    return zoomState && zoomState.token === domainToken ? zoomState.domain : null;
  }, [zoomState, domainToken]);

  const setZoomDomain = useCallback(
    (nextDomain: { x: [number, number]; y: [number, number] } | null): void => {
      setZoomState(nextDomain ? { token: domainToken, domain: nextDomain } : null);
    },
    [domainToken]
  );

  const [isDragging, setIsDragging] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [animatingToken, setAnimatingToken] = useState<{ key: string } | null>(null);
  const isAnimating = animatingToken === domainToken;
  const isAnimatingRef = useRef(false);
  const animationRafRef = useRef<number | null>(null);
  const targetDomainRef = useRef<{ x: [number, number]; y: [number, number] } | null>(null);

  const cancelAnimation = useCallback((): void => {
    if (animationRafRef.current !== null) {
      cancelAnimationFrame(animationRafRef.current);
      animationRafRef.current = null;
    }
    targetDomainRef.current = null;
    isAnimatingRef.current = false;
    setAnimatingToken(null);
  }, []);

  useEffect(() => {
    domainEpochRef.current = {
      epoch: domainEpochRef.current.epoch + 1,
      key: domainToken.key,
    };
    return () => {
      domainEpochRef.current = {
        epoch: domainEpochRef.current.epoch + 1,
        key: domainToken.key,
      };
      if (animationRafRef.current !== null) {
        cancelAnimationFrame(animationRafRef.current);
        animationRafRef.current = null;
      }
      targetDomainRef.current = null;
      isAnimatingRef.current = false;
    };
  }, [domainToken]);

  const [dragBox, setDragBox] = useState<DragBoxOverlayState | null>(null);
  const plotAreaRef = useRef<PlotArea | null>(null);

  const handlePlotArea = useCallback((area: PlotArea): void => {
    plotAreaRef.current = area;
  }, []);

  const getEffectivePlotArea = useCallback((): PlotArea => {
    if (plotAreaRef.current && plotAreaRef.current.width > 0 && plotAreaRef.current.height > 0) {
      return plotAreaRef.current;
    }
    if (chartRef.current) {
      const svg = chartRef.current.querySelector("svg.recharts-surface");
      if (svg) {
        const clipRect = svg.querySelector("clipPath rect");
        if (clipRect) {
          const x = parseFloat(clipRect.getAttribute("x") || "0");
          const y = parseFloat(clipRect.getAttribute("y") || "0");
          const width = parseFloat(clipRect.getAttribute("width") || "0");
          const height = parseFloat(clipRect.getAttribute("height") || "0");
          if (width > 0 && height > 0) {
            const measured = { x, y, width, height };
            plotAreaRef.current = measured;
            return measured;
          }
        }
        const svgRect = svg.getBoundingClientRect();
        if (svgRect.width > 0 && svgRect.height > 0) {
          return {
            x: _FALLBACK_PLOT_LEFT_PX,
            y: _FALLBACK_PLOT_TOP_PX,
            width: Math.max(
              _MIN_PLOT_DIMENSION_PX,
              svgRect.width - _FALLBACK_PLOT_LEFT_PX - _FALLBACK_PLOT_RIGHT_MARGIN_PX
            ),
            height: Math.max(
              _MIN_PLOT_DIMENSION_PX,
              svgRect.height - _FALLBACK_PLOT_TOP_PX - _FALLBACK_PLOT_BOTTOM_MARGIN_PX
            ),
          };
        }
      }
    }
    const { width: fallbackWidth, height: fallbackHeight } = chartDimensionsRef.current;
    return {
      x: _FALLBACK_PLOT_LEFT_PX,
      y: _FALLBACK_PLOT_TOP_PX,
      width: Math.max(
        _MIN_PLOT_DIMENSION_PX,
        fallbackWidth - _FALLBACK_PLOT_LEFT_PX - _FALLBACK_PLOT_RIGHT_MARGIN_PX
      ),
      height: Math.max(
        _MIN_PLOT_DIMENSION_PX,
        fallbackHeight - _FALLBACK_PLOT_TOP_PX - _FALLBACK_PLOT_BOTTOM_MARGIN_PX
      ),
    };
  }, []);

  const hoveredPointRef = useRef<HoveredPointData | null>(hoveredPoint);
  const setHoveredPointRef = useRef(setHoveredPoint);

  useEffect(() => {
    hoveredPointRef.current = hoveredPoint;
  }, [hoveredPoint]);

  useEffect(() => {
    setHoveredPointRef.current = setHoveredPoint;
  }, [setHoveredPoint]);

  const clearHoveredPoint = useCallback((): void => {
    if (hoveredPointRef.current !== null) {
      hoveredPointRef.current = null;
      setHoveredPointRef.current(null);
    }
  }, []);

  const handleScatterPointEnter = useCallback((nextPoint: HoveredPointData): void => {
    hoveredPointRef.current = nextPoint;
    setHoveredPointRef.current(nextPoint);
  }, []);

  const handleScatterPointLeave = useCallback((leavingPayload: ChartScatterPoint): void => {
    const current = hoveredPointRef.current;
    if (current && _isSameScatterPoint(current, leavingPayload)) {
      hoveredPointRef.current = null;
      setHoveredPointRef.current(null);
    }
  }, []);

  useEffect(() => {
    const targetEl = canvasWrapRef.current ?? chartRef.current;
    if (!targetEl) return;
    let resizeRafId: number | null = null;
    const observer = new ResizeObserver(entries => {
      for (const entry of entries) {
        const nextWidth = entry.contentRect.width;
        const nextHeight = entry.contentRect.height;
        if (nextWidth > 0 || nextHeight > 0) {
          if (resizeRafId !== null) {
            cancelAnimationFrame(resizeRafId);
          }
          resizeRafId = requestAnimationFrame((): void => {
            resizeRafId = null;
            const prevWidth = chartDimensionsRef.current.width;
            const prevHeight = chartDimensionsRef.current.height;
            const resolvedWidth = nextWidth > 0 ? nextWidth : prevWidth;
            const resolvedHeight = nextHeight > 0 ? nextHeight : prevHeight;
            const widthChanged = Math.abs(prevWidth - resolvedWidth) >= 1;
            const heightChanged = Math.abs(prevHeight - resolvedHeight) >= 1;
            chartDimensionsRef.current.width = resolvedWidth;
            chartDimensionsRef.current.height = resolvedHeight;
            if (widthChanged || heightChanged) {
              if (hoveredPointRef.current !== null) {
                hoveredPointRef.current = null;
                setHoveredPointRef.current(null);
              }
              setChartSize({ width: resolvedWidth, height: resolvedHeight });
            }
          });
        }
      }
    });
    observer.observe(targetEl);
    return () => {
      if (resizeRafId !== null) {
        cancelAnimationFrame(resizeRafId);
      }
      observer.disconnect();
    };
  }, []);

  const activeXDomain = useMemo<[number, number]>(() => {
    return zoomDomain ? zoomDomain.x : xDomain;
  }, [zoomDomain, xDomain]);

  const activeYDomain = useMemo<[number, number]>(() => {
    return zoomDomain ? zoomDomain.y : yDomain;
  }, [zoomDomain, yDomain]);

  const activeDecades = useMemo<number>(() => {
    if (
      !Number.isFinite(activeXDomain[0]) ||
      !Number.isFinite(activeXDomain[1]) ||
      activeXDomain[0] <= 0 ||
      activeXDomain[1] <= activeXDomain[0]
    ) {
      return _DEFAULT_VISIBLE_DECADES;
    }
    return Math.log10(activeXDomain[1]) - Math.log10(activeXDomain[0]);
  }, [activeXDomain]);

  const activeXTicks = useMemo<number[]>(() => {
    if (!zoomDomain) return xTicks;
    return computeZoomedXTicks(activeXDomain, xTicks, breakStart, breakEnd, xDomain[0]);
  }, [zoomDomain, activeXDomain, xTicks, breakStart, breakEnd, xDomain]);

  const { activeYMajorTicks, activeYAllTicks } = useMemo(() => {
    if (!zoomDomain) {
      return { activeYMajorTicks: yMajorTicks, activeYAllTicks: yTicks };
    }
    const [minY, maxY] = activeYDomain;
    const nice = computeNiceTicks(minY, maxY, 5);
    return { activeYMajorTicks: nice.majorTicks, activeYAllTicks: nice.allTicks };
  }, [zoomDomain, activeYDomain, yMajorTicks, yTicks]);

  const yTickStep = useMemo<number>(() => {
    if (activeYMajorTicks.length >= 2) {
      let minDiff = Infinity;
      for (let i = 1; i < activeYMajorTicks.length; i++) {
        const diff = Math.abs(activeYMajorTicks[i] - activeYMajorTicks[i - 1]);
        if (Number.isFinite(diff) && diff > 0 && diff < minDiff) {
          minDiff = diff;
        }
      }
      if (Number.isFinite(minDiff) && minDiff > 0) {
        return minDiff;
      }
    }
    const span = Math.abs(activeYDomain[1] - activeYDomain[0]);
    return Number.isFinite(span) && span > 0 ? span / 4 : 1;
  }, [activeYMajorTicks, activeYDomain]);

  const minorYTicks = useMemo<number[]>(() => {
    if (!activeYAllTicks) return [];
    const ySpan = Math.abs(activeYDomain[1] - activeYDomain[0]);
    return activeYAllTicks.filter(
      t => !activeYMajorTicks.some(m => areLinearValuesClose(m, t, ySpan, _LINEAR_TICK_MATCH_TOL))
    );
  }, [activeYAllTicks, activeYMajorTicks, activeYDomain]);

  const { activeLeftAxisData, activeRightAxisData } = useMemo(() => {
    if (!zoomDomain) {
      return { activeLeftAxisData: leftAxisData, activeRightAxisData: rightAxisData };
    }
    const segments = computeAxisBreakSegments(activeXDomain, activeYDomain[0], breakStart, breakEnd);
    return { activeLeftAxisData: segments.leftSegment, activeRightAxisData: segments.rightSegment };
  }, [zoomDomain, leftAxisData, rightAxisData, activeXDomain, activeYDomain, breakStart, breakEnd]);

  const zoomedSeriesMap = useMemo<Map<string, _ZoomedSeriesData> | null>(() => {
    if (!zoomDomain) return null;
    const [minX, maxX] = activeXDomain;
    if (!Number.isFinite(minX) || !Number.isFinite(maxX) || minX <= 0 || maxX <= minX) {
      return null;
    }

    const hasValidBreak = _hasValidAxisBreak(breakStart, breakEnd);

    const leftStart = minX;
    const leftEnd = hasValidBreak ? Math.min(maxX, breakStart) : minX;
    const hasLeftSegment =
      hasValidBreak &&
      leftStart < leftEnd &&
      !areLogValuesClose(leftStart, leftEnd, _DOMAIN_REL_TOL);

    const rightStart = hasValidBreak ? Math.max(minX, breakEnd) : minX;
    const rightEnd = maxX;
    const hasRightSegment =
      rightStart < rightEnd && !areLogValuesClose(rightStart, rightEnd, _DOMAIN_REL_TOL);

    const leftXGrid: number[] = [];
    if (hasLeftSegment) {
      const logMinLeft = Math.log10(leftStart);
      const logMaxLeft = Math.log10(leftEnd);
      const leftSet = new Set<number>([leftStart, leftEnd]);
      for (let i = 0; i <= _ZOOM_LEFT_GRID_STEPS; i++) {
        leftSet.add(
          Math.pow(10, logMinLeft + (i * (logMaxLeft - logMinLeft)) / _ZOOM_LEFT_GRID_STEPS)
        );
      }
      leftXGrid.push(...Array.from(leftSet).sort((a, b) => a - b));
    }

    const rightXGrid: number[] = [];
    if (hasRightSegment) {
      const logMinRight = Math.log10(rightStart);
      const logMaxRight = Math.log10(rightEnd);
      const rightSet = new Set<number>([rightStart, rightEnd]);
      for (let i = 0; i <= _ZOOM_CURVE_GRID_STEPS; i++) {
        rightSet.add(
          Math.pow(10, logMinRight + (i * (logMaxRight - logMinRight)) / _ZOOM_CURVE_GRID_STEPS)
        );
      }
      for (const s of curveSeriesList) {
        for (const pt of s.scatterData) {
          if (
            typeof pt.actualX === "number" &&
            Number.isFinite(pt.actualX) &&
            pt.actualX >= rightStart &&
            pt.actualX <= rightEnd
          ) {
            rightSet.add(pt.actualX);
          }
        }
        const lod = s.results?.lodConc;
        if (Number.isFinite(lod) && lod >= rightStart && lod <= rightEnd) {
          rightSet.add(lod);
        }
      }
      rightXGrid.push(...Array.from(rightSet).sort((a, b) => a - b));
    }

    const map = new Map<string, _ZoomedSeriesData>();

    for (const s of curveSeriesList) {
      let leftChartData: ChartCurvePoint[] = [];
      if (hasLeftSegment) {
        const blankPred = s.results.fit.predict(0);
        const blankCI = s.results.fit.getCI
          ? s.results.fit.getCI(0)
          : { low: blankPred, high: blankPred };
        const blankTrend = Number.isFinite(blankPred) ? blankPred : undefined;
        const blankCIRange =
          Number.isFinite(blankCI.low) && Number.isFinite(blankCI.high)
            ? ([blankCI.low, blankCI.high] as [number, number])
            : undefined;
        leftChartData = leftXGrid.map(x => ({
          x,
          trend: blankTrend,
          ciRange: blankCIRange,
        }));
      }

      const rightChartData: ChartCurvePoint[] = hasRightSegment
        ? rightXGrid.map(x => {
            const pred = s.results.fit.predict(x);
            const ci = s.results.fit.getCI ? s.results.fit.getCI(x) : { low: pred, high: pred };
            return {
              x,
              trend: Number.isFinite(pred) ? pred : undefined,
              ciRange:
                Number.isFinite(ci.low) && Number.isFinite(ci.high)
                  ? ([ci.low, ci.high] as [number, number])
                  : undefined,
            };
          })
        : [];

      const lcVal = s.results.lc;
      const ldVal = s.results.ld;
      const lcLeftData: ChartLinePoint[] =
        hasLeftSegment && Number.isFinite(lcVal)
          ? [
              { x: leftStart, y: lcVal },
              { x: leftEnd, y: lcVal },
            ]
          : [];
      const lcRightData: ChartLinePoint[] =
        hasRightSegment && Number.isFinite(lcVal)
          ? [
              { x: rightStart, y: lcVal },
              { x: rightEnd, y: lcVal },
            ]
          : [];
      const ldLeftData: ChartLinePoint[] =
        hasLeftSegment && Number.isFinite(ldVal)
          ? [
              { x: leftStart, y: ldVal },
              { x: leftEnd, y: ldVal },
            ]
          : [];
      const ldRightData: ChartLinePoint[] =
        hasRightSegment && Number.isFinite(ldVal)
          ? [
              { x: rightStart, y: ldVal },
              { x: rightEnd, y: ldVal },
            ]
          : [];

      map.set(s.id, {
        leftChartData,
        rightChartData,
        lcLeftData,
        lcRightData,
        ldLeftData,
        ldRightData,
      });
    }

    return map;
  }, [zoomDomain, activeXDomain, curveSeriesList, breakStart, breakEnd]);

  const isMouseDownRef = useRef(false);
  const activeButtonRef = useRef<number | null>(null);
  const wasPanningRef = useRef(false);
  const panContextTimeoutRef = useRef<number | null>(null);
  const dragStartRef = useRef<{ px: number; py: number; clientX: number; clientY: number } | null>(
    null
  );
  const panStartRef = useRef<{
    clientX: number;
    clientY: number;
    xDomain: [number, number];
    yDomain: [number, number];
  } | null>(null);
  const dragBoxRef = useRef<DragBoxOverlayState | null>(null);
  const currentXDomainRef = useRef<[number, number]>(activeXDomain);
  const currentYDomainRef = useRef<[number, number]>(activeYDomain);
  const baseXDomainRef = useRef<[number, number]>(xDomain);

  useEffect(() => {
    dragBoxRef.current = dragBox;
  }, [dragBox]);

  useEffect(() => {
    currentXDomainRef.current = activeXDomain;
    currentYDomainRef.current = activeYDomain;
  }, [activeXDomain, activeYDomain]);

  useEffect(() => {
    baseXDomainRef.current = xDomain;
  }, [xDomain]);

  const animateToDomain = useCallback(
    (targetDomain: { x: [number, number]; y: [number, number] } | null): void => {
      if (animationRafRef.current !== null) {
        cancelAnimationFrame(animationRafRef.current);
        animationRafRef.current = null;
      }

      clearHoveredPoint();

      const startDomain: { x: [number, number]; y: [number, number] } = {
        x: [...currentXDomainRef.current] as [number, number],
        y: [...currentYDomainRef.current] as [number, number],
      };

      const endDomain: { x: [number, number]; y: [number, number] } = targetDomain ?? {
        x: [...xDomain] as [number, number],
        y: [...yDomain] as [number, number],
      };

      const yScale = Math.max(
        Math.abs(startDomain.y[1] - startDomain.y[0]),
        Math.abs(endDomain.y[1] - endDomain.y[0])
      );
      const isSameX =
        areLogValuesClose(startDomain.x[0], endDomain.x[0], _DOMAIN_REL_TOL) &&
        areLogValuesClose(startDomain.x[1], endDomain.x[1], _DOMAIN_REL_TOL);
      const isSameY =
        areLinearValuesClose(startDomain.y[0], endDomain.y[0], yScale, _DOMAIN_REL_TOL) &&
        areLinearValuesClose(startDomain.y[1], endDomain.y[1], yScale, _DOMAIN_REL_TOL);

      if (
        (isSameX && isSameY) ||
        !Number.isFinite(endDomain.x[0]) ||
        !Number.isFinite(endDomain.x[1]) ||
        endDomain.x[0] <= 0 ||
        endDomain.x[1] <= endDomain.x[0] ||
        !Number.isFinite(endDomain.y[0]) ||
        !Number.isFinite(endDomain.y[1]) ||
        endDomain.y[1] <= endDomain.y[0]
      ) {
        targetDomainRef.current = null;
        isAnimatingRef.current = false;
        setAnimatingToken(null);
        setZoomDomain(targetDomain);
        return;
      }

      const animEpoch = domainEpochRef.current.epoch;
      targetDomainRef.current = targetDomain;
      isAnimatingRef.current = true;
      setAnimatingToken(domainToken);

      const startTime = performance.now();

      const step = (currentTime: number): void => {
        if (domainEpochRef.current.epoch !== animEpoch) {
          animationRafRef.current = null;
          targetDomainRef.current = null;
          isAnimatingRef.current = false;
          return;
        }
        const elapsed = currentTime - startTime;
        const progress = Math.min(1, elapsed / _ZOOM_ANIMATION_DURATION_MS);
        const eased = easeOutCubic(progress);

        if (progress < 1) {
          const interpolated = interpolateDomain(startDomain, endDomain, eased);
          setZoomDomain(interpolated);
          animationRafRef.current = requestAnimationFrame(step);
        } else {
          animationRafRef.current = null;
          targetDomainRef.current = null;
          isAnimatingRef.current = false;
          setAnimatingToken(null);
          setZoomDomain(targetDomain);
        }
      };

      animationRafRef.current = requestAnimationFrame(step);
    },
    [xDomain, yDomain, domainToken, setZoomDomain, clearHoveredPoint]
  );

  const animateToDomainRef = useRef(animateToDomain);
  const setZoomDomainRef = useRef(setZoomDomain);

  useEffect(() => {
    animateToDomainRef.current = animateToDomain;
    setZoomDomainRef.current = setZoomDomain;
  }, [animateToDomain, setZoomDomain]);

  const resetInteraction = useCallback((): void => {
    isMouseDownRef.current = false;
    activeButtonRef.current = null;
    dragStartRef.current = null;
    panStartRef.current = null;
    dragBoxRef.current = null;
    setDragBox(null);
    setIsDragging(false);
    setIsPanning(false);
    document.body.style.cursor = "";
  }, []);

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>): void => {
    if ((e.target as HTMLElement).closest(".custom-chart-legend")) return;
    if ((e.target as HTMLElement).closest("button")) return;

    cancelAnimation();

    const area = getEffectivePlotArea();
    const svg = chartRef.current?.querySelector("svg.recharts-surface") as SVGSVGElement | null;
    if (!svg) return;

    const svgRect = svg.getBoundingClientRect();
    const px = e.clientX - svgRect.left;
    const py = e.clientY - svgRect.top;

    const inPlot =
      px >= area.x - _PLOT_HIT_PADDING_PX &&
      px <= area.x + area.width + _PLOT_HIT_PADDING_PX &&
      py >= area.y - _PLOT_HIT_PADDING_PX &&
      py <= area.y + area.height + _PLOT_HIT_PADDING_PX;
    if (!inPlot) return;

    if (e.button === 0) {
      const clampedPx = Math.max(area.x, Math.min(area.x + area.width, px));
      const clampedPy = Math.max(area.y, Math.min(area.y + area.height, py));
      dragStartRef.current = {
        px: clampedPx,
        py: clampedPy,
        clientX: e.clientX,
        clientY: e.clientY,
      };
      isMouseDownRef.current = true;
      activeButtonRef.current = 0;
    } else if (e.button === 2) {
      e.preventDefault();
      if (panContextTimeoutRef.current !== null) {
        window.clearTimeout(panContextTimeoutRef.current);
        panContextTimeoutRef.current = null;
      }
      wasPanningRef.current = true;
      panStartRef.current = {
        clientX: e.clientX,
        clientY: e.clientY,
        xDomain: activeXDomain,
        yDomain: activeYDomain,
      };
      isMouseDownRef.current = true;
      activeButtonRef.current = 2;
      clearHoveredPoint();
      setIsPanning(true);
      document.body.style.cursor = "grabbing";
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>): void => {
    if ((e.target as HTMLElement).closest(".custom-chart-legend")) return;
    if ((e.target as HTMLElement).closest("button")) return;
    if (!zoomDomain && !isAnimatingRef.current) return;
    if (isAnimatingRef.current && targetDomainRef.current === null) return;
    clearHoveredPoint();
    animateToDomain(null);
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>): void => {
    e.preventDefault();
  };

  useEffect(() => {
    const clearPanSuppressFlag = (): void => {
      wasPanningRef.current = false;
      if (panContextTimeoutRef.current !== null) {
        window.clearTimeout(panContextTimeoutRef.current);
        panContextTimeoutRef.current = null;
      }
    };

    const onMouseMove = (e: MouseEvent): void => {
      if (!isMouseDownRef.current) return;
      if (
        e.buttons === 0 ||
        (activeButtonRef.current === 0 && (e.buttons & 1) === 0) ||
        (activeButtonRef.current === 2 && (e.buttons & 2) === 0)
      ) {
        resetInteraction();
        clearPanSuppressFlag();
        return;
      }

      const area = getEffectivePlotArea();
      const svg = chartRef.current?.querySelector("svg.recharts-surface") as SVGSVGElement | null;
      if (!svg) return;
      const svgRect = svg.getBoundingClientRect();
      const frameRect = chartRef.current?.getBoundingClientRect();
      if (!frameRect) return;

      if (activeButtonRef.current === 0 && dragStartRef.current) {
        const dist = Math.hypot(
          e.clientX - dragStartRef.current.clientX,
          e.clientY - dragStartRef.current.clientY
        );
        if (dist >= _DRAG_START_THRESHOLD_PX) {
          clearHoveredPoint();
          setIsDragging(true);
          document.body.style.cursor = "crosshair";

          const svgOffsetX = svgRect.left - frameRect.left;
          const svgOffsetY = svgRect.top - frameRect.top;
          const startPx = Math.max(area.x, Math.min(area.x + area.width, dragStartRef.current.px));
          const startPy = Math.max(area.y, Math.min(area.y + area.height, dragStartRef.current.py));
          const currentPx = Math.max(
            area.x,
            Math.min(area.x + area.width, e.clientX - svgRect.left)
          );
          const currentPy = Math.max(
            area.y,
            Math.min(area.y + area.height, e.clientY - svgRect.top)
          );

          const nextBox: DragBoxOverlayState = {
            startX: svgOffsetX + startPx,
            startY: svgOffsetY + startPy,
            currentX: svgOffsetX + currentPx,
            currentY: svgOffsetY + currentPy,
            svgStartPx: startPx,
            svgStartPy: startPy,
            svgCurrentPx: currentPx,
            svgCurrentPy: currentPy,
          };
          dragBoxRef.current = nextBox;
          setDragBox(nextBox);
        }
      } else if (activeButtonRef.current === 2 && panStartRef.current) {
        e.preventDefault();
        const dx = e.clientX - panStartRef.current.clientX;
        const dy = e.clientY - panStartRef.current.clientY;
        const panned = computePannedDomain(
          panStartRef.current,
          dx,
          dy,
          area,
          baseXDomainRef.current
        );
        clearHoveredPoint();
        setZoomDomainRef.current(panned);
      }
    };

    const onMouseUp = (): void => {
      if (!isMouseDownRef.current) return;
      const area = getEffectivePlotArea();
      const finishedButton = activeButtonRef.current;

      if (finishedButton === 0 && dragBoxRef.current) {
        const nextZoom = resolveDragZoomDomain(
          dragBoxRef.current,
          area,
          currentXDomainRef.current,
          currentYDomainRef.current
        );
        if (nextZoom) {
          clearHoveredPoint();
          animateToDomainRef.current(nextZoom);
        }
      } else if (finishedButton === 2) {
        wasPanningRef.current = true;
        if (panContextTimeoutRef.current !== null) {
          window.clearTimeout(panContextTimeoutRef.current);
        }
        panContextTimeoutRef.current = window.setTimeout(() => {
          wasPanningRef.current = false;
          panContextTimeoutRef.current = null;
        }, _PAN_CONTEXT_SUPPRESS_TIMEOUT_MS);
      }

      resetInteraction();
    };

    const onWindowContextMenu = (e: MouseEvent): void => {
      if (
        wasPanningRef.current ||
        activeButtonRef.current === 2 ||
        (chartRef.current && chartRef.current.contains(e.target as Node))
      ) {
        e.preventDefault();
        clearPanSuppressFlag();
      }
    };

    const onWindowBlur = (): void => {
      resetInteraction();
      clearPanSuppressFlag();
    };

    const onVisibilityChange = (): void => {
      if (document.hidden) {
        resetInteraction();
        clearPanSuppressFlag();
      }
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape" && (isMouseDownRef.current || dragBoxRef.current !== null)) {
        resetInteraction();
        clearPanSuppressFlag();
      }
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    window.addEventListener("contextmenu", onWindowContextMenu);
    window.addEventListener("blur", onWindowBlur);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("contextmenu", onWindowContextMenu);
      window.removeEventListener("blur", onWindowBlur);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("keydown", onKeyDown);
      clearPanSuppressFlag();
      document.body.style.cursor = "";
    };
  }, [getEffectivePlotArea, resetInteraction, clearHoveredPoint]);

  const [showCI, setShowCI] = useState(true);
  const [showLc, setShowLc] = useState(true);
  const [showLd, setShowLd] = useState(true);
  const [showLodZone, setShowLodZone] = useState(true);
  const [showGrid, setShowGrid] = useState(true);

  const lodTierMap = useMemo<Map<string, number>>(() => {
    return computeLodBadgeTiers(
      curveSeriesList.map(s => ({ id: s.id, lodConc: s.results?.lodConc ?? NaN }))
    );
  }, [curveSeriesList]);

  const lodLineShapeMap = useMemo(() => {
    const isMulti = curveSeriesList.length > 1;
    const map = new Map<
      string,
      (lineProps: Omit<LodLineShapeProps, "offsetY">) => React.ReactElement<SVGElement>
    >();
    for (const s of curveSeriesList) {
      const offsetY = isMulti ? (lodTierMap.get(s.id) ?? 0) : 0;
      map.set(s.id, (lineProps: Omit<LodLineShapeProps, "offsetY">) => (
        <_CustomLodLineShape {...lineProps} offsetY={offsetY} />
      ));
    }
    return map;
  }, [curveSeriesList, lodTierMap]);

  const scatterShapeMap = useMemo(() => {
    const isSingleCurve = curveSeriesList.length === 1;
    const map = new Map<string, (dotProps: ScatterDotProps) => React.ReactElement>();
    for (const s of curveSeriesList) {
      const isDimmed = effectiveHoveredSeriesId !== null && effectiveHoveredSeriesId !== s.id;
      map.set(s.id, (dotProps: ScatterDotProps) => (
        <_CustomScatterDot
          {...dotProps}
          hoveredPoint={hoveredPoint}
          setHoveredPoint={setHoveredPoint}
          tableHoveredRowId={tableHoveredRowId}
          hoveredPointId={hoveredPoint?.id}
          seriesColor={s.color}
          isDimmed={isDimmed}
          isSingleCurve={isSingleCurve}
          isAnimating={isAnimating}
          isActiveSeries={s.isActive}
          onPointEnter={handleScatterPointEnter}
          onPointLeave={handleScatterPointLeave}
        />
      ));
    }
    return map;
  }, [
    curveSeriesList,
    effectiveHoveredSeriesId,
    hoveredPoint,
    setHoveredPoint,
    tableHoveredRowId,
    isAnimating,
    handleScatterPointEnter,
    handleScatterPointLeave,
  ]);

  const exportMetadata = useMemo<ChartExportMetadata>(() => {
    const legendItems: ChartExportLegendItem[] = [];
    if (curveSeriesList.length === 1) {
      const single = curveSeriesList[0];
      if (Number.isFinite(single.results?.lodConc) && single.results.lodConc > 0) {
        legendItems.push({ label: "LOD", color: "var(--yellow)", kind: "lc" });
      }
      if (
        showLodZone &&
        Number.isFinite(single.results?.lodCI?.low) &&
        Number.isFinite(single.results?.lodCI?.high) &&
        single.results.lodCI.high > single.results.lodCI.low
      ) {
        legendItems.push({ label: "95% CI LOD", color: "var(--yellow)", kind: "lod" });
      }
      if (showLc) {
        legendItems.push({ label: "LC", color: "var(--peach)", kind: "lc" });
      }
      if (showLd) {
        legendItems.push({ label: "LD", color: "var(--green)", kind: "ld" });
      }
      legendItems.push({ label: "Model Fit", color: single.color, kind: "curve" });
      if (showCI) {
        legendItems.push({ label: "95% CI Fit", color: single.color, kind: "ci" });
      }
      legendItems.push({ label: "Measured Data", color: "var(--red)", kind: "scatter" });
    } else {
      for (const s of curveSeriesList) {
        legendItems.push({ label: s.name, color: s.color, kind: "curve" });
      }
      if (showLc) {
        legendItems.push({ label: "LC", color: "var(--peach)", kind: "lc" });
      }
      if (showLd) {
        legendItems.push({ label: "LD", color: "var(--green)", kind: "ld" });
      }
      if (showCI) {
        legendItems.push({ label: "95% CI Fit", color: "var(--overlay1)", kind: "ci" });
      }
      if (showLodZone) {
        legendItems.push({ label: "95% CI LOD", color: "var(--overlay1)", kind: "lod" });
      }
    }
    return { title: plotTitle, legendItems };
  }, [plotTitle, curveSeriesList, showCI, showLc, showLd, showLodZone]);

  const handleDownloadSVG = (): void => {
    downloadChartAsSVG(chartRef.current, `bioassay_plot_v${APP_VERSION}.svg`, exportMetadata);
  };

  const handleDownloadPlot = (): void => {
    downloadChartAsPNG(chartRef.current, `bioassay_plot_v${APP_VERSION}.png`, exportMetadata);
  };

  const isInteracting = isDragging || isPanning || isAnimating;

  const activeZoomedEntry =
    zoomDomain && zoomedSeriesMap && activeSeries ? zoomedSeriesMap.get(activeSeries.id) : undefined;
  const activeLcLeft = activeZoomedEntry
    ? activeZoomedEntry.lcLeftData
    : (activeSeries?.lcLeftData ?? []);
  const activeLcRight = activeZoomedEntry
    ? activeZoomedEntry.lcRightData
    : (activeSeries?.lcRightData ?? []);
  const activeLdLeft = activeZoomedEntry
    ? activeZoomedEntry.ldLeftData
    : (activeSeries?.ldLeftData ?? []);
  const activeLdRight = activeZoomedEntry
    ? activeZoomedEntry.ldRightData
    : (activeSeries?.ldRightData ?? []);

  const isActiveLcVisible = Boolean(
    activeSeries &&
      showLc &&
      Number.isFinite(activeSeries.results.lc) &&
      activeSeries.results.lc >= activeYDomain[0] &&
      activeSeries.results.lc <= activeYDomain[1]
  );
  const isActiveLdVisible = Boolean(
    activeSeries &&
      showLd &&
      Number.isFinite(activeSeries.results.ld) &&
      activeSeries.results.ld >= activeYDomain[0] &&
      activeSeries.results.ld <= activeYDomain[1]
  );

  return (
    <div className="chart-card">
      <div className="chart-header">
        <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
          <h2 className="chart-title">
            {plotTitle}
            {curveSeriesList.length > 1 && (
              <span className="curve-badge">{curveSeriesList.length} curves overlaid</span>
            )}
          </h2>

          <div className="layer-toggles-bar">
            <button
              className={`layer-toggle-pill ${showCI ? "active" : ""}`}
              onClick={() => setShowCI(!showCI)}
              title="Toggle 95% Confidence Interval band"
            >
              <span className="layer-indicator-dot" style={{ backgroundColor: "var(--blue)" }} />
              <span>95% CI</span>
            </button>
            <button
              className={`layer-toggle-pill ${showLc ? "active" : ""}`}
              onClick={() => setShowLc(!showLc)}
              title="Toggle Critical Limit (LC) Decision Threshold Line"
            >
              <span className="layer-indicator-dot" style={{ backgroundColor: "var(--peach)" }} />
              <span>
                L<sub>C</sub>
              </span>
            </button>
            <button
              className={`layer-toggle-pill ${showLd ? "active" : ""}`}
              onClick={() => setShowLd(!showLd)}
              title="Toggle Detection Limit (LD) Minimum Detectable Signal Line"
            >
              <span className="layer-indicator-dot" style={{ backgroundColor: "var(--green)" }} />
              <span>
                L<sub>D</sub>
              </span>
            </button>
            <button
              className={`layer-toggle-pill ${showLodZone ? "active" : ""}`}
              onClick={() => setShowLodZone(!showLodZone)}
              title="Toggle Shaded Limit of Detection Range"
            >
              <span className="layer-indicator-dot" style={{ backgroundColor: "var(--yellow)" }} />
              <span>LOD Zone</span>
            </button>
            <button
              className={`layer-toggle-pill ${showGrid ? "active" : ""}`}
              onClick={() => setShowGrid(!showGrid)}
              title="Toggle Cartesian Grid"
            >
              <span className="layer-indicator-dot" style={{ backgroundColor: "var(--subtext0)" }} />
              <span>Grid</span>
            </button>
          </div>
        </div>

        <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
          {zoomDomain !== null && (
            <button
              className="action-btn-pill"
              onClick={() => {
                clearHoveredPoint();
                animateToDomain(null);
              }}
              title="Reset zoom to full view (or double-click chart)"
              style={{
                borderColor: "color-mix(in srgb, var(--blue) 45%, transparent)",
                color: "var(--blue)",
              }}
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                <path d="M3 3v5h5" />
              </svg>
              <span>Reset Zoom</span>
            </button>
          )}
          <button
            className="action-btn-pill"
            onClick={handleDownloadPlot}
            title="Download Publication-Ready Raster PNG Image"
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
              <circle cx="8.5" cy="8.5" r="1.5" />
              <polyline points="21 15 16 10 5 21" />
            </svg>
            <span>PNG</span>
          </button>
          <button
            className="action-btn-pill"
            onClick={handleDownloadSVG}
            title="Download High-Resolution Scalable Vector Graphics (SVG)"
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polygon points="12 2 2 7 12 12 22 7 12 2" />
              <polyline points="2 17 12 22 22 17" />
              <polyline points="2 12 12 17 22 12" />
            </svg>
            <span>SVG</span>
          </button>
        </div>
      </div>

      <div
        className={`chart-frame ${isPanning ? "panning" : ""}`}
        ref={chartRef}
        onMouseDown={handleMouseDown}
        onDoubleClick={handleDoubleClick}
        onContextMenu={handleContextMenu}
      >
        <_ChartLegend
          curveSeriesList={curveSeriesList}
          showCI={showCI}
          showLc={showLc}
          showLd={showLd}
          showLodZone={showLodZone}
          hoveredSeriesId={effectiveHoveredSeriesId}
          setHoveredSeriesId={setHoveredSeriesId}
          onSelectSeries={onSelectSeries}
        />

        <_ZoomSelectionBox dragBox={dragBox} />

        <div
          className="chart-canvas-wrap"
          ref={canvasWrapRef}
          style={{
            position: "relative",
            flex: "1 1 0px",
            minHeight: 0,
            width: "100%",
            height: "100%",
          }}
        >
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart
              accessibilityLayer={false}
              margin={{ top: 24, right: 35, left: _CHART_MARGIN_LEFT_PX, bottom: 35 }}
            >
              <PlotAreaWatcher onPlotArea={handlePlotArea} />

              {showGrid && (
                <CartesianGrid
                  strokeDasharray="3 3"
                  stroke="var(--border-subtle)"
                  vertical={false}
                  horizontalValues={activeYMajorTicks}
                  opacity={0.6}
                />
              )}

              <XAxis
                dataKey="x"
                type="number"
                scale="log"
                domain={activeXDomain}
                allowDataOverflow={true}
                stroke="var(--subtext1)"
                ticks={activeXTicks}
                interval={0}
                tickLine={false}
                axisLine={false}
                tick={
                  <CustomXAxisTick
                    zeroX={xDomain[0]}
                    breakStart={breakStart}
                    breakEnd={breakEnd}
                    isZoomed={zoomDomain !== null || isAnimating}
                    decades={activeDecades}
                  />
                }
                label={{
                  value: xAxisLabel,
                  position: "bottom",
                  fill: "var(--subtext1)",
                  fontSize: 11.5,
                  fontWeight: 600,
                  offset: 25,
                  fontFamily: "'Plus Jakarta Sans', sans-serif",
                }}
              />
              <YAxis
                width={_Y_AXIS_WIDTH_PX}
                stroke="var(--subtext1)"
                strokeWidth={1.2}
                domain={activeYDomain}
                ticks={activeYMajorTicks}
                interval={0}
                tickMargin={0}
                allowDataOverflow={true}
                tickLine={false}
                tick={<_CustomYAxisTick tickStep={yTickStep} />}
                label={{
                  value: yAxisLabel,
                  angle: -90,
                  position: "insideLeft",
                  fill: "var(--subtext1)",
                  fontSize: 11.5,
                  fontWeight: 600,
                  offset: -10,
                  style: { textAnchor: "middle" },
                  fontFamily: "'Plus Jakarta Sans', sans-serif",
                }}
              />
              <Tooltip
                isAnimationActive={false}
                filterNull={false}
                content={
                  <_CustomTooltip
                    curveSeriesList={curveSeriesList}
                    zeroX={xDomain[0]}
                    breakStart={breakStart}
                    breakEnd={breakEnd}
                    hoveredPoint={hoveredPoint}
                    isInteracting={isInteracting}
                  />
                }
                cursor={
                  isInteracting
                    ? false
                    : { stroke: "var(--indigo)", strokeDasharray: "4 4", strokeWidth: 1.5, opacity: 0.7 }
                }
              />

              {minorYTicks.map(tick => (
                <ReferenceLine
                  key={`minor-y-${tick}`}
                  y={tick}
                  stroke="none"
                  label={<_CustomMinorYAxisTickLabel />}
                />
              ))}

              {showCI &&
                orderedCurveSeriesList.map(s => {
                  const isDimmed =
                    effectiveHoveredSeriesId !== null && effectiveHoveredSeriesId !== s.id;
                  const isFocused = activeSeries?.id === s.id;
                  const fillOp = isDimmed ? 0.03 : isFocused ? 0.14 : 0.08;
                  const zEntry = zoomDomain && zoomedSeriesMap ? zoomedSeriesMap.get(s.id) : undefined;
                  const leftData = zEntry ? zEntry.leftChartData : s.leftChartData;
                  const rightData = zEntry ? zEntry.rightChartData : s.rightChartData;
                  return (
                    <React.Fragment key={`ci-band-${s.id}`}>
                      {leftData.length > 0 && (
                        <Area
                          data={leftData}
                          dataKey="ciRange"
                          stroke="none"
                          fill={s.color}
                          fillOpacity={fillOp}
                          activeDot={false}
                          isAnimationActive={false}
                          legendType="none"
                          tooltipType="none"
                          style={{ pointerEvents: "none" }}
                        />
                      )}
                      {rightData.length > 0 && (
                        <Area
                          data={rightData}
                          dataKey="ciRange"
                          stroke="none"
                          fill={s.color}
                          fillOpacity={fillOp}
                          activeDot={false}
                          isAnimationActive={false}
                          legendType="none"
                          tooltipType="none"
                          style={{ pointerEvents: "none" }}
                        />
                      )}
                    </React.Fragment>
                  );
                })}

              {showLodZone &&
                orderedCurveSeriesList
                  .filter(
                    s =>
                      Number.isFinite(s.results?.lodCI?.low) &&
                      Number.isFinite(s.results?.lodCI?.high) &&
                      s.results.lodCI.high > s.results.lodCI.low &&
                      s.results.lodCI.high >= activeXDomain[0] &&
                      s.results.lodCI.low <= activeXDomain[1]
                  )
                  .map(s => {
                    const isDimmed =
                      effectiveHoveredSeriesId !== null && effectiveHoveredSeriesId !== s.id;
                    const isFocused = activeSeries?.id === s.id;
                    const fillOp = isDimmed ? 0.03 : isFocused ? 0.14 : 0.07;
                    const isMulti = curveSeriesList.length > 1;
                    const lodColor = isMulti ? s.color : "var(--yellow)";
                    return (
                      <ReferenceArea
                        key={`lod-zone-${s.id}`}
                        x1={s.results.lodCI.low}
                        x2={s.results.lodCI.high}
                        fill={lodColor}
                        fillOpacity={fillOp}
                        strokeOpacity={0}
                        ifOverflow="hidden"
                        style={{ pointerEvents: "none" }}
                      />
                    );
                  })}

              {activeSeries && (
                <>
                  {isActiveLcVisible && (
                    <>
                      {activeLcLeft.length > 0 && (
                        <Line
                          data={activeLcLeft}
                          dataKey="y"
                          stroke="var(--peach)"
                          strokeOpacity={0.65}
                          strokeDasharray="4 4"
                          dot={false}
                          activeDot={false}
                          isAnimationActive={false}
                          legendType="none"
                          tooltipType="none"
                          style={{ pointerEvents: "none" }}
                        />
                      )}
                      {activeLcRight.length > 0 && (
                        <Line
                          data={activeLcRight}
                          dataKey="y"
                          stroke="var(--peach)"
                          strokeOpacity={0.65}
                          strokeDasharray="4 4"
                          dot={false}
                          activeDot={false}
                          isAnimationActive={false}
                          legendType="none"
                          tooltipType="none"
                          style={{ pointerEvents: "none" }}
                        />
                      )}
                      <ReferenceLine
                        y={activeSeries.results.lc}
                        stroke="none"
                        label={
                          <CustomLcLabel
                            isDecreasing={activeSeries.results.isDecreasing}
                            ownValue={activeSeries.results.lc}
                            otherValue={activeSeries.results.ld}
                            otherVisible={isActiveLdVisible}
                            yDomain={activeYDomain}
                          />
                        }
                        style={{ pointerEvents: "none" }}
                      />
                    </>
                  )}
                  {isActiveLdVisible && (
                    <>
                      {activeLdLeft.length > 0 && (
                        <Line
                          data={activeLdLeft}
                          dataKey="y"
                          stroke="var(--green)"
                          strokeOpacity={0.65}
                          strokeDasharray="4 4"
                          dot={false}
                          activeDot={false}
                          isAnimationActive={false}
                          legendType="none"
                          tooltipType="none"
                          style={{ pointerEvents: "none" }}
                        />
                      )}
                      {activeLdRight.length > 0 && (
                        <Line
                          data={activeLdRight}
                          dataKey="y"
                          stroke="var(--green)"
                          strokeOpacity={0.65}
                          strokeDasharray="4 4"
                          dot={false}
                          activeDot={false}
                          isAnimationActive={false}
                          legendType="none"
                          tooltipType="none"
                          style={{ pointerEvents: "none" }}
                        />
                      )}
                      <ReferenceLine
                        y={activeSeries.results.ld}
                        stroke="none"
                        label={
                          <CustomLdLabel
                            isDecreasing={activeSeries.results.isDecreasing}
                            ownValue={activeSeries.results.ld}
                            otherValue={activeSeries.results.lc}
                            otherVisible={isActiveLcVisible}
                            yDomain={activeYDomain}
                          />
                        }
                        style={{ pointerEvents: "none" }}
                      />
                    </>
                  )}
                </>
              )}

              {orderedCurveSeriesList.map(s => {
                const isDimmed =
                  effectiveHoveredSeriesId !== null && effectiveHoveredSeriesId !== s.id;
                const isFocused = activeSeries?.id === s.id;
                const zEntry = zoomDomain && zoomedSeriesMap ? zoomedSeriesMap.get(s.id) : undefined;
                const leftData = zEntry ? zEntry.leftChartData : s.leftChartData;
                const rightData = zEntry ? zEntry.rightChartData : s.rightChartData;
                return (
                  <React.Fragment key={`series-trend-${s.id}`}>
                    {leftData.length > 0 && (
                      <Line
                        data={leftData}
                        dataKey="trend"
                        stroke={s.color}
                        strokeWidth={isFocused ? 3 : 2.2}
                        strokeOpacity={isDimmed ? 0.25 : 1}
                        dot={false}
                        activeDot={false}
                        isAnimationActive={false}
                        legendType="none"
                        style={{ pointerEvents: "none" }}
                      />
                    )}
                    {rightData.length > 0 && (
                      <Line
                        data={rightData}
                        dataKey="trend"
                        stroke={s.color}
                        strokeWidth={isFocused ? 3 : 2.2}
                        strokeOpacity={isDimmed ? 0.25 : 1}
                        dot={false}
                        activeDot={false}
                        isAnimationActive={false}
                        legendType="none"
                        style={{ pointerEvents: "none" }}
                      />
                    )}
                  </React.Fragment>
                );
              })}

              {orderedCurveSeriesList
                .filter(
                  s =>
                    Number.isFinite(s.results?.lodConc) &&
                    s.results.lodConc > 0 &&
                    s.results.lodConc >= activeXDomain[0] &&
                    s.results.lodConc <= activeXDomain[1]
                )
                .map(s => {
                  const isDimmed =
                    effectiveHoveredSeriesId !== null && effectiveHoveredSeriesId !== s.id;
                  const isFocused = activeSeries?.id === s.id;
                  const isMulti = curveSeriesList.length > 1;
                  const lodColor = isMulti ? s.color : "var(--yellow)";

                  return (
                    <ReferenceLine
                      key={`lod-line-${s.id}`}
                      x={s.results.lodConc}
                      stroke={lodColor}
                      strokeWidth={isFocused ? 2.2 : 1.4}
                      strokeDasharray="4 4"
                      strokeOpacity={isDimmed ? 0.2 : isFocused ? 1 : 0.75}
                      shape={lodLineShapeMap.get(s.id)}
                      style={{ pointerEvents: "none" }}
                    />
                  );
                })}

              {orderedCurveSeriesList.map(s => (
                <Scatter
                  key={`series-scatter-${s.id}`}
                  data={s.scatterData}
                  dataKey="y"
                  isAnimationActive={false}
                  legendType="none"
                  tooltipType="none"
                  shape={scatterShapeMap.get(s.id)}
                />
              ))}

              {orderedCurveSeriesList
                .filter(
                  s =>
                    Number.isFinite(s.results?.lodConc) &&
                    s.results.lodConc > 0 &&
                    s.results.lodConc >= activeXDomain[0] &&
                    s.results.lodConc <= activeXDomain[1]
                )
                .map(s => {
                  const isDimmed =
                    effectiveHoveredSeriesId !== null && effectiveHoveredSeriesId !== s.id;
                  const isMulti = curveSeriesList.length > 1;
                  const lodColor = isMulti ? s.color : "var(--yellow)";
                  const offsetY = isMulti ? (lodTierMap.get(s.id) ?? 0) : 0;

                  return (
                    <ReferenceLine
                      key={`lod-label-${s.id}`}
                      x={s.results.lodConc}
                      zIndex={_LOD_LABEL_Z_INDEX}
                      stroke="none"
                      label={
                        <CustomLodLabel
                          labelText={isMulti ? `LOD (${s.name})` : "LOD"}
                          color={lodColor}
                          offsetY={offsetY}
                          opacity={isDimmed ? 0.25 : 1}
                        />
                      }
                      style={{ pointerEvents: "none" }}
                    />
                  );
                })}

              {activeLeftAxisData.length > 0 && (
                <Line
                  data={activeLeftAxisData}
                  dataKey="y"
                  zIndex={_CUSTOM_X_AXIS_Z_INDEX}
                  stroke="var(--subtext1)"
                  strokeWidth={1.2}
                  dot={false}
                  activeDot={false}
                  isAnimationActive={false}
                  legendType="none"
                  tooltipType="none"
                  style={{ pointerEvents: "none" }}
                />
              )}
              {activeRightAxisData.length > 0 && (
                <Line
                  data={activeRightAxisData}
                  dataKey="y"
                  zIndex={_CUSTOM_X_AXIS_Z_INDEX}
                  stroke="var(--subtext1)"
                  strokeWidth={1.2}
                  dot={false}
                  activeDot={false}
                  isAnimationActive={false}
                  legendType="none"
                  tooltipType="none"
                  style={{ pointerEvents: "none" }}
                />
              )}
            </ComposedChart>
          </ResponsiveContainer>

          <_ScatterPointTooltip
            hoveredPoint={hoveredPoint}
            isInteracting={isInteracting}
            chartWidth={chartSize.width}
            chartHeight={chartSize.height}
          />
        </div>
      </div>
    </div>
  );
};
