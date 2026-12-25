import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getDemoDiscrepancyCsv,
  parseAmountToCents,
  reconcileStatementCsv,
} from '../src/reconcile.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, '../bin/stmt-reconcile-check.mjs');

describe('stmt-reconcile-check integer-cent auditor', () => {
  it('parses US, EU, Swiss, accounting parens, trailing minus, and DR/CR amounts without floats', () => {
    assert.equal(parseAmountToCents('$1,234.56'), 123456);
    assert.equal(parseAmountToCents('19.99'), 1999);
    assert.equal(parseAmountToCents('1.005'), 100);
    assert.equal(parseAmountToCents('($27.55)'), -2755);
    assert.equal(parseAmountToCents('- $1,000.00'), -100000);
    assert.equal(parseAmountToCents('42.50-'), -4250);
    assert.equal(parseAmountToCents('1.234,56'), 123456);
    assert.equal(parseAmountToCents("1'234.56"), 123456);
    assert.equal(parseAmountToCents('100.70 D'), -10070);
  });

  it('isolates the exact 2x flipped-sign discrepancy on Row #6 without cascading subsequent rows', () => {
    const report = reconcileStatementCsv(getDemoDiscrepancyCsv(), {
      fileName: 'demo.csv',
    });

    assert.equal(report.overallPassed, false);
    assert.equal(report.transactionCount, 10);
    assert.equal(report.mismatchCount, 1);
    assert.equal(report.mismatches[0].rowNumber, 6);
    assert.equal(report.mismatches[0].deltaCents, -28570);
    assert.equal(report.mismatches[0].likelyFlippedSign, true);
    assert.equal(report.closingVarianceCents, -28570);
  });

  it('passes cleanly once the flipped sign is fixed and supports sparse day-end & credit-card liability math', () => {
    const fixedCsv = getDemoDiscrepancyCsv().replace(
      '2025-12-23,AWS CLOUD SERVICES SEATTLE WA (SIGN FLIPPED),,142.85,17822.65',
      '2025-12-23,AWS CLOUD SERVICES SEATTLE WA,142.85,,17822.65',
    );
    const checkingPass = reconcileStatementCsv(fixedCsv, { mode: 'checking' });
    assert.equal(checkingPass.overallPassed, true);
    assert.equal(checkingPass.closingVarianceCents, 0);

    // Sparse day-end balance + single signed Amount column
    const sparseCsv = [
      'Date,Description,Amount,Balance',
      '2026-01-01,Beginning Balance,,1000.00',
      '2026-01-02,Coffee,-5.50,',
      '2026-01-02,Lunch,-14.50,980.00',
      '2026-01-03,Client Payment,220.00,1200.00',
    ].join('\n');
    const sparseReport = reconcileStatementCsv(sparseCsv, { mode: 'checking' });
    assert.equal(sparseReport.overallPassed, true);
    assert.equal(sparseReport.closingVarianceCents, 0);

    // Credit card liability model (opening + purchases/debits - payments/credits = closing)
    const cardCsv = [
      'Date,Description,Debit,Credit,Balance',
      '2026-01-01,Previous Balance,,,500.00',
      '2026-01-03,AWS Hosting,120.00,,620.00',
      '2026-01-05,Autopay Thank You,,300.00,320.00',
    ].join('\n');
    const cardReport = reconcileStatementCsv(cardCsv, { mode: 'credit-card' });
    assert.equal(cardReport.overallPassed, true);
    assert.equal(cardReport.closingVarianceCents, 0);
  });

  it('runs CLI --demo --json and exits with code 1 when a variance is found', async () => {
    let stdout = '';
    let code = 0;
    try {
      const res = await execFileAsync(process.execPath, [CLI_PATH, '--demo', '--json']);
      stdout = res.stdout;
    } catch (err) {
      stdout = err.stdout || '';
      code = err.code;
    }
    assert.equal(code, 1);
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.overallPassed, false);
    assert.equal(parsed.mismatches[0].likelyFlippedSign, true);
  });
});
