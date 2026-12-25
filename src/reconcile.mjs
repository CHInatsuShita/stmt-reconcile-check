import crypto from 'node:crypto';
import path from 'node:path';

/**
 * Parses currency strings directly into signed integer cents (zero floating-point math).
 * Supports US ($1,234.56), EU (1.234,56), Swiss (1'234.56), accounting parens (($42.50)),
 * spaced minus (- $1,000.00), trailing minus (42.50-), and DR/CR/D suffixes.
 */
export function parseAmountToCents(raw) {
  if (raw === null || raw === undefined) return null;
  let cleaned = String(raw).trim();
  if (!cleaned || cleaned === '-' || cleaned === '—' || cleaned === '–') return null;

  let negative = false;

  if (/^\(.*\)$/.test(cleaned)) {
    negative = true;
    cleaned = cleaned.slice(1, -1).trim();
  }

  if (/^[-−–]/.test(cleaned)) {
    negative = true;
    cleaned = cleaned.slice(1).trim();
  } else if (/[-−–]$/.test(cleaned)) {
    negative = true;
    cleaned = cleaned.slice(0, -1).trim();
  } else if (/\s+(DR|DB|D)$/i.test(cleaned)) {
    negative = true;
    cleaned = cleaned.replace(/\s+(DR|DB|D)$/i, '').trim();
  } else if (/\s+CR$/i.test(cleaned)) {
    cleaned = cleaned.replace(/\s+CR$/i, '').trim();
  }

  cleaned = cleaned
    .replace(/^(US\$|CA\$|A\$|NZ\$|USD|EUR|GBP|CAD|AUD|CHF)\s*/i, '')
    .replace(/[$€£¥'\s\u00A0]/g, '');

  const hasComma = cleaned.includes(',');
  const hasDot = cleaned.includes('.');
  let normalized = cleaned;

  if (hasComma && hasDot) {
    normalized =
      cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')
        ? cleaned.replace(/\./g, '').replace(',', '.')
        : cleaned.replace(/,/g, '');
  } else if (hasComma) {
    const parts = cleaned.split(',');
    const last = parts[parts.length - 1];
    normalized =
      parts.length === 2 && (last.length === 1 || last.length === 2)
        ? `${parts[0]}.${last}`
        : cleaned.replace(/,/g, '');
  }

  if (!/^\d+(\.\d+)?$/.test(normalized)) return null;

  const [wholeStr, fracStr = ''] = normalized.split('.');
  const whole = Number.parseInt(wholeStr, 10);
  if (!Number.isSafeInteger(whole)) return null;

  const frac = Number.parseInt(`${fracStr}00`.slice(0, 2), 10);
  const totalCents = whole * 100 + frac;
  return negative ? -totalCents : totalCents;
}

export function formatCents(cents, symbol = '$') {
  if (cents === null || cents === undefined) return '—';
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toLocaleString('en-US');
  const frac = String(abs % 100).padStart(2, '0');
  return `${sign}${symbol}${whole}.${frac}`;
}

/**
 * RFC-4180 CSV parser supporting quoted fields, escaped quotes, CRLF/LF, and UTF-8 BOM.
 */
export function parseCsv(text) {
  const clean = text.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i += 1;
      row.push(field);
      if (row.some((cell) => cell.trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      if (row.some((cell) => cell.trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((cell) => cell.trim() !== '')) rows.push(row);
  return rows;
}

function detectColumns(headers) {
  const norm = headers.map((h) => h.trim().toLowerCase());
  const findCol = (patterns) => norm.findIndex((h) => patterns.some((re) => re.test(h)));

  return {
    date: findCol([/^date$/, /post.*date/, /trans.*date/, /posting/]),
    description: findCol([/desc/, /memo/, /payee/, /merchant/, /details/, /narrative/, /name/]),
    debit: findCol([/^debit$/, /withdraw/, /money\s*out/, /paid\s*out/, /charge/, /outflow/]),
    credit: findCol([/^credit$/, /deposit/, /money\s*in/, /paid\s*in/, /inflow/, /payment/]),
    amount: findCol([/^amount$/, /^signed\s*amount$/, /^net$/, /^value$/]),
    balance: findCol([/balance/, /running/]),
  };
}

/**
 * Audits a statement CSV string using dual-anchor integer-cent running-balance math.
 *
 * @param {string} csvText
 * @param {object} [options]
 * @param {string} [options.fileName]
 * @param {'checking' | 'credit-card'} [options.mode]
 * @param {number | null} [options.openingBalanceCents]
 * @param {number | null} [options.closingBalanceCents]
 */
export function reconcileStatementCsv(csvText, options = {}) {
  const {
    fileName = 'statement.csv',
    mode = 'checking',
    openingBalanceCents: explicitOpening = null,
    closingBalanceCents: explicitClosing = null,
  } = options;

  const sha256 = crypto.createHash('sha256').update(csvText, 'utf8').digest('hex');
  const rawRows = parseCsv(csvText);
  if (rawRows.length < 2) {
    throw new Error('CSV must include a header row and at least one transaction row.');
  }

  const headers = rawRows[0];
  const cols = detectColumns(headers);
  if (cols.amount === -1 && cols.debit === -1 && cols.credit === -1) {
    throw new Error(
      `Could not find an Amount, Debit, or Credit column in headers: ${headers.join(', ')}`,
    );
  }

  let openingBalanceCents = explicitOpening;
  let closingBalanceCents = explicitClosing;
  const transactions = [];

  for (let r = 1; r < rawRows.length; r += 1) {
    const cells = rawRows[r];
    const date = cols.date >= 0 ? (cells[cols.date] || '').trim() : '';
    const description = cols.description >= 0 ? (cells[cols.description] || '').trim() : '';
    const balanceCents = cols.balance >= 0 ? parseAmountToCents(cells[cols.balance]) : null;

    let debitCents = null;
    let creditCents = null;

    if (cols.debit >= 0 || cols.credit >= 0) {
      const rawDebit = cols.debit >= 0 ? parseAmountToCents(cells[cols.debit]) : null;
      const rawCredit = cols.credit >= 0 ? parseAmountToCents(cells[cols.credit]) : null;
      if (rawDebit !== null && rawDebit !== 0) debitCents = Math.abs(rawDebit);
      if (rawCredit !== null && rawCredit !== 0) creditCents = Math.abs(rawCredit);
    } else if (cols.amount >= 0) {
      const amt = parseAmountToCents(cells[cols.amount]);
      if (amt !== null && amt !== 0) {
        if (amt < 0) debitCents = Math.abs(amt);
        else creditCents = amt;
      }
    }

    // Detect opening/beginning balance sentinel rows embedded in bank CSVs
    if (
      transactions.length === 0 &&
      openingBalanceCents === null &&
      debitCents === null &&
      creditCents === null &&
      balanceCents !== null &&
      /(opening|beginning|previous|brought\s*forward)/i.test(description)
    ) {
      openingBalanceCents = balanceCents;
      continue;
    }

    // Detect closing/ending balance sentinel rows
    if (
      debitCents === null &&
      creditCents === null &&
      balanceCents !== null &&
      /(closing|ending|carried\s*forward)/i.test(description)
    ) {
      closingBalanceCents = balanceCents;
      continue;
    }

    if (debitCents === null && creditCents === null && balanceCents === null) {
      continue;
    }

    transactions.push({
      rowNumber: transactions.length + 1,
      csvLine: r + 1,
      date,
      description,
      debitCents,
      creditCents,
      reportedBalanceCents: balanceCents,
    });
  }

  if (transactions.length === 0) {
    throw new Error('No transaction rows were extracted from the CSV.');
  }

  // If no explicit opening balance was provided, infer from row #1 when row #1 carries a printed balance
  if (openingBalanceCents === null && transactions[0].reportedBalanceCents !== null) {
    const first = transactions[0];
    const effect =
      mode === 'checking'
        ? (first.creditCents ?? 0) - (first.debitCents ?? 0)
        : (first.debitCents ?? 0) - (first.creditCents ?? 0);
    openingBalanceCents = first.reportedBalanceCents - effect;
  }

  // If no explicit closing balance was provided, infer from the last row that has a printed balance
  if (closingBalanceCents === null) {
    for (let i = transactions.length - 1; i >= 0; i -= 1) {
      if (transactions[i].reportedBalanceCents !== null) {
        closingBalanceCents = transactions[i].reportedBalanceCents;
        break;
      }
    }
  }

  let totalDebitsCents = 0;
  let totalCreditsCents = 0;
  let stepAnchor = openingBalanceCents;
  let cumulative = openingBalanceCents;
  let rowsWithBalanceChecked = 0;
  const mismatches = [];

  for (const tx of transactions) {
    const debit = tx.debitCents ?? 0;
    const credit = tx.creditCents ?? 0;
    totalDebitsCents += debit;
    totalCreditsCents += credit;

    const effect = mode === 'checking' ? credit - debit : debit - credit;
    if (cumulative !== null) cumulative += effect;

    // Sparse day-end balance support (Wells Fargo / HSBC / Mercury)
    if (tx.reportedBalanceCents === null) {
      if (stepAnchor !== null) stepAnchor += effect;
      continue;
    }

    rowsWithBalanceChecked += 1;
    if (stepAnchor !== null) {
      const expectedBalanceCents = stepAnchor + effect;
      const deltaCents = tx.reportedBalanceCents - expectedBalanceCents;
      if (deltaCents !== 0) {
        const magnitude = Math.max(debit, credit);
        const likelyFlippedSign = magnitude > 0 && Math.abs(deltaCents) === magnitude * 2;
        mismatches.push({
          rowNumber: tx.rowNumber,
          csvLine: tx.csvLine,
          date: tx.date,
          description: tx.description,
          debitCents: tx.debitCents,
          creditCents: tx.creditCents,
          expectedBalanceCents,
          reportedBalanceCents: tx.reportedBalanceCents,
          deltaCents,
          likelyFlippedSign,
        });
      }
    }

    // Re-anchor step check to isolate root-cause rows without masking cumulative variance
    stepAnchor = tx.reportedBalanceCents;
  }

  const closingVarianceCents =
    closingBalanceCents !== null && cumulative !== null
      ? closingBalanceCents - cumulative
      : null;

  const overallPassed =
    mismatches.length === 0 &&
    (closingVarianceCents === null || closingVarianceCents === 0) &&
    (rowsWithBalanceChecked > 0 || closingBalanceCents !== null);

  return {
    tool: 'stmt-reconcile-check',
    version: '1.0.0',
    fileName: path.basename(fileName),
    sha256,
    mode,
    transactionCount: transactions.length,
    rowsWithBalanceChecked,
    openingBalanceCents,
    totalCreditsCents,
    totalDebitsCents,
    computedClosingCents: cumulative,
    statementClosingCents: closingBalanceCents,
    closingVarianceCents,
    mismatchCount: mismatches.length,
    mismatches,
    overallPassed,
  };
}

/**
 * Built-in realistic business checking CSV with an intentional flipped-sign error on Row #6
 * ($142.85 AWS debit mistakenly recorded as +$142.85 credit -> exact 2x = $285.70 delta).
 */
export function getDemoDiscrepancyCsv() {
  return [
    'Date,Description,Debit,Credit,Balance',
    '2025-12-15,OPENING BALANCE,,,14820.50',
    '2025-12-16,ACH DEPOSIT STRIPE PAYOUT #99182,,6420.00,21240.50',
    '2025-12-17,GUSTO PAYROLL DEBIT RUN #2025-25,4250.00,,16990.50',
    '2025-12-18,WIRE TRANSFER INCOMING ACME LOGISTICS,,3150.00,20140.50',
    '2025-12-19,OFFICE LEASE ACH HARBOR PROPERTIES,2100.00,,18040.50',
    '2025-12-22,FIGMA ORGANIZATION PLAN,75.00,,17965.50',
    '2025-12-23,AWS CLOUD SERVICES SEATTLE WA (SIGN FLIPPED),,142.85,17822.65',
    '2025-12-26,AT&T BUSINESS WIRELESS AUTOPAY,89.40,,17733.25',
    '2025-12-29,ACH DEPOSIT STRIPE PAYOUT #99410,,4890.00,22623.25',
    '2026-01-02,CLOUDFLARE PRO PLAN SAN FRANCISCO,25.00,,22598.25',
    '2026-01-05,CLIENT RETAINER WIRE MERIDIAN LABS,,2750.00,25348.25',
  ].join('\n');
}
