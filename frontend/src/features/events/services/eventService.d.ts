export interface EventService {
  getPublicEvents(params?: Record<string, unknown>): Promise<unknown>;
  getPublicEvent(eventId: number | string): Promise<unknown>;
  getRelatedEvents(eventId: number | string): Promise<unknown>;
  getCategories(): Promise<unknown>;
  getList(params?: Record<string, unknown>): Promise<unknown>;
  getById(eventId: number | string): Promise<unknown>;
  create(payload: Record<string, unknown>): Promise<unknown>;
  update(eventId: number | string, payload: Record<string, unknown>): Promise<unknown>;
  delete(eventId: number | string): Promise<unknown>;
  uploadBanner(eventId: number | string, formData: FormData): Promise<unknown>;
}

export declare const eventService: EventService;
