/**
 * CSV building + browser download helpers for admin exports.
 * Cells whose first non-whitespace char is =, +, -, @ or | are prefixed with a single
 * quote so spreadsheet apps cannot execute them as formulas — audit and
 * user data is attacker-influenced (names, reasons, references).
 */
const FORMULA_PREFIX = /^\s*[=+\-@|]/;

export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (FORMULA_PREFIX.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export interface CsvColumn {
  key?: string;
  label: string;
  value?: (row: any) => unknown;
}

/** columns: [{ key, label }] or strings; rows: array of objects. */
export function buildCsv(columns: Array<string | CsvColumn>, rows: any[]): string {
  const cols: CsvColumn[] = columns.map((c) => (typeof c === 'string' ? { key: c, label: c } : c));
  const lines = [cols.map((c) => escapeCsvCell(c.label)).join(',')];
  for (const row of rows ?? []) {
    lines.push(
      cols
        .map((c) => escapeCsvCell(typeof c.value === 'function' ? c.value(row) : row?.[c.key as string]))
        .join(','),
    );
  }
  // BOM so Excel reads UTF-8 (names, ₦) correctly.
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = window.URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.URL.revokeObjectURL(url);
}

export function downloadCsv(filename: string, columns: Array<string | CsvColumn>, rows: any[]): void {
  downloadBlob(new Blob([buildCsv(columns, rows)], { type: 'text/csv;charset=utf-8' }), filename);
}

export function filenameFromContentDisposition(header: string | undefined, fallback: string): string {
  if (!header) return fallback;
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (utf8) {
    try {
      return decodeURIComponent(utf8[1]);
    } catch {
      return utf8[1];
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(header);
  return plain ? plain[1] : fallback;
}

/**
 * Download an axios blob response. If the server answered JSON instead
 * (e.g. an error envelope or a not-yet-implemented export returning
 * {data:[...]}), surface that instead of saving a mislabelled file:
 * returns { ok:false, json } so the caller can fall back to building
 * CSV from rows. Throws only on network/HTTP errors handled by axios.
 */
export async function downloadBlobResponse(
  response: { data?: unknown; headers?: Record<string, string> },
  fallbackFilename: string,
): Promise<{ ok: boolean; json?: any }> {
  const blob = response?.data instanceof Blob ? response.data : new Blob([(response?.data as string) ?? '']);
  const contentType = response?.headers?.['content-type'] ?? blob.type ?? '';
  if (contentType.includes('application/json')) {
    let json = null;
    try {
      json = JSON.parse(await blob.text());
    } catch {
      json = null;
    }
    return { ok: false, json };
  }
  downloadBlob(
    blob,
    filenameFromContentDisposition(response?.headers?.['content-disposition'], fallbackFilename),
  );
  return { ok: true };
}

export const datedFilename = (base: string, ext = 'csv'): string => `${base}-${new Date().toISOString().slice(0, 10)}.${ext}`;

/**
 * PRD 211: mask an email for CSV export (sensitive data masked).
 * "jane.doe@example.com" -> "ja***@example.com". Non-emails pass
 * through unchanged; empty stays empty.
 */
export function maskEmail(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  const text = String(value);
  const at = text.indexOf('@');
  if (at <= 0) return text;
  const local = text.slice(0, at);
  const domain = text.slice(at + 1);
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***@${domain}`;
}
