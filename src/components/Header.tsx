import React, { useRef, useState, useEffect, useCallback } from "react";
import { createPortal } from "react-dom";
import { type DemoPreset, APP_VERSION } from "../constants";

const _ACCEPTED_IMPORT_EXTENSIONS = ".csv,.tsv,.txt";
const _ESCAPE_KEY = "Escape";

/** Props for the application top navigation and action toolbar header. */
export interface HeaderProps {
  theme: "dark" | "light";
  toggleTheme: () => void;
  handleClearData: () => void;
  presets: readonly DemoPreset[];
  selectedPresetIndex: number | null;
  onSelectPreset: (index: number) => void;
  handleImportCSV: (event: React.ChangeEvent<HTMLInputElement>) => void;
  handleDownloadTemplate: () => void;
}

interface _ImportHelpPopoverProps {
  onClose: () => void;
  onDownloadTemplate: () => void;
}

/** Popover card displaying spreadsheet paste and CSV/TSV formatting instructions. */
const _ImportHelpPopover: React.FC<_ImportHelpPopoverProps> = ({
  onClose,
  onDownloadTemplate,
}): React.ReactElement => (
  <div
    className="help-popover-card"
    role="dialog"
    aria-label="Data Input and Import Guide"
  >
    <div className="help-popover-header">
      <span className="help-popover-title">Data Input & Import Guide</span>
      <button
        type="button"
        className="help-popover-close"
        onClick={onClose}
        aria-label="Close guide"
      >
        ×
      </button>
    </div>
    <div className="help-popover-body">
      <div className="help-rule-item">
        <span className="rule-badge">Paste</span>
        <div>
          <strong>Excel / Google Sheets:</strong> Copy cells directly from your
          spreadsheet and paste (<code>Ctrl+V</code> / <code>Cmd+V</code>) into
          the calibration table.
        </div>
      </div>
      <div className="help-rule-item">
        <span className="rule-badge">Col 1</span>
        <div>
          <strong>Concentrations:</strong> Standard concentrations (numeric).
          For blanks, use <code>0</code>, <code>Blank</code>,{" "}
          <code>Neg_Ctrl</code>, or <code>Buffer</code>.
        </div>
      </div>
      <div className="help-rule-item">
        <span className="rule-badge">Col 2+</span>
        <div>
          <strong>Signals:</strong> Direct detector readings per row (separated
          by commas, semicolons, or tabs).
        </div>
      </div>
      <div className="help-rule-item">
        <span className="rule-badge">Multi</span>
        <div>
          <strong>Multi-Series (3 formats):</strong>
          <ul
            style={{
              margin: "4px 0 0 14px",
              padding: 0,
              display: "flex",
              flexDirection: "column",
              gap: "3px",
            }}
          >
            <li>
              <strong>Blocks:</strong> <code># Series: Name</code> sections
              (with optional <code># FitMethod:</code>), as in Download
              Template.
            </li>
            <li>
              <strong>Wide columns:</strong>{" "}
              <code>
                Conc, Series1_Rep1, Series1_Rep2, Series2_Rep1, Series2_Rep2
              </code>
              .
            </li>
            <li>
              <strong>Stacked / long rows:</strong>{" "}
              <code>Series, Conc, Rep1, Rep2</code>.
            </li>
          </ul>
        </div>
      </div>
      <div className="help-rule-item">
        <span className="rule-badge">Tip</span>
        <div>
          <strong>Drag & Drop:</strong> You can drop any <code>.csv</code> or{" "}
          <code>.tsv</code> file anywhere onto the page!
        </div>
      </div>
    </div>
    <div className="help-popover-footer">
      <span>Need a reference template?</span>
      <button
        type="button"
        className="help-popover-action"
        onClick={() => {
          onDownloadTemplate();
          onClose();
        }}
      >
        Download Template
      </button>
    </div>
  </div>
);

interface _ClearDataConfirmModalProps {
  onCancel: () => void;
  onConfirmClear: () => void;
}

/** Confirmation modal dialog protecting against accidental deletion of active curve data. */
const _ClearDataConfirmModal: React.FC<_ClearDataConfirmModalProps> = ({
  onCancel,
  onConfirmClear,
}): React.ReactElement => {
  const cancelBtnRef = useRef<HTMLButtonElement>(null);

  useEffect((): void => {
    cancelBtnRef.current?.focus();
  }, []);

  useEffect((): (() => void) => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === _ESCAPE_KEY) {
        event.preventDefault();
        onCancel();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return (): void => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [onCancel]);

  return (
    <div className="modal-overlay" onClick={onCancel}>
      <div
        className="modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="clear-data-modal-title"
        onClick={(event: React.MouseEvent<HTMLDivElement>): void =>
          event.stopPropagation()
        }
        style={{ maxWidth: "380px" }}
      >
        <div className="modal-header">
          <h3
            id="clear-data-modal-title"
            style={{
              color: "var(--red)",
              display: "flex",
              alignItems: "center",
              gap: "8px",
            }}
          >
            <span
              aria-hidden="true"
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: "26px",
                height: "26px",
                borderRadius: "var(--radius-pill)",
                backgroundColor:
                  "color-mix(in srgb, var(--red) 14%, transparent)",
              }}
            >
              ⚠️
            </span>
            Clear Assay Data?
          </h3>
          <button
            type="button"
            className="modal-close-btn"
            onClick={onCancel}
            aria-label="Close confirmation dialog"
          >
            ×
          </button>
        </div>
        <div className="modal-body">
          <p
            style={{
              margin: 0,
              fontSize: "0.85rem",
              color: "var(--subtext0)",
              lineHeight: 1.55,
            }}
          >
            Are you sure you want to clear the blanks and standards for the
            active curve? Any unsaved entries will be lost.
          </p>
        </div>
        <div className="modal-footer">
          <button
            ref={cancelBtnRef}
            type="button"
            className="action-btn-pill"
            onClick={onCancel}
            style={{ padding: "8px 16px", borderRadius: "var(--radius-pill)" }}
          >
            Cancel
          </button>
          <button
            type="button"
            className="action-btn-pill"
            onClick={onConfirmClear}
            style={{
              backgroundColor: "var(--red)",
              color: "#ffffff",
              borderColor: "transparent",
              padding: "8px 18px",
              borderRadius: "var(--radius-pill)",
              fontWeight: 700,
              boxShadow: "0 2px 10px rgba(244, 63, 94, 0.3)",
            }}
          >
            Clear Data
          </button>
        </div>
      </div>
    </div>
  );
};

