import { describe, expect, it } from 'vitest';
// @ts-ignore plain JS module
import { resolveEventEnd, eventScheduleError } from '../utils/eventScheduleValidation';
// @ts-ignore plain JS module
import { onboardingErrorMessage } from '../../organizer-onboarding/services/organizerOnboardingApi';

describe('organizer audit fixes', () => {
  it('blank end defaults to start + 3h, never end == start (backend after:start)', () => {
    const end = resolveEventEnd({ startDate: '2027-01-16', startTime: '18:00', endDate: '', endTime: '' });
    expect(end).toEqual({ endDate: '2027-01-16', endTime: '21:00' });
    expect(eventScheduleError({ startDate: '2027-01-16', startTime: '18:00', ...end })).toBeNull();
  });

  it('blank end rolls over midnight', () => {
    expect(resolveEventEnd({ startDate: '2027-01-16', startTime: '22:30', endDate: '', endTime: '' }))
      .toEqual({ endDate: '2027-01-17', endTime: '01:30' });
  });

  it('explicit end is preserved', () => {
    expect(resolveEventEnd({ startDate: '2027-01-16', startTime: '18:00', endDate: '2027-01-16', endTime: '23:00' }))
      .toEqual({ endDate: '2027-01-16', endTime: '23:00' });
  });

  it('SMS not configured (501) surfaces the server message', () => {
    const err = { response: { status: 501, data: { message: 'SMS is not configured on this server.' } } };
    expect(onboardingErrorMessage(err, 'fallback')).toBe('SMS is not configured on this server.');
  });
});
