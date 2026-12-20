/**
 * Event start/end validation shared by event create/edit (step 326).
 *
 * The backend enforces end_datetime after:start_datetime
 * (Store/UpdateEventRequest), so an explicitly entered end that is
 * not after the start must fail here with a clear message instead of
 * a round-trip 422. A completely blank end is left alone: the payload
 * defaults it (existing create flow), and only an end the organizer
 * actually typed (date and/or time) is compared — the missing half
 * falls back to the start half, exactly as buildPayload sends it.
 */
export const END_BEFORE_START_ERROR =
  'End must be after the start date and time';

export function eventScheduleError(form) {
  if (!form?.startDate || !form?.startTime) return null;
  if (!form.endDate && !form.endTime) return null;
  const start = new Date(`${form.startDate}T${form.startTime}`);
  const end = new Date(
    `${form.endDate || form.startDate}T${form.endTime || form.startTime}`,
  );
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
  return end > start ? null : END_BEFORE_START_ERROR;
}
