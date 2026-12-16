// Excel needs the byte order mark to read the file as UTF-8 (Arabic names and titles)
const UTF8_BOM = '\uFEFF';

const NEEDS_QUOTES = /[",\r\n]/;
// Excel runs a cell that starts with one of these as a formula, and names and titles are typed by users
const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^[+-]?\d+(\.\d+)?$/; // amounts and phone numbers such as +201012345678 are safe

const toCell = (value) => {
  if (value === null || value === undefined) return '';
  let text = value instanceof Date ? value.toISOString() : String(value);
  if (FORMULA_START.test(text) && !PLAIN_NUMBER.test(text)) text = `'${text}`;
  return NEEDS_QUOTES.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

// Builds RFC 4180 CSV text: one header line, then one line per row ({ column: value })
export const toCsv = (columns, rows) => {
  const lines = [columns, ...rows.map((row) => columns.map((column) => row[column]))];
  return UTF8_BOM + lines.map((cells) => `${cells.map(toCell).join(',')}\r\n`).join('');
};
