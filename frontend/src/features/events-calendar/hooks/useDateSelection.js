import { useCallback, useState } from 'react';
import { localDateKey, parseLocalDateKey } from '../utils/calendarEvents';

/** Selected calendar day as a Date (or null), settable by Date or YYYY-MM-DD. */
export function useDateSelection(initial = null) {
  const [selectedDate, setSelectedDateState] = useState(() =>
    initial instanceof Date ? initial : initial ? parseLocalDateKey(initial) : null,
  );
  const setSelectedDate = useCallback((value) => {
    if (!value) setSelectedDateState(null);
    else if (value instanceof Date) setSelectedDateState(value);
    else setSelectedDateState(parseLocalDateKey(value));
  }, []);
  return {
    selectedDate,
    selectedDateKey: selectedDate ? localDateKey(selectedDate) : null,
    setSelectedDate,
    clearSelectedDate: useCallback(() => setSelectedDateState(null), []),
  };
}