/**
 * Top application header containing branding, preset selector, CSV import/template actions,
 * and theme switcher.
 */
export const Header: React.FC<HeaderProps> = ({
  theme,
  toggleTheme,
  handleClearData,
  presets,
  selectedPresetIndex,
  onSelectPreset,
  handleImportCSV,
  handleDownloadTemplate,
}): React.ReactElement => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const helpContainerRef = useRef<HTMLDivElement>(null);
  const helpButtonRef = useRef<HTMLButtonElement>(null);
  const clearButtonRef = useRef<HTMLButtonElement>(null);
  const [isClearConfirmOpen, setIsClearConfirmOpen] = useState<boolean>(false);
  const [isImportHelpOpen, setIsImportHelpOpen] = useState<boolean>(false);

  const handleCloseClearConfirm = useCallback((): void => {
    setIsClearConfirmOpen(false);
    requestAnimationFrame((): void => {
      clearButtonRef.current?.focus();
    });
  }, []);

  useEffect(() => {
    if (!isImportHelpOpen) return;

    const handleClickOutside = (event: MouseEvent): void => {
      if (helpContainerRef.current && !helpContainerRef.current.contains(event.target as Node)) {
        setIsImportHelpOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === _ESCAPE_KEY) {
        setIsImportHelpOpen(false);
        helpButtonRef.current?.focus();
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return (): void => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isImportHelpOpen]);

  return (
    <>
      <header className="app-header">
        <div className="header-brand">
          <div className="header-logo-icon">
            <svg viewBox="0 0 32 32" width="22" height="22" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M 4,4 L 4,28 L 28,28" stroke="#6c7086" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none" opacity="0.6" />
              <defs>
                <linearGradient id="headerLogoGrad" x1="0%" y1="100%" x2="100%" y2="0%">
                  <stop offset="0%" stopColor="#fab387" />
                  <stop offset="50%" stopColor="#cba6f7" />
                  <stop offset="100%" stopColor="#89b4fa" />
                </linearGradient>
              </defs>
              <path d="M 5,25 C 14,25 12,7 27,7" stroke="url(#headerLogoGrad)" strokeWidth="3" strokeLinecap="round" fill="none" />
              <circle cx="8" cy="24" r="1.5" fill="#f38ba8" />
              <circle cx="12" cy="22" r="1.5" fill="#f38ba8" />
              <circle cx="16" cy="16" r="1.5" fill="#f38ba8" />
              <circle cx="20" cy="10" r="1.5" fill="#f38ba8" />
              <circle cx="24" cy="8" r="1.5" fill="#f38ba8" />
            </svg>
          </div>
          <div className="header-title-wrap">
            <h1 className="header-title">Bioassay LOD Fitter</h1>
            <span className="header-version-pill">v{APP_VERSION}</span>
          </div>
        </div>

        <div className="toolbar-container">
          <div className="toolbar-pill-group">
            <div style={{ display: "flex", alignItems: "center", paddingLeft: "8px", color: "var(--subtext0)" }}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
                <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
              </svg>
            </div>
            <select
              className="toolbar-select-pill"
              aria-label="Select demo preset dataset"
              value={selectedPresetIndex === null ? "" : String(selectedPresetIndex)}
              onChange={(event: React.ChangeEvent<HTMLSelectElement>): void => {
                if (event.target.value === "") return;
                onSelectPreset(Number(event.target.value));
              }}
              title="Select a preconfigured standard curve or multi-curve panel"
              style={{ maxWidth: "210px", textOverflow: "ellipsis" }}
            >
              {selectedPresetIndex === null && (
                <option value="" disabled>
                  Custom / Imported
                </option>
              )}
              {presets.map((preset, presetIndex) => (
                <option key={preset.name} value={String(presetIndex)}>
                  {preset.name}
                </option>
              ))}
            </select>
            <button
              ref={clearButtonRef}
              type="button"
              className="toolbar-btn-pill danger"
              onClick={(): void => setIsClearConfirmOpen(true)}
              title="Clear active curve data"
              aria-label="Clear active curve data"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
              </svg>
              <span>Clear</span>
            </button>
          </div>

          <div className="toolbar-pill-group">
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleImportCSV}
              style={{ display: "none" }}
              accept={_ACCEPTED_IMPORT_EXTENSIONS}
            />
            <button
              type="button"
              className="toolbar-btn-pill"
              onClick={handleDownloadTemplate}
              title="Download a pre-formatted CSV template with demo data"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
              <span>Template</span>
            </button>
            <button
              type="button"
              className="toolbar-btn-pill"
              onClick={(): void => fileInputRef.current?.click()}
              title="Import standards and blanks from CSV or TSV file"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
              <span>Import</span>
            </button>
            <div className="help-button-container" ref={helpContainerRef}>
              <button
                ref={helpButtonRef}
                type="button"
                className={`help-info-btn ${isImportHelpOpen ? "active" : ""}`}
                onClick={(): void => setIsImportHelpOpen((prev) => !prev)}
                aria-label="Data input and CSV/TSV import instructions and formatting guide"
                aria-expanded={isImportHelpOpen}
                aria-haspopup="dialog"
                title="Data Input & Import Guide"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" />
                  <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
                  <line x1="12" y1="17" x2="12.01" y2="17" />
                </svg>
              </button>

              {isImportHelpOpen && (
                <_ImportHelpPopover
                  onClose={(): void => {
                    setIsImportHelpOpen(false);
                    helpButtonRef.current?.focus();
                  }}
                  onDownloadTemplate={handleDownloadTemplate}
                />
              )}
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={theme === "dark"}
            aria-label="Toggle dark mode"
            className="theme-toggle-pill"
            onClick={toggleTheme}
            title={`Switch to ${theme === "dark" ? "Light" : "Dark"} Mode`}
          >
            <span className={`toggle-track ${theme}`} aria-hidden="true">
              <span className="toggle-thumb">
                {theme === "dark" ? "🌙" : "☀️"}
              </span>
            </span>
          </button>
        </div>
      </header>

      {isClearConfirmOpen &&
        createPortal(
          <_ClearDataConfirmModal
            onCancel={handleCloseClearConfirm}
            onConfirmClear={(): void => {
              handleClearData();
              handleCloseClearConfirm();
            }}
          />,
          document.body
        )}
    </>
  );
};
