export declare function mapEventFormErrors(err: unknown): {
  fieldErrors: Record<string, string>;
  message: string | null;
};

export declare function eventStatusLabel(
  event: {
    status?: string;
    raw_status?: string;
    start_datetime?: string;
    end_datetime?: string;
  } | null | undefined,
  now?: Date,
): string;
