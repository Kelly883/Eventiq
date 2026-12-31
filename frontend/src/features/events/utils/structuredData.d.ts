export declare function isPublicEventForSeo(event: unknown): boolean;
export declare function buildEventJsonLd(
  event: Record<string, unknown> | null | undefined,
  origin?: string,
  now?: Date,
): Record<string, unknown> | null;
export declare function buildEventBreadcrumbJsonLd(
  event: Record<string, unknown> | null | undefined,
  origin?: string,
): Record<string, unknown> | null;
export declare function buildEventDetailJsonLd(
  event: Record<string, unknown> | null | undefined,
  origin?: string,
  now?: Date,
): Record<string, unknown> | null;
export declare function buildHomeJsonLd(origin?: string): Record<string, unknown>;
export declare function buildBrowseItemListJsonLd(
  events: unknown,
  origin?: string,
  name?: string,
): Record<string, unknown> | null;
export declare function serializeJsonLd(data: unknown): string;
export declare function useJsonLd(id: string, data: unknown): void;
