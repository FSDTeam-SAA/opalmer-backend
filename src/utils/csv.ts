// Hand-built CSV (RFC 4180) with spreadsheet formula-injection protection.

/** Escapes one cell. Text starting with = + - @ (or tab/CR) is prefixed with ' so spreadsheets never run it as a formula. */
export const csvCell = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  let text = value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
};

export const toCsv = (header: unknown[], rows: unknown[][]): string =>
  [header, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
