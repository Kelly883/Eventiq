declare module 'react-big-calendar' {
  import * as React from 'react';

  export interface CalendarProps {
    localizer: any;
    events: any[];
    titleAccessor?: string;
    startAccessor: string;
    endAccessor: string;
    date?: Date;
    onNavigate?: (date: Date, view: string, action: string) => void;
    view: string;
    views?: string[];
    onView?: (view: string) => void;
    selectable?: boolean | 'ignoreEvents';
    onSelectEvent?: (event: any) => void;
    onSelectSlot?: (slotInfo: { start: Date; end: Date; action: string }) => void;
    // Correct react-big-calendar prop names (there is no dayProp/eventProp).
    // Both getters may only return { className?, style? }.
    dayPropGetter?: (
      date: Date,
    ) => { className?: string; style?: React.CSSProperties };
    eventPropGetter?: (
      event: any,
      start: Date,
      end: Date,
      isSelected: boolean,
    ) => { className?: string; style?: React.CSSProperties };
    style?: React.CSSProperties;
    [key: string]: any;
  }

  export class Calendar extends React.Component<CalendarProps> {}
  export function dateFnsLocalizer(opts: {
    format: any;
    parse: any;
    startOfWeek: any;
    getDay: any;
    locales: Record<string, any>;
  }): any;
}
