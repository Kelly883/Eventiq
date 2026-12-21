/**
 * Append/merge pagination helpers (batch E: steps 229/237/239).
 * mergeById updates rows already shown in place (order preserved),
 * appends genuinely new rows, and never duplicates an id — so a
 * "load more" page or a realtime poll page can be folded into the
 * current list instead of replacing it (which loses scroll/selection
 * and flickers). With prependNew, new rows go on top (audit/fraud
 * polls where newest-first is the list order).
 */
export function mergeById(existing = [], incoming = [], { prependNew = false, idOf = (row) => row?.id } = {}) {
  const incomingById = new Map();
  for (const row of incoming) {
    const id = idOf(row);
    if (id != null) incomingById.set(String(id), row);
  }
  const seen = new Set();
  const merged = existing.map((row) => {
    const id = idOf(row);
    if (id == null) return row;
    seen.add(String(id));
    return incomingById.get(String(id)) ?? row;
  });
  const fresh = [];
  for (const row of incoming) {
    const id = idOf(row);
    if (id == null || seen.has(String(id))) continue;
    seen.add(String(id));
    fresh.push(row);
  }
  return prependNew ? [...fresh, ...merged] : [...merged, ...fresh];
}
