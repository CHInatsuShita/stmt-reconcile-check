# stmt-reconcile-check

**Zero-dependency CLI to audit bank and credit card statement CSVs with integer-cent dual-anchor running-balance math before importing into QuickBooks, Xero, or Excel.**

[![MIT License](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](./package.json)
[![Node >=20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org/)

---

## Why audit bank CSVs before importing?

Whether a CSV came from a bank export, a PDF converter, or a bookkeeping ETL pipeline, a single silently flipped sign (a `$142.85` debit recorded as `+$142.85`), a dropped row, or a floating-point rounding drift will throw your QuickBooks / Xero reconciliation off balance—often weeks later during tax prep.

`stmt-reconcile-check` runs **100% locally with zero runtime dependencies** and validates every transaction using:

1. **Integer-cent string parsing (zero floats)** — avoids IEEE-754 drift (`19.99 * 100 === 1998.9999999999998`) and natively handles US (`$1,234.56`), EU (`1.234,56`), Swiss (`1'234.56`), accounting parentheses (`($27.55)`), trailing minus (`42.50-`), spaced minus (`- $1,000.00`), and UK `DR`/`CR`/`D` markers.
2. **Dual-anchor running-balance verification** — isolates the *exact* root-cause row that broke balance without cascading false red flags onto every subsequent row, while never masking the strict cumulative `Opening + Credits − Debits === Closing` variance.
3. **Automatic `2×` flipped-sign detection** — flags any row whose delta equals `±2 × amount` as a likely Debit/Credit inversion.
4. **Sparse day-end balances & credit card liability mode** — supports banks that print balances only on the last transaction of each date (Wells Fargo, HSBC, Mercury) and credit card statements (`--mode credit-card`).

---

## Quickstart

Requires **Node.js 20+** (no `npm install` needed — zero dependencies!).

```bash
git clone https://github.com/CHInatsuShita/stmt-reconcile-check.git
cd stmt-reconcile-check
```

### 1. Run the built-in `2×` flipped-sign demo

```bash
node bin/stmt-reconcile-check.mjs --demo
```

Sample output:

```text
stmt-reconcile-check audit (built-in 2x flipped-sign demo)
File: demo-business-checking-flipped-sign.csv | Mode: checking | Txns: 10 | Checked: 10
SHA-256: 487375e8d5587c1a1100c7a8d3b09e46ac107339552171bfc08149bf96cfb943
Verdict: FAIL — RUNNING-BALANCE DISCREPANCY DETECTED

  Opening Balance:     $14,820.50
  + Total Credits:     $17,352.85
  - Total Debits:      $6,539.40
  = Computed Closing:  $25,633.95
  Statement Closing:   $25,348.25
  Exact Variance:      -$285.70

Flagged Discrepancy Row(s) (1):
  ✗ Row #6 (CSV line 8) | 2025-12-23 | AWS CLOUD SERVICES SEATTLE WA (SIGN FLIPPED)
    Expected $18,108.35 vs Printed $17,822.65 (delta -$285.70) [2x delta — likely flipped Debit/Credit sign!]
```

### 2. Audit your own statement CSV

```bash
# Checking / savings CSV (split Debit/Credit or single signed Amount column)
node bin/stmt-reconcile-check.mjs ./checking-2026-01.csv

# Credit card statement CSV with explicit opening/closing balances + JSON for CI
node bin/stmt-reconcile-check.mjs ./amex-2026-01.csv \
  --mode credit-card \
  --opening 500.00 \
  --closing 320.00 \
  --json
```

### Exit codes

| Code | Meaning |
| :--- | :--- |
| `0` | **PASS** — Penny-exact running-balance and closing-balance reconciliation (`$0.00` variance) |
| `1` | **FAIL** — One or more row discrepancies or non-zero closing variance detected |
| `2` | **ERROR** — Invalid CLI flags or unreadable/malformed CSV |

---

## Programmatic API

```js
import fs from 'node:fs/promises';
import { reconcileStatementCsv } from './src/reconcile.mjs';

const csv = await fs.readFile('./checking-2026-01.csv', 'utf8');
const report = reconcileStatementCsv(csv, { mode: 'checking' });

console.log(report.overallPassed, report.closingVarianceCents, report.mismatches);
```

---

## Converting raw Bank Statement PDFs offline?

`stmt-reconcile-check` audits CSV exports once you already have them.

If your bank only gives you **PDF statements** (most banks cap CSV history at 90 days–18 months while archiving 7 years of PDFs) and you don't want to upload sensitive account statements to a `$39/mo` cloud converter, check out **[LedgerDrop](https://ledgerdrop-1y5.pages.dev)**:

- Runs **100% locally in your browser** (unplug Wi-Fi after load to verify zero network uploads).
- Reconstructs multi-page bank & credit card PDF tables from raw PDF.js `(x, y)` coordinates, merges wrapped merchant descriptions, and runs the same dual-anchor integer-cent reconciliation live with 1-click sign flip.
- Exports Standard CSV, QuickBooks 3-Col & 4-Col CSV, Xero CSV, 2-sheet Excel (`.xlsx`), QuickBooks Web Connect (`.qbo` with `INTU.BID`), `.ofx`, and printable SHA-256 reconciliation audit certificates.
- Free for up to 15 CSV rows (no signup, no watermark); optional one-time `$24` Pro unlock.

---

## Running Tests

```bash
npm test
```

## License

MIT © 2026 CHInatsuShita
