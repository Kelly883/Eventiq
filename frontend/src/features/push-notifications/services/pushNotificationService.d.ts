export declare function registerDeviceToken(opts?: { token?: string; previousToken?: string | null; deviceName?: string | null }): Promise<any>;
export declare function unregisterDeviceToken(token?: string): Promise<void>;
export declare function getPushPreferences(): Promise<any>;
export declare function updatePushPreferences(p: Record<string, unknown>): Promise<any>;
export declare function sendPushNotification(opts?: { title?: string; body?: string; data?: unknown }): Promise<any>;
