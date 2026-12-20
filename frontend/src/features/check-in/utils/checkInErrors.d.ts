export interface CheckInVerdict {
  kind: string;
  message: string;
  retryAfterSeconds?: number;
}
export declare function checkInVerdict(err: unknown): CheckInVerdict;
export declare function cameraErrorMessage(err: unknown): string;
export declare function voidErrorMessage(err: unknown): string;
