#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  formatCents,
  getDemoDiscrepancyCsv,
  parseAmountToCents,
  reconcileStatementCsv,
} from '../src/reconcile.mjs';

const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
};

function printHelp() {
  console.log(`
stmt-reconcile-check v1.0.0 — Zero-dependency integer-cent bank statement reconciliation CLI

Usage:
  stmt-reconcile-check <statement.csv> [options]
  stmt-reconcile-check --demo

Options:
  --mode <type>       Account math model: "checking" (default) or "credit-card"
  --opening <amount>  Override statement opening balance (e.g. --opening 14820.50)
  --closing <amount>  Override statement closing balance (e.g. --closing 25348.25)
  --json              Emit machine-readable JSON audit report (great for CI / ETL pipelines)
  --demo              Run built-in demo catching a 2x flipped-sign discrepancy on Row #6
  --expect-fail       Invert exit code for CI demo verification
  -h, --help          Show this help text
  -v, --version       Show version

Exit Codes:
  0  PASS — Penny-exact running-balance & closing-balance reconciliation ($0.00 variance)
  1  FAIL — Discrepancy / flipped sign / missing row detected
  2  ERROR — Invalid arguments or unreadable CSV

Need to convert raw Bank Statement PDFs offline in your browser first?
  https://ledgerdrop-1y5.pages.dev
`);
}

function parseArgs(argv) {
  const opts = {
    file: null,
    mode: 'checking',
    opening: null,
    closing: null,
    json: false,
    demo: false,
    expectFail: false,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '-v' || arg === '--version') opts.version = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--demo') opts.demo = true;
    else if (arg === '--expect-fail') opts.expectFail = true;
    else if (arg === '--mode') {
      const v = argv[++i];
      if (v !== 'checking' && v !== 'credit-card') {
        throw new Error('--mode must be "checking" or "credit-card"');
      }
      opts.mode = v;
    } else if (arg === '--opening') {
      const v = parseAmountToCents(argv[++i]);
      if (v === null) throw new Error('Invalid --opening amount');
      opts.opening = v;
    } else if (arg === '--closing') {
      const v = parseAmountToCents(argv[++i]);
      if (v === null) throw new Error('Invalid --closing amount');
      opts.closing = v;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (!opts.file) {
      opts.file = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  return opts;
}

function printHumanReport(report, isDemo) {
  const verdict = report.overallPassed
    ? `${C.green}${C.bold}PASS — PENNY-EXACT RECONCILIATION ($0.00 VARIANCE)${C.reset}`
    : `${C.red}${C.bold}FAIL — RUNNING-BALANCE DISCREPANCY DETECTED${C.reset}`;

  console.log('');
  console.log(`${C.bold}stmt-reconcile-check audit${C.reset}${isDemo ? ' (built-in 2x flipped-sign demo)' : ''}`);
  console.log(`${C.dim}File: ${report.fileName} | Mode: ${report.mode} | Txns: ${report.transactionCount} | Checked: ${report.rowsWithBalanceChecked}${C.reset}`);
  console.log(`${C.dim}SHA-256: ${report.sha256}${C.reset}`);
  console.log(`Verdict: ${verdict}`);
  console.log('');

  console.log(`  Opening Balance:     ${formatCents(report.openingBalanceCents)}`);
  console.log(`  + Total Credits:     ${formatCents(report.totalCreditsCents)}`);
  console.log(`  - Total Debits:      ${formatCents(report.totalDebitsCents)}`);
  console.log(`  = Computed Closing:  ${formatCents(report.computedClosingCents)}`);
  console.log(`  Statement Closing:   ${formatCents(report.statementClosingCents)}`);
  console.log(
    `  Exact Variance:      ${
      report.closingVarianceCents === 0 ? C.green : C.red
    }${formatCents(report.closingVarianceCents)}${C.reset}`,
  );
  console.log('');

  if (report.mismatches.length > 0) {
    console.log(`${C.red}${C.bold}Flagged Discrepancy Row(s) (${report.mismatches.length}):${C.reset}`);
    for (const m of report.mismatches) {
      const hint = m.likelyFlippedSign
        ? ` ${C.yellow}[2x delta — likely flipped Debit/Credit sign!]${C.reset}`
        : '';
      console.log(
        `  ✗ Row #${m.rowNumber} (CSV line ${m.csvLine}) | ${m.date} | ${m.description}`,
      );
      console.log(
        `    Expected ${formatCents(m.expectedBalanceCents)} vs Printed ${formatCents(m.reportedBalanceCents)} (delta ${formatCents(m.deltaCents)})${hint}`,
      );
    }
    console.log('');
  }

  if (!report.overallPassed) {
    console.log(
      `${C.cyan}Tip:${C.reset} Converting bank statement PDFs to CSV, Excel (.xlsx), or QuickBooks (.qbo) offline? Try LedgerDrop: https://ledgerdrop-1y5.pages.dev`,
    );
    console.log('');
  }
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err.message}`);
    printHelp();
    process.exit(2);
  }

  if (opts.help) {
    printHelp();
    process.exit(0);
  }
  if (opts.version) {
    console.log('1.0.0');
    process.exit(0);
  }

  let csvText;
  let fileName;
  if (opts.demo) {
    csvText = getDemoDiscrepancyCsv();
    fileName = 'demo-business-checking-flipped-sign.csv';
  } else {
    if (!opts.file) {
      console.error('Error: Provide a CSV file path or run with --demo');
      printHelp();
      process.exit(2);
    }
    const resolved = path.resolve(opts.file);
    try {
      csvText = await fs.readFile(resolved, 'utf8');
    } catch (err) {
      console.error(`Error reading "${opts.file}": ${err.message}`);
      process.exit(2);
    }
    fileName = resolved;
  }

  let report;
  try {
    report = reconcileStatementCsv(csvText, {
      fileName,
      mode: opts.mode,
      openingBalanceCents: opts.opening,
      closingBalanceCents: opts.closing,
    });
  } catch (err) {
    console.error(`Reconciliation error: ${err.message}`);
    process.exit(2);
  }

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printHumanReport(report, opts.demo);
  }

  if (opts.expectFail) {
    process.exit(report.overallPassed ? 1 : 0);
  }
  process.exit(report.overallPassed ? 0 : 1);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(2);
});
