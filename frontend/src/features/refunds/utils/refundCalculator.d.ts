export declare function calculateRefundAmount(ticketPrice: number, policy?: any, opts?: { eventStarted?: boolean }): number;
export declare function refundBreakdown(ticketPrice: number, policy?: any, opts?: { eventStarted?: boolean }): { original: number; refund: number; retained: number; percentage: number };
