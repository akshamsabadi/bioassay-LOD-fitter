# Bioassay LOD Fitter

<p align="center">
  <a href="https://akshamsabadi.github.io/bioassay-LOD-fitter/"><img src="https://img.shields.io/badge/Live%20App-GitHub%20Pages-3ca951?style=for-the-badge&logo=github&logoColor=white" alt="Live Demo" /></a>
  <img src="https://img.shields.io/badge/version-v1.0.0-4269d0?style=for-the-badge" alt="Version v1.0.0" />
  <img src="https://img.shields.io/badge/tests-6%20suites%20passing-3ca951?style=for-the-badge" alt="Tests: 6 suites passing" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-a463f2?style=for-the-badge" alt="MIT License" /></a>
</p>

Bioassay LOD Fitter is a modern, responsive scientific web application built to analyze concentration–response calibration curves, perform scale-invariant non-linear regression (Linear, 3-parameter offset Langmuir, 4PL, and Gottschalk & Dunn true-$\text{EC}_{50}$ 5PL), and rigorously determine the **Limit of Detection (LOD)** using validated statistical frameworks (Currie 1968, Holstein et al. 2015, CLSI EP17-A2).

👉 **[Launch Bioassay LOD Fitter in Browser](https://akshamsabadi.github.io/bioassay-LOD-fitter/)**

---

## Key Features

* **🔬 Multi-Curve Overlay & Panel Comparison:** Plot and compare multiple concentration–response curves simultaneously on a single unified chart with a shared broken logarithmic axis. Includes a built-in **demo preset dropdown** (*Standard Sigmoidal (4PL)*, *Multi-Construct Panel (4 Curves)*, *Linear Response Assay*, and *Asymmetric 5PL Assay*).
* **🏆 Sortable Comparative Sensitivity Leaderboard:** Automatically ranks active curves by Limit of Detection (LOD), displays fitted models and $R^2$, and computes relative sensitivity fold-changes against the reference curve. Click column headers to sort by `Curve`, `Model`, `LOD`, `R²`, or `vs Ref`.
* **📊 Inline Replicate Statistics & Assay Diagnostics:** Real-time calculation of replicate count ($n$), mean, standard deviation, and coefficient of variation ($\text{CV}\%$) next to each row, flagging amber warnings when replicate variance exceeds **20%** for standard calibrators (FDA/EMA LBA guidance) or **50%** for zero-concentration blanks, alongside automated checks for poor $R^2$, heteroscedasticity, unresolved LOD, and statistically significant high-dose Hook Effects.
* **⚡ Serial Dilution Generator (`Auto-Dilute`):** Configure geometric standard series by specifying **Starting Concentration**, **Dilution Factor**, **Number of Steps**, and **Dilution Mode** (`Serial Dilution (÷ factor)` or `Multiplication (× factor)`).
* **🎛️ Interactive Chart Layer Toggles & Zoom/Pan:** Toggle pills for `95% CI` (displaying `95% CI Fit` and `95% CI LOD` bands), `L_C`, `L_D`, `LOD Zone`, and `Grid`, plus left-drag 1D/2D zoom, right-drag panning, and double-click / `Reset Zoom`.
* **◀ / ▶ Collapsible Sidebar Layout:** Maximize chart viewport width and presentation footprint at the click of a button.
* **📂 Multi-Format CSV/TSV Import & Drag-and-Drop:** Use **Import**, **Template** / **Download Template**, direct spreadsheet paste (`Ctrl+V` / `Cmd+V`) from Microsoft Excel or Google Sheets (supporting commas, semicolons, tabs, and European decimal commas), or fullscreen drag-and-drop for `.csv` / `.tsv` files across all 3 multi-series layouts.
* **🤖 Automatic AICc / BIC Model Selection & Heteroscedastic Mode:** Automatically selects the optimal identifiable model among **Linear**, **Offset Langmuir**, **4-Parameter Logistic (4PL)**, and **5-Parameter Logistic (5PL)** via Burnham–Anderson AICc (with BIC fallback at small $n$), with manual override and an opt-in **Heteroscedastic (`1/y²` WLS + Low-Conc SD)** mode alongside the unweighted Holstein et al. (2015) default.
* **🖨️ Printable Lab & PDF Reports:** Dedicated `@media print` layout formatting the active curve, leaderboard, statistical limits, and parameters into a print-safe dark-on-white laboratory notebook report.
* **💾 Lossless SVG, 300 DPI PNG, Audit CSV & Markdown Reports:** One-click **SVG** and **PNG** figure downloads (including chart title and legend), **Export CSV** full multi-series audit export, and **Copy Report** Markdown metrics copy.

---

## Statistical Methodology

Bioassay LOD Fitter implements the statistical detection framework established by **Currie (1968)** and adapted for non-linear bioassays by **Holstein et al. (2015)**, with exact Student's $t$ quantiles and full uncertainty propagation:

1. **Zero-Blank Anchored Calibration Models:** Zero-concentration blank replicates ($x = 0$) are included alongside positive calibrators during regression fitting across all four candidate models:
   - **Linear ($k = 2$):** $y = m x + b$
   - **3-Parameter Offset Langmuir ($k = 3$):** $y = y_0 + \dfrac{B_{\max}\, x}{K_d + x}$
   - **4-Parameter Logistic ($k = 4$):** $y = d + \dfrac{a - d}{1 + (x / c)^b}$
   - **5-Parameter Logistic ($k = 5$, Gottschalk & Dunn 2005 true-$\text{EC}_{50}$ parameterization):**
     $$y = d + \frac{a - d}{\left(1 + \left(2^{1/g} - 1\right)\left(x / c\right)^b\right)^g}$$
     where parameter $c$ directly equals the true $\text{EC}_{50}$ at the exact midpoint signal $(a + d)/2$.

2. **Critical Level ($L_C$):** The signal threshold beyond which an observed response is statistically distinct from background noise alone ($\alpha = 0.05$), computed from the blank mean $\bar{y}_{\text{blank}}$ and blank sample standard deviation $s_{\text{blank}}$ ($n_B - 1$ degrees of freedom):
   $$L_C = \bar{y}_{\text{blank}} \pm t_{1-\alpha,\,n_B - 1} \cdot s_{\text{blank}}$$

3. **Detection Limit Signal ($L_D$):** The expected signal required to reliably detect the analyte with $1 - \beta = 95\%$ true-positive probability ($\beta = 0.05$), using the pooled standard deviation $s_{\text{pooled}}$ with $\text{df}_{\text{pooled}}$ degrees of freedom:
   $$L_D = L_C \pm t_{1-\beta,\,\text{df}_{\text{pooled}}} \cdot s_{\text{pooled}}$$
   *(Upper sign $+$ applies to increasing assays; lower sign $-$ applies to decreasing / competitive assays.)*

4. **Limit of Detection ($x_{\text{LOD}}$) & Full Log-Scale Delta Method 95% CI:** Obtained by analytically inverting the fitted calibration curve at $L_D$, $x_{\text{LOD}} = f^{-1}(L_D)$. The 95% confidence interval is computed in log-concentration space via the full first-order Delta Method, propagating both curve regression variance ($\text{SE}_{\text{fit}}^2$) and detection-threshold estimation variance ($\text{Var}(\hat{L}_D)$) with Welch–Satterthwaite effective degrees of freedom ($\text{df}_{\text{eff}}$):
   $$\text{SE}_{\ln} = \frac{\sqrt{\text{SE}_{\text{fit}}^2 + \text{Var}(\hat{L}_D)}}{\left|\hat{x}_{\text{LOD}} \cdot f'\!\left(\hat{x}_{\text{LOD}}\right)\right|}, \qquad \text{CI}_{95\%}(x_{\text{LOD}}) = \left[\hat{x}_{\text{LOD}}\,e^{-t_{0.975,\,\text{df}_{\text{eff}}} \cdot \text{SE}_{\ln}},\; \hat{x}_{\text{LOD}}\,e^{+t_{0.975,\,\text{df}_{\text{eff}}} \cdot \text{SE}_{\ln}}\right]$$

5. **Weighting & Variance Pooling Modes:**
   - **Unweighted Default (Holstein et al. 2015):** Unweighted ordinary least-squares fitting with global pooled replicate standard deviation across standard calibrators.
   - **Opt-In Heteroscedastic Mode (`1/y²` WLS + Low-Conc SD):** 3-iteration `1/y²` Iteratively Reweighted Least Squares (IRLS) combined with CLSI EP17-A2 low-concentration replicate SD pooling (lowest 3 replicate groups) for assays with proportional (constant-CV) noise.

6. **Information-Theoretic Model Selection (AICc / BIC):** Candidate models are compared using the Burnham–Anderson corrected Akaike Information Criterion with $K = k + 1$ (including the residual variance parameter), enforcing parameter identifiability ($m_{\text{unique}} \ge k$) and falling back to BIC when $n$ is too small for finite AICc:
   $$\text{AICc} = n \ln\!\left(\frac{\text{RSS}}{n}\right) + 2K + \frac{2K(K+1)}{n - K - 1}, \qquad K = k + 1$$

---

## Supported Multi-Series CSV / TSV Formats

In addition to single-curve tables (`Conc, Rep1, Rep2, ...`, where blanks use `0`, `Blank`, `Neg_Ctrl`, or `Buffer`), **Import** and clipboard paste automatically detect three multi-series layouts:

1. **`# Series:` Comment Blocks** (also produced by **Export CSV** and **Download Template**, supporting optional `# FitMethod:` lines):
   ```csv
   # Series: Ref
   Conc,Rep1,Rep2,Rep3
   0,0.06,0.09,0.07
   0.01,0.19,0.22,0.18

   # Series: Sample 1
   Conc,Rep1,Rep2,Rep3
   0,0.07,0.10,0.08
   0.01,0.12,0.13,0.11
   ```
2. **Wide Replicate Columns** (`Series1_Rep1, Series1_Rep2, Series2_Rep1, ...` or `Assay A (Rep 1)`):
   ```csv
   Conc,Ref_Rep1,Ref_Rep2,Sample1_Rep1,Sample1_Rep2
   0,0.06,0.09,0.07,0.10
   0.01,0.19,0.22,0.12,0.13
   ```
3. **Stacked / Long Rows with a `Series` Column** (`Series, Conc, Rep1, Rep2`):
   ```csv
   Series,Conc,Rep1,Rep2
   Ref,0,0.06,0.09
   Ref,0.01,0.19,0.22
   Sample 1,0,0.07,0.10
   Sample 1,0.01,0.12,0.13
   ```

---

## Quick Start & Usage

1. **Load, Generate, or Paste Data:**
   - Choose a built-in dataset from the **demo preset dropdown** in the top bar (e.g., *Multi-Construct Panel (4 Curves)*).
   - Click **Template** (or **Download Template** inside the `?` Data Input & Import Guide) for a sample CSV, click **Import** / drag-and-drop a CSV or TSV file, paste directly from Excel / Google Sheets into the calibration table, or click **Auto-Dilute** to open the **Serial Dilution Generator**.
2. **Inspect Curve Fits, Layers & Sensitivity:**
   - Toggle `95% CI` (`95% CI Fit` / `95% CI LOD`), `L_C`, `L_D`, `LOD Zone`, and `Grid` directly in the chart header.
   - Review the **Sensitivity Leaderboard**, **Model Evaluation** table, **Assay Diagnostics**, and **Statistical Detection Limits & Noise** card.
3. **Export & Share:**
   - Click **PNG** or **SVG** in the chart header for publication-ready figures.
   - Click **Export CSV** for full multi-series audit CSV output or **Copy Report** to copy the formatted Markdown metrics report.

---

## Development, Testing & CI/CD

Requires **Node.js `>= 20`** (GitHub Actions runs on **Node 22**).

```bash
# Install exact lockfile dependencies
npm ci

# Start local development server
npm run dev

# Run ESLint across src/, vite.config.ts, and scripts/
npm run lint

# Run all 6 automated unit test suites
npm test

# Type-check (app, node, and test tsconfigs) and build production bundle
npm run build
```

For forks or custom-domain deployments, override the Vite base path via `VITE_BASE_PATH` (defaults to `/bioassay-LOD-fitter/`):

```bash
VITE_BASE_PATH=/ npm run build
```

### Continuous Integration & GitHub Pages Deployment

Deployment is fully automated via [`.github/workflows/deploy.yml`](./.github/workflows/deploy.yml):
- Every **pull request** and **push** to `main` executes `npm ci`, `npm run lint`, `npm test`, and `npm run build` on Node 22.
- Pushes to `main` (and manual `workflow_dispatch` runs) upload the built `dist/` directory and deploy directly to GitHub Pages.

---

## License

Released under the [MIT License](./LICENSE).
