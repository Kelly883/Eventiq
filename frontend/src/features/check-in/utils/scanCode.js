/**
 * Scan intake helpers shared by the camera scanner and manual entry.
 *
 * Two payload families reach the desk:
 *  - QR payloads: long signed/encrypted blobs (case-sensitive — never
 *    case-normalize them, that would corrupt the signature).
 *  - Manual ticket codes: short dashed codes staff type by hand
 *    (e.g. TCK-1234, EI-TCK-1001). These are case-insensitive, so
 *    manual entry is normalized to upper case before validation/queue.
 */

const MANUAL_CODE_PATTERN = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)+$/;

/** True for short dashed codes a human would type (not QR blobs). */
export const isManualTicketCode = (value) => {
  const code = String(value || '').trim();
  return code.length >= 5 && code.length <= 32 && MANUAL_CODE_PATTERN.test(code);
};

/**
 * Normalize a manually typed code: trim, and upper-case dashed ticket
 * codes so "tck-1234" matches the issued "TCK-1234". Anything that
 * looks like a QR payload is returned verbatim (case-sensitive).
 */
export const normalizeManualCode = (value) => {
  const code = String(value || '').trim();
  return isManualTicketCode(code) ? code.toUpperCase() : code;
};

/**
 * Accept the payload families the backend issues (signed/encrypted QR
 * blobs and dashed ticket codes, including short TCK- codes) and
 * reject everything else before it hits the queue.
 */
export const isValidScanPayload = (value) => {
  const payload = String(value || '').trim();
  if (!payload) return false;
  if (isManualTicketCode(payload)) return true;
  return payload.startsWith('ey') || payload.length > 50;
};
