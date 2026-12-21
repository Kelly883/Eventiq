export function mergeById<T extends { id?: string | number }>(
  existing?: T[],
  incoming?: T[],
  options?: { prependNew?: boolean; idOf?: (row: T) => string | number | null | undefined },
): T[];
