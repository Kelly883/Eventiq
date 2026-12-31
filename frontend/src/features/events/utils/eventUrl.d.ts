export interface EventUrlSource {
  id?: number | string | null;
  slug?: string | null;
  title?: string | null;
  name?: string | null;
}
export declare function slugifyEventText(value: unknown): string;
export declare function eventSlug(event: EventUrlSource | null | undefined): string;
export declare function eventPath(
  event: EventUrlSource | number | string | null | undefined,
  slugOrTitle?: string | null,
): string;
export declare function parseEventIdParam(param: unknown): number | null;
export declare function isCanonicalEventPath(
  pathname: string | null | undefined,
  event: EventUrlSource | null | undefined,
): boolean;
