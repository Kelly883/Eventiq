import type { AxiosResponse } from 'axios';

export declare const fetchApiKeys: () => Promise<AxiosResponse<any>>;
export declare const createApiKey: (payload: {
  name: string;
  scopes: string[];
  expires_at?: string;
}) => Promise<AxiosResponse<any>>;
export declare const revokeApiKey: (keyId: number | string) => Promise<AxiosResponse<any>>;
export declare const fetchWebhooks: () => Promise<AxiosResponse<any>>;
export declare const createWebhook: (payload: {
  url: string;
  description?: string | null;
  subscribedEvents: string[];
}) => Promise<AxiosResponse<any>>;
export declare const deleteWebhook: (webhookId: number | string) => Promise<AxiosResponse<any>>;
export declare const fetchApiLogs: (page?: number) => Promise<AxiosResponse<any>>;
export declare const testWebhook: (webhookId: number | string) => Promise<AxiosResponse<any>>;
