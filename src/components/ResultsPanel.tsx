import React, { useState, useMemo } from "react";
import { type AdvancedLoDResult } from "../utils/calculations";
import { type AssaySeries, type FitMethod } from "../constants";
import { getParameterDisplayLabel } from "../utils/fitting";
import {
  extractUnitFromAxisLabel,
  formatAdaptiveNumber,
  formatCIRange,
  formatParameterValue,
  getModelDisplayLabel,
  shouldUseScientificNotation,
} from "../utils/formatters";
import {
  sortLeaderboardItems,
  type LeaderboardSortField,
  type SeriesLeaderboardEntry,
} from "../utils/reportExporters";
import { ScientificDisplay } from "./ScientificDisplay";

/** Minimum coefficient of determination (`R²`) highlighted in green as high-quality fit. */
const _HIGH_QUALITY_R2_THRESHOLD = 0.99;

/** Upper absolute value bound at or above which fitted model parameters render in scientific notation. */
const _PARAMETER_SCIENTIFIC_UPPER_BOUND = 1000;

/** Lower positive value bound below which fitted model parameters render in scientific notation. */
const _PARAMETER_SCIENTIFIC_LOWER_BOUND = 0.01;

/**
 * Backward-compatible alias for a single curve entry in the comparative sensitivity leaderboard.
 */
export type SeriesLeaderboardItem = SeriesLeaderboardEntry;

/**
 * Props for the `ResultsPanel` component displaying the multi-curve sensitivity leaderboard,
 * Limit of Detection hero card, model comparison table, statistical limits, and export actions.
 */
export interface ResultsPanelProps {
  activeSeries: AssaySeries;
  activeResults: AdvancedLoDResult;
  pendingSeriesName?: string;
  leaderboardItems: SeriesLeaderboardItem[];
  onSelectSeries: (id: string) => void;
  xAxisLabel: string;
  fitMethod: FitMethod;
  setFitMethod: (val: FitMethod) => void;
  handleCopyMetrics: () => void;
  handleExportCSV: () => void;
  hiddenActiveSeriesName?: string;
  onShowSeries?: (id: string) => void;
  isActiveSeriesHidden?: boolean;
  copyStatusMessage?: string | null;
}

/**
 * Shared inline button reset styles for accessible interactive `<th>` sort triggers.
 */
const _SORT_HEADER_BTN_STYLE: React.CSSProperties = {
  background: "none",
  border: "none",
  padding: 0,
  margin: 0,
  color: "inherit",
  font: "inherit",
  textTransform: "inherit",
  letterSpacing: "inherit",
  cursor: "pointer",
  display: "inline-flex",
  alignItems: "center",
  gap: "3px",
  whiteSpace: "nowrap",
};

/**
 * Right-hand analytical results panel presenting the multi-curve sensitivity leaderboard,
 * estimated Limit of Detection (LOD) with 95% confidence interval, fitted model parameters,
 * AICc/R² model evaluation table, and Currie (1968) / Holstein et al. (2015) statistical limits.
 */
export const ResultsPanel: React.FC<ResultsPanelProps> = ({
  activeSeries,
  activeResults,
  pendingSeriesName,
  leaderboardItems,
  onSelectSeries,
  xAxisLabel,
  fitMethod,
  setFitMethod,
  handleCopyMetrics,
  handleExportCSV,
  hiddenActiveSeriesName,
  onShowSeries,
  isActiveSeriesHidden = false,
  copyStatusMessage = null,
}: ResultsPanelProps): React.ReactElement => {
  const [isStatsExpanded, setIsStatsExpanded] = useState<boolean>(false);
  const [sortField, setSortField] = useState<LeaderboardSortField | null>("lod");
  const [isSortAscending, setIsSortAscending] = useState<boolean>(true);
  const isMultiCurve = leaderboardItems.length > 1;

  const activeSeriesDisplayName =
    activeSeries.name.trim() || "Untitled Curve";
  const pendingDisplayName =
    pendingSeriesName !== undefined
      ? pendingSeriesName.trim() || "Untitled Curve"
      : undefined;

  const shouldShowHiddenBanner = Boolean(
    hiddenActiveSeriesName !== undefined || isActiveSeriesHidden
  );
  const hiddenCurveDisplayName =
    (hiddenActiveSeriesName ?? activeSeries.name).trim() || "Untitled Curve";

  const hiddenCurveIdToShow = useMemo((): string | undefined => {
    if (!shouldShowHiddenBanner) return undefined;
    if (hiddenActiveSeriesName !== undefined) {
      const matchedByName = leaderboardItems.find(
        (item) =>
          item.visible === false &&
          (item.name === hiddenActiveSeriesName ||
            (item.name.trim() || "Untitled Curve") === hiddenCurveDisplayName)
      );
      if (matchedByName) return matchedByName.id;
    }
    return (
      leaderboardItems.find((item) => item.visible === false)?.id ??
      activeSeries.id
    );
  }, [
    shouldShowHiddenBanner,
    hiddenActiveSeriesName,
    hiddenCurveDisplayName,
    leaderboardItems,
    activeSeries.id,
  ]);

  const handleSort = (field: LeaderboardSortField): void => {
    if (sortField === field) {
      setIsSortAscending((prev) => !prev);
    } else {
      setSortField(field);
      // Default first-click sort descending for R² (highest fit) and fold (highest sensitivity)
      setIsSortAscending(field !== "r2" && field !== "fold");
    }
  };

  const getAriaSort = (
    field: LeaderboardSortField
  ): "ascending" | "descending" | "none" => {
    if (sortField !== field) return "none";
    return isSortAscending ? "ascending" : "descending";
  };

  const sortedLeaderboard = useMemo((): SeriesLeaderboardItem[] => {
    return sortLeaderboardItems(leaderboardItems, sortField, isSortAscending);
  }, [leaderboardItems, sortField, isSortAscending]);

  const cleanUnit = useMemo((): string => {
    return extractUnitFromAxisLabel(xAxisLabel);
  }, [xAxisLabel]);

  const hasValidR2 = Number.isFinite(activeResults.fit.metrics.r2);
  const hasValidAicc = Number.isFinite(activeResults.fit.metrics.aicc);
  const isCopyError = Boolean(
    copyStatusMessage && /fail|error|unavailable/i.test(copyStatusMessage)
  );

  return (
    <div className="results-side-panel">
      {shouldShowHiddenBanner && (
        <div
          role="status"
          style={{
            padding: "10px 14px",
            borderRadius: "var(--radius-md)",
            backgroundColor:
              "color-mix(in srgb, var(--yellow) 12%, var(--surface0))",
            border: "1px solid color-mix(in srgb, var(--yellow) 45%, transparent)",
            fontSize: "0.76rem",
            color: "var(--text)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "10px",
            flexShrink: 0,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
            <span aria-hidden="true" style={{ fontSize: "0.9rem", flexShrink: 0 }}>
              👁️
            </span>
            <span style={{ lineHeight: 1.35 }}>
              {hiddenActiveSeriesName !== undefined ? (
                <>
                  Active curve <strong>&apos;{hiddenCurveDisplayName}&apos;</strong> is
                  hidden · Showing <strong>&apos;{activeSeriesDisplayName}&apos;</strong>
                </>
              ) : (
                <>
                  Active curve <strong>&apos;{hiddenCurveDisplayName}&apos;</strong> is
                  hidden on plot
                </>
              )}
            </span>
          </div>
          {onShowSeries && hiddenCurveIdToShow && (
            <button
              type="button"
              className="action-btn-pill"
              onClick={(): void => onShowSeries(hiddenCurveIdToShow)}
              style={{
                padding: "4px 10px",
                borderRadius: "var(--radius-pill)",
                fontSize: "0.7rem",
                fontWeight: 700,
                flexShrink: 0,
              }}
            >
              Show
            </button>
          )}
        </div>
      )}

      {pendingDisplayName && (
        <div
          role="status"
          style={{
            padding: "10px 14px",
            borderRadius: "var(--radius-md)",
            backgroundColor:
              "color-mix(in srgb, var(--indigo) 8%, var(--surface0))",
            border: "1px dashed var(--indigo)",
            fontSize: "0.76rem",
            color: "var(--subtext1)",
            display: "flex",
            alignItems: "center",
            gap: "8px",
            flexShrink: 0,
          }}
        >
          <span aria-hidden="true" style={{ fontSize: "0.9rem" }}>
            ✏️
          </span>
          <span>
            Editing <strong>{pendingDisplayName}</strong> in sidebar · Displaying{" "}
            <strong>{activeSeriesDisplayName}</strong>
          </span>
        </div>
      )}

      {/* SECTION 0: MULTI-CURVE COMPARATIVE LEADERBOARD */}
      {isMultiCurve && (
        <div className="stats-card">
          <div
            style={{
              padding: "12px 16px",
              borderBottom: "1px solid var(--border-subtle)",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: "10px",
            }}
          >
            <h3
              style={{
                margin: 0,
                color: "var(--text)",
                fontSize: "0.8rem",
                fontWeight: 700,
                display: "flex",
                alignItems: "center",
                gap: "8px",
                minWidth: 0,
                whiteSpace: "nowrap",
              }}
            >
              <span aria-hidden="true">🏆</span> Sensitivity Leaderboard
            </h3>
            <span
              style={{
                fontSize: "0.68rem",
                color: "var(--subtext0)",
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              Click column to sort
            </span>
          </div>

          <div className="comparison-table-wrapper">
            <table className="comparison-table">
              <thead>
                <tr>
                  <th aria-sort={getAriaSort("name")} style={{ whiteSpace: "nowrap" }}>
                    <button
                      type="button"
                      onClick={(): void => handleSort("name")}
                      style={_SORT_HEADER_BTN_STYLE}
                      title="Sort by curve name"
                    >
                      <span>Curve</span>
                      {sortField === "name" && (
                        <span aria-hidden="true">
                          {isSortAscending ? "▲" : "▼"}
                        </span>
                      )}
                    </button>
                  </th>
                  <th
                    aria-sort={getAriaSort("model")}
                    style={{ whiteSpace: "nowrap", textAlign: "center" }}
                  >
                    <button
                      type="button"
                      onClick={(): void => handleSort("model")}
                      style={{ ..._SORT_HEADER_BTN_STYLE, margin: "0 auto" }}
                      title="Sort by model"
                    >
                      <span>Model</span>
                      {sortField === "model" && (
                        <span aria-hidden="true">
                          {isSortAscending ? "▲" : "▼"}
                        </span>
                      )}
                    </button>
                  </th>
                  <th aria-sort={getAriaSort("lod")} style={{ whiteSpace: "nowrap" }}>
                    <button
                      type="button"
                      onClick={(): void => handleSort("lod")}
                      style={_SORT_HEADER_BTN_STYLE}
                      title="Sort by LOD (lowest concentration first)"
                    >
                      <span>LOD</span>
                      {sortField === "lod" && (
                        <span aria-hidden="true">
                          {isSortAscending ? "▲" : "▼"}
                        </span>
                      )}
                    </button>
                  </th>
                  <th aria-sort={getAriaSort("r2")} style={{ whiteSpace: "nowrap" }}>
                    <button
                      type="button"
                      onClick={(): void => handleSort("r2")}
                      style={_SORT_HEADER_BTN_STYLE}
                      title="Sort by R² goodness-of-fit (highest first)"
                    >
                      <span>R²</span>
                      {sortField === "r2" && (
                        <span aria-hidden="true">
                          {isSortAscending ? "▲" : "▼"}
                        </span>
                      )}
                    </button>
                  </th>
                  <th aria-sort={getAriaSort("fold")} style={{ whiteSpace: "nowrap" }}>
                    <button
                      type="button"
                      onClick={(): void => handleSort("fold")}
                      style={_SORT_HEADER_BTN_STYLE}
                      title="Sort by relative sensitivity vs Reference (highest sensitivity first)"
                    >
                      <span>vs Ref</span>
                      {sortField === "fold" && (
                        <span aria-hidden="true">
                          {isSortAscending ? "▲" : "▼"}
                        </span>
                      )}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                {sortedLeaderboard.map(
                  (item: SeriesLeaderboardItem): React.ReactElement => {
                    const itemDisplayName =
                      item.name.trim() || "Untitled Curve";
                    const isHidden = item.visible === false;
                    return (
                      <tr
                        key={item.id}
                        tabIndex={0}
                        aria-current={item.isActive ? "true" : undefined}
                        onClick={(): void => onSelectSeries(item.id)}
                        onKeyDown={(
                          event: React.KeyboardEvent<HTMLTableRowElement>
                        ): void => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            onSelectSeries(item.id);
                          }
                        }}
                        className={item.isActive ? "selected-row" : ""}
                        style={{
                          cursor: "pointer",
                          transition: "all 0.15s ease-in-out",
                        }}
                        title={`Click to inspect ${itemDisplayName}${isHidden ? " (hidden on plot)" : ""}`}
                      >
                        <td
                          style={{
                            fontWeight: 700,
                            padding: "7px 8px",
                            whiteSpace: "nowrap",
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: "6px",
                            }}
                          >
                            <span
                              aria-hidden="true"
                              style={{
                                width: "8px",
                                height: "8px",
                                borderRadius: "50%",
                                backgroundColor: item.color,
                                opacity: isHidden ? 0.45 : 1,
                                flexShrink: 0,
                              }}
                            />
                            <span
                              style={{
                                color: item.isActive
                                  ? "var(--text)"
                                  : "var(--subtext1)",
                                opacity: isHidden ? 0.72 : 1,
                                whiteSpace: "nowrap",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                maxWidth: isHidden ? "68px" : "90px",
                              }}
                              title={itemDisplayName}
                            >
                              {itemDisplayName}
                            </span>
                            {isHidden && (
                              <span
                                className="hidden-series-badge"
                                title="Curve is hidden on plot (included in Reference comparison)"
                              >
                                Hidden
                              </span>
                            )}
                            {item.isActive && (
                              <span
                                aria-hidden="true"
                                style={{
                                  fontSize: "0.65rem",
                                  color: item.color,
                                  flexShrink: 0,
                                }}
                              >
                                ●
                              </span>
                            )}
                          </div>
                        </td>
                        <td
                          style={{
                            whiteSpace: "nowrap",
                            textAlign: "center",
                            fontSize: "0.72rem",
                            fontWeight: 600,
                            color: "var(--subtext1)",
                          }}
                        >
                          {item.results.fit.method.toUpperCase()}
                        </td>
                        <td
                          style={{
                            whiteSpace: "nowrap",
                            fontWeight: 700,
                            color: "var(--yellow)",
                          }}
                        >
                          <ScientificDisplay
                            value={item.results.lodConc}
                            precision={2}
                          />
                        </td>
                        <td
                          style={{
                            whiteSpace: "nowrap",
                            fontWeight: 600,
                            color: "var(--text)",
                          }}
                        >
                          {Number.isFinite(item.results.fit.metrics.r2)
                            ? item.results.fit.metrics.r2.toFixed(3)
                            : "—"}
                        </td>
                        <td
                          style={{
                            whiteSpace: "nowrap",
                            fontSize: "0.72rem",
                            fontWeight: 600,
                            color: item.foldChangeVsRef.includes("higher")
                              ? "var(--green)"
                              : item.foldChangeVsRef.includes("lower")
                                ? "var(--peach)"
                                : "var(--subtext0)",
                          }}
                        >
                          {item.foldChangeVsRef}
                        </td>
                      </tr>
                    );
                  }
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SECTION 1: MODERN BIOTECH HERO METRIC CARD (Limit of Detection) */}
      <div className="stats-card hero-card">
        {/* Header */}
        <div
          style={{
            padding: "12px 16px",
            borderBottom: "1px solid var(--border-subtle)",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "8px",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              minWidth: 0,
            }}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="var(--yellow)"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ flexShrink: 0 }}
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="10" />
              <line x1="22" y1="12" x2="18" y2="12" />
              <line x1="6" y1="12" x2="2" y2="12" />
              <line x1="12" y1="6" x2="12" y2="2" />
              <line x1="12" y1="22" x2="12" y2="18" />
            </svg>
            <span
              style={{
                fontSize: "0.82rem",
                color: "var(--text)",
                fontWeight: 700,
                letterSpacing: "-0.01em",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
              title={
                isMultiCurve
                  ? `${activeSeriesDisplayName} · Limit of Detection`
                  : "Limit of Detection (LOD)"
              }
            >
              {isMultiCurve
                ? `${activeSeriesDisplayName} · Limit of Detection`
                : "Limit of Detection (LOD)"}
            </span>
          </div>
          <span
            style={{
              fontSize: "0.7rem",
              padding: "3px 10px",
              borderRadius: "var(--radius-pill)",
              backgroundColor:
                "color-mix(in srgb, var(--blue) 12%, transparent)",
              border:
                "1px solid color-mix(in srgb, var(--blue) 25%, transparent)",
              color: "var(--indigo)",
              fontWeight: 700,
              whiteSpace: "nowrap",
              flexShrink: 0,
            }}
          >
            {getModelDisplayLabel(activeResults.fit.method)}
          </span>
        </div>

        {/* Card Body */}
        <div
          style={{
            padding: "16px 16px 22px 16px",
            display: "flex",
            flexDirection: "column",
            gap: "14px",
          }}
        >
          <div>
            <div
              style={{
                fontSize: "0.72rem",
                color: "var(--subtext0)",
                fontWeight: 600,
                marginBottom: "4px",
              }}
            >
              Estimated Detection Threshold
            </div>

            <div
              style={{
                display: "flex",
                alignItems: "baseline",
                gap: "6px",
                flexWrap: "wrap",
              }}
            >
              <span className="hero-value">
                <ScientificDisplay
                  value={activeResults.lodConc}
                  precision={3}
                  unit={cleanUnit}
                />
              </span>
            </div>

            {Number.isFinite(activeResults.lodConc) &&
            Number.isFinite(activeResults.lodCI.low) &&
            Number.isFinite(activeResults.lodCI.high) ? (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  fontSize: "0.76rem",
                  color: "var(--subtext0)",
                  marginTop: "8px",
                  flexWrap: "wrap",
                }}
              >
                <span>95% Confidence Interval:</span>
                <span className="hero-ci-pill">
                  {formatCIRange(
                    activeResults.lodCI.low,
                    activeResults.lodCI.high,
                    3
                  )}
                  {cleanUnit && (
                    <span
                      style={{ marginLeft: "4px", color: "var(--subtext0)" }}
                    >
                      {cleanUnit}
                    </span>
                  )}
                </span>
              </div>
            ) : Number.isFinite(activeResults.lodConc) ? (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  fontSize: "0.76rem",
                  color: "var(--subtext0)",
                  marginTop: "8px",
                  flexWrap: "wrap",
                }}
              >
                <span className="hero-ci-pill">95% CI: N/A</span>
              </div>
            ) : (
              <div
                style={{
                  fontSize: "0.72rem",
                  color: "var(--red)",
                  marginTop: "6px",
                  backgroundColor:
                    "color-mix(in srgb, var(--red) 10%, transparent)",
                  padding: "6px 10px",
                  borderRadius: "var(--radius-sm)",
                }}
              >
                ⚠️ Detection limit signal (
                {formatAdaptiveNumber(activeResults.ld, 3)}) falls outside assay
                dynamic range
              </div>
            )}
          </div>

          {/* Three Modern Metric KPI Sub-Cards */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr 1fr",
              gap: "8px",
              marginTop: "2px",
            }}
          >
            <div
              style={{
                backgroundColor: "var(--surface0)",
                borderRadius: "var(--radius-md)",
                padding: "10px 12px",
                border: "1px solid var(--border-subtle)",
                display: "flex",
                flexDirection: "column",
                gap: "3px",
              }}
            >
              <span
                style={{
                  fontSize: "0.65rem",
                  color: "var(--subtext0)",
                  fontWeight: 600,
                }}
              >
                Fit Quality (R²)
              </span>
              <span
                style={{
                  fontSize: "1.1rem",
                  fontWeight: 800,
                  color:
                    hasValidR2 &&
                    activeResults.fit.metrics.r2 >= _HIGH_QUALITY_R2_THRESHOLD
                      ? "var(--green)"
                      : "var(--text)",
                }}
                className="tabular-nums"
              >
                {hasValidR2 ? activeResults.fit.metrics.r2.toFixed(4) : "—"}
              </span>
            </div>
            <div
              style={{
                backgroundColor: "var(--surface0)",
                borderRadius: "var(--radius-md)",
                padding: "10px 12px",
                border: "1px solid var(--border-subtle)",
                display: "flex",
                flexDirection: "column",
                gap: "3px",
              }}
            >
              <span
                style={{
                  fontSize: "0.65rem",
                  color: "var(--subtext0)",
                  fontWeight: 600,
                }}
              >
                AICc Score
              </span>
              <span
                style={{
                  fontSize: "1.1rem",
                  fontWeight: 800,
                  color: "var(--text)",
                }}
                className="tabular-nums"
              >
                {hasValidAicc
                  ? formatAdaptiveNumber(activeResults.fit.metrics.aicc, 1)
                  : "—"}
              </span>
            </div>
            <div
              style={{
                backgroundColor: "var(--surface0)",
                borderRadius: "var(--radius-md)",
                padding: "10px 12px",
                border: "1px solid var(--border-subtle)",
                display: "flex",
                flexDirection: "column",
                gap: "3px",
              }}
            >
              <span
                style={{
                  fontSize: "0.65rem",
                  color: "var(--subtext0)",
                  fontWeight: 600,
                }}
              >
                Standards (n)
              </span>
              <span
                style={{
                  fontSize: "1.1rem",
                  fontWeight: 800,
                  color: "var(--text)",
                }}
                className="tabular-nums"
              >
                {activeResults.fit.actualX.length}
              </span>
            </div>
          </div>

          {/* Micro-grid of fitted parameters */}
          <div
            style={{
              paddingTop: "12px",
              borderTop: "1px solid var(--border-subtle)",
              paddingBottom: "4px",
            }}
          >
            <div
              style={{
                fontSize: "0.68rem",
                color: "var(--subtext0)",
                fontWeight: 700,
                marginBottom: "8px",
              }}
            >
              Model Fit Parameters
            </div>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: "7px 8px",
              }}
            >
              {Object.entries(activeResults.fit.parameters).map(
                ([paramName, paramValue]): React.ReactElement => {
                  const displayLabel = getParameterDisplayLabel(
                    paramName,
                    activeResults.fit
                  ).replace("EC50", "EC₅₀");
                  const isFiniteParam = Number.isFinite(paramValue);
                  const useScientific =
                    isFiniteParam &&
                    shouldUseScientificNotation(
                      paramValue,
                      _PARAMETER_SCIENTIFIC_UPPER_BOUND,
                      _PARAMETER_SCIENTIFIC_LOWER_BOUND
                    );
                  return (
                    <div
                      key={paramName}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: "6px",
                        padding: "6px 10px",
                        borderRadius: "var(--radius-sm)",
                        backgroundColor: "var(--surface0)",
                        border: "1px solid var(--border-subtle)",
                        fontSize: "0.74rem",
                        minWidth: 0,
                      }}
                    >
                      <span
                        style={{
                          color: "var(--subtext1)",
                          fontWeight: 600,
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                        title={displayLabel}
                      >
                        {displayLabel}
                      </span>
                      <span
                        style={{
                          fontWeight: 700,
                          color: "var(--text)",
                          flexShrink: 0,
                        }}
                        className="tabular-nums"
                      >
                        {useScientific ? (
                          <ScientificDisplay
                            value={paramValue}
                            precision={2}
                            upperThreshold={_PARAMETER_SCIENTIFIC_UPPER_BOUND}
                            lowerThreshold={_PARAMETER_SCIENTIFIC_LOWER_BOUND}
                          />
                        ) : (
                          formatParameterValue(paramValue, 2, 3)
                        )}
                      </span>
                    </div>
                  );
                }
              )}
            </div>
          </div>
        </div>
      </div>

      {/* SECTION 2: MODEL EVALUATION */}
      <div className="stats-card">
        {/* Header */}
        <div
          style={{
            padding: "12px 16px",
            borderBottom: "1px solid var(--border-subtle)",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "8px",
            flexWrap: "wrap",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              minWidth: 0,
              flex: 1,
            }}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="var(--blue)"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ flexShrink: 0 }}
              aria-hidden="true"
            >
              <line x1="18" y1="20" x2="18" y2="10" />
              <line x1="12" y1="20" x2="12" y2="4" />
              <line x1="6" y1="20" x2="6" y2="14" />
            </svg>
            <h3
              style={{
                margin: 0,
                color: "var(--text)",
                fontSize: "0.82rem",
                letterSpacing: "-0.01em",
                fontWeight: 700,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
              title={`Model Evaluation · ${activeSeriesDisplayName}`}
            >
              Model Evaluation · {activeSeriesDisplayName}
            </h3>
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              flexShrink: 0,
            }}
          >
            {fitMethod !== "auto" && (
              <span
                style={{
                  padding: "3px 8px",
                  borderRadius: "var(--radius-pill)",
                  fontSize: "0.66rem",
                  fontWeight: 700,
                  border:
                    "1px solid color-mix(in srgb, var(--yellow) 45%, transparent)",
                  backgroundColor:
                    "color-mix(in srgb, var(--yellow) 14%, var(--surface0))",
                  color: "var(--yellow)",
                  whiteSpace: "nowrap",
                }}
                title="Model selection is manually locked"
              >
                🔒 Manual
              </span>
            )}
            <button
              type="button"
              onClick={(): void => setFitMethod("auto")}
              aria-pressed={fitMethod === "auto"}
              style={{
                padding: "3px 10px",
                borderRadius: "var(--radius-pill)",
                fontSize: "0.68rem",
                fontWeight: 600,
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                gap: "5px",
                border:
                  fitMethod === "auto"
                    ? "1px solid var(--green)"
                    : "1px solid var(--border-subtle)",
                backgroundColor:
                  fitMethod === "auto"
                    ? "color-mix(in srgb, var(--green) 14%, var(--surface0))"
                    : "var(--surface0)",
                color:
                  fitMethod === "auto" ? "var(--green)" : "var(--subtext1)",
                transition: "all 0.15s ease-in-out",
                flexShrink: 0,
              }}
              title="Automatically select model with lowest AICc"
            >
              <span
                aria-hidden="true"
                style={{
                  width: "6px",
                  height: "6px",
                  borderRadius: "50%",
                  backgroundColor:
                    fitMethod === "auto" ? "var(--green)" : "var(--subtext0)",
                }}
              />
              {fitMethod === "auto" ? "Auto-Selected" : "Reset to Auto"}
            </button>
          </div>
        </div>

        <div className="comparison-table-wrapper">
          <table className="comparison-table">
            <thead>
              <tr>
                <th>Model</th>
                <th style={{ textAlign: "right" }}>R² Fit</th>
                <th style={{ textAlign: "right" }}>AICc Score</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(activeResults.comparison.fits).map(
                ([method, fit]): React.ReactElement => {
                  const isSelected = activeResults.fit.method === method;
                  const isBetter =
                    activeResults.comparison.betterMethod === method;
                  return (
                    <tr
                      key={method}
                      tabIndex={0}
                      aria-current={isSelected ? "true" : undefined}
                      className={`${isSelected ? "selected-row" : ""}`}
                      onClick={(): void => setFitMethod(method as FitMethod)}
                      onKeyDown={(
                        event: React.KeyboardEvent<HTMLTableRowElement>
                      ): void => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          setFitMethod(method as FitMethod);
                        }
                      }}
                      style={{
                        cursor: "pointer",
                        transition: "all 0.15s ease-in-out",
                      }}
                      title={`Click to manually select ${getModelDisplayLabel(method)}`}
                    >
                      <td style={{ fontWeight: 700 }}>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: "6px",
                            minWidth: 0,
                          }}
                        >
                          <span style={{ whiteSpace: "nowrap" }}>
                            {getModelDisplayLabel(method)}
                          </span>
                          {isBetter && (
                            <span
                              style={{
                                fontSize: "0.62rem",
                                fontWeight: 700,
                                backgroundColor:
                                  "color-mix(in srgb, var(--green) 14%, transparent)",
                                color: "var(--green)",
                                border:
                                  "1px solid color-mix(in srgb, var(--green) 25%, transparent)",
                                padding: "1px 6px",
                                borderRadius: "var(--radius-pill)",
                                whiteSpace: "nowrap",
                                flexShrink: 0,
                              }}
                            >
                              Best Fit
                            </span>
                          )}
                          {isSelected && (
                            <span
                              aria-hidden="true"
                              style={{
                                width: "6px",
                                height: "6px",
                                borderRadius: "50%",
                                backgroundColor: "var(--blue)",
                                flexShrink: 0,
                              }}
                              title="Active model"
                            />
                          )}
                        </div>
                      </td>
                      <td
                        style={{ fontWeight: 600, textAlign: "right" }}
                        className="tabular-nums"
                      >
                        {Number.isFinite(fit.metrics.r2)
                          ? fit.metrics.r2.toFixed(4)
                          : "—"}
                      </td>
                      <td
                        style={{
                          color: isBetter ? "var(--green)" : "inherit",
                          fontWeight: isBetter ? 700 : 500,
                          textAlign: "right",
                        }}
                        className="tabular-nums"
                      >
                        {Number.isFinite(fit.metrics.aicc)
                          ? formatAdaptiveNumber(fit.metrics.aicc, 1)
                          : "—"}
                      </td>
                    </tr>
                  );
                }
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* SECTION 3: ASSAY STATISTICAL LIMITS */}
      <div className="stats-card" style={{ overflow: "visible" }}>
        {/* Header */}
        <h3 style={{ margin: 0 }}>
          <button
            type="button"
            aria-expanded={isStatsExpanded}
            aria-controls="statistical-limits-panel"
            onClick={(): void => setIsStatsExpanded((prev) => !prev)}
            style={{
              width: "100%",
              background: "transparent",
              border: "none",
              padding: "12px 16px",
              borderBottom: isStatsExpanded
                ? "1px solid var(--border-subtle)"
                : "none",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: "10px",
              cursor: "pointer",
              userSelect: "none",
              textAlign: "left",
              font: "inherit",
            }}
          >
            <span
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                minWidth: 0,
                flex: 1,
              }}
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="var(--peach)"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{ flexShrink: 0 }}
                aria-hidden="true"
              >
                <path d="M2 12h20M2 12l5-5m-5 5 5 5" />
              </svg>
              <span
                style={{
                  color: "var(--text)",
                  fontSize: "0.82rem",
                  letterSpacing: "-0.01em",
                  fontWeight: 700,
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                Statistical Detection Limits & Noise
              </span>
            </span>
            <span
              aria-hidden="true"
              style={{
                fontSize: "0.75rem",
                transform: isStatsExpanded ? "rotate(90deg)" : "rotate(0deg)",
                transition: "transform 0.2s",
                color: "var(--subtext0)",
                flexShrink: 0,
              }}
            >
              ▶
            </span>
          </button>
        </h3>

        {isStatsExpanded && (
          <div
            id="statistical-limits-panel"
            style={{
              padding: "14px 16px",
              display: "flex",
              flexDirection: "column",
              gap: "8px",
            }}
          >
            <div className="stat-row">
              <span
                className="stat-label-wrap"
                tabIndex={0}
                data-tooltip="Decision Limit (LC): Signal threshold above which response is statistically distinct from noise (α=0.05)."
              >
                <span className="stat-label">
                  Critical Decision Level (L<sub>C</sub>)
                </span>
              </span>
              <span className="stat-value" style={{ color: "var(--peach)" }}>
                {formatAdaptiveNumber(activeResults.lc, 4)}
              </span>
            </div>
            <div className="stat-row">
              <span
                className="stat-label-wrap"
                tabIndex={0}
                data-tooltip="Detection Limit Signal (LD): Signal level ensuring 95% detection probability above LC (β=0.05)."
              >
                <span className="stat-label">
                  Minimum Detectable Level (L<sub>D</sub>)
                </span>
              </span>
              <span className="stat-value" style={{ color: "var(--green)" }}>
                {formatAdaptiveNumber(activeResults.ld, 4)}
              </span>
            </div>
            <div className="stat-row">
              <span className="stat-label">Background Mean (Blank)</span>
              <span className="stat-value">
                {formatAdaptiveNumber(activeResults.meanBlank, 4)}
              </span>
            </div>
            <div className="stat-row">
              <span className="stat-label">Background Noise (Blank SD)</span>
              <span className="stat-value">
                {formatAdaptiveNumber(activeResults.sdBlank, 4)}
              </span>
            </div>
            <div className="stat-row">
              <span className="stat-label">Pooled Replicates SD</span>
              <span className="stat-value">
                {formatAdaptiveNumber(activeResults.sdPooled, 4)}
              </span>
            </div>
            {activeResults.isDecreasing && (
              <div className="stat-row">
                <span className="stat-label">Assay Response Mode</span>
                <span className="stat-value" style={{ color: "var(--mauve)" }}>
                  Competitive / Decreasing
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* SECTION 4: UNIFIED MODERN ACTION BUTTONS */}
      <div
        className="results-actions-footer"
        style={{
          display: "flex",
          gap: "10px",
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          onClick={handleCopyMetrics}
          className="action-btn-pill"
          aria-live="polite"
          style={{
            flex: 1,
            minWidth: 0,
            padding: "10px 12px",
            borderRadius: "var(--radius-md)",
            backgroundColor: isCopyError
              ? "color-mix(in srgb, var(--red) 12%, var(--surface0))"
              : copyStatusMessage
                ? "color-mix(in srgb, var(--green) 14%, var(--surface0))"
                : "var(--surface0)",
            borderColor: isCopyError
              ? "var(--red)"
              : copyStatusMessage
                ? "var(--green)"
                : undefined,
            color: isCopyError
              ? "var(--red)"
              : copyStatusMessage
                ? "var(--green)"
                : "var(--text)",
            fontWeight: 600,
            fontSize: "0.78rem",
            height: "40px",
          }}
          title={copyStatusMessage || "Copy analytics report as Markdown"}
        >
          {isCopyError ? (
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ flexShrink: 0 }}
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
          ) : copyStatusMessage ? (
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ flexShrink: 0 }}
              aria-hidden="true"
            >
              <polyline points="20 6 9 17 4 12" />
            </svg>
          ) : (
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ flexShrink: 0 }}
              aria-hidden="true"
            >
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
            </svg>
          )}
          <span
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {copyStatusMessage || "Copy Report"}
          </span>
        </button>
        <button
          type="button"
          onClick={handleExportCSV}
          className="action-btn-pill"
          style={{
            flex: 1,
            padding: "10px 14px",
            borderRadius: "var(--radius-md)",
            backgroundColor: "var(--green)",
            color: "#ffffff",
            fontWeight: 700,
            border: "none",
            fontSize: "0.78rem",
            boxShadow: "none",
            height: "40px",
          }}
          title="Download experimental audit as CSV"
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" y1="15" x2="12" y2="3" />
          </svg>
          <span>Export CSV</span>
        </button>
      </div>
    </div>
  );
};
