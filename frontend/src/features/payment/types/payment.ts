export type PaymentGateway = 'paystack' | 'flutterwave';

export type PaymentMethodType = 'card' | 'bank_transfer' | 'ussd' | 'qr' | 'mobile_money';

export type PaymentMethodStatus = 'active' | 'revoked' | 'expired' | 'failed';

export type ConnectStatus = 'not_connected' | 'pending' | 'enabled' | 'disabled';

export interface PaymentMethod {
  readonly id: string;
  readonly gateway: PaymentGateway;
  // gateway_payment_method_id is deliberately NOT exposed by the API:
  // it is a secret-equivalent charge token fallback.
  readonly type: PaymentMethodType;
  readonly status: PaymentMethodStatus;
  readonly reusable: boolean;
  readonly chargeable: boolean;
  readonly brand: string | null;
  readonly lastFour: string | null;
  readonly expiryMonth: number | null;
  readonly expiryYear: number | null;
  readonly bankName: string | null;
  readonly accountName: string | null;
  readonly accountNumberLast4: string | null;
  readonly displayLabel: string;
  readonly isDefault: boolean;
  readonly isExpired: boolean;
  readonly lastUsedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface Payment {
  readonly id: string;
  readonly userId: string;
  readonly reference: string;
  readonly gateway: 'paystack' | 'flutterwave';
  readonly gatewayTransactionId?: string;
  readonly amount: number;
  readonly currency: string;
  readonly status: 'pending' | 'successful' | 'failed' | 'cancelled' | 'refunded';
  readonly paymentType?: string;
  readonly metadata?: Record<string, unknown>;
  readonly paidAt?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface PaystackPaymentResponse {
  readonly status: boolean;
  readonly message: string;
  readonly data?: {
    readonly reference: string;
    readonly status: string;
    readonly amount: number;
    readonly currency: string;
    readonly transaction_date?: string;
    readonly channel?: string;
    readonly gateway_response?: string;
    readonly paid_at?: string;
    readonly customer?: {
      readonly id: number;
      readonly email: string;
      readonly customer_code?: string;
    };
    readonly authorization?: {
      readonly authorization_code?: string;
      readonly bin?: string;
      readonly last4?: string;
      readonly exp_month?: string;
      readonly exp_year?: string;
      readonly channel?: string;
      readonly card_type?: string;
      readonly bank?: string;
      readonly country_code?: string;
      readonly brand?: string;
      readonly reusable?: boolean;
      readonly signature?: string;
      readonly account_name?: string;
    };
  };
}

export interface FlutterwavePaymentResponse {
  readonly status: string;
  readonly message: string;
  readonly data?: {
    readonly id?: number;
    readonly tx_ref?: string;
    readonly flw_ref?: string;
    readonly amount?: number;
    readonly currency?: string;
    readonly status?: string;
    readonly charged_amount?: number;
    readonly payment_type?: string;
    readonly created_at?: string;
    readonly customer?: {
      readonly id?: number;
      readonly email?: string;
      readonly name?: string;
      readonly phone_number?: string;
    };
    readonly card?: {
      readonly first_6digits?: string;
      readonly last_4digits?: string;
      readonly issuer?: string;
      readonly country?: string;
      readonly type?: string;
      readonly expiry?: string;
      readonly token?: string;
    };
  };
}

export interface OrganizerPaymentSettings {
  readonly paystackSubaccountCode?: string | null;
  readonly paystackBusinessName?: string | null;
  readonly paystackRecipientCode?: string | null;
  readonly paystackConnectStatus?: ConnectStatus | null;
  readonly paystackConnectedAt?: string | null;
  readonly flutterwaveSubaccountId?: string | null;
  readonly flutterwaveBusinessReference?: string | null;
  readonly flutterwaveConnectStatus?: ConnectStatus | null;
  readonly flutterwaveConnectedAt?: string | null;
  readonly defaultGateway?: PaymentGateway | null;
  readonly isPaystackConnected: boolean;
  readonly isFlutterwaveConnected: boolean;
}

/** Customer action a gateway can demand mid-charge on a saved method. */
export type ChargeActionType =
  | 'send_otp'
  | 'send_pin'
  | 'send_phone'
  | 'send_birthday'
  | 'open_url'
  | 'pending';

export type SavedChargeStatus = 'success' | 'failed' | 'requires_action' | 'pending';

export interface ChargeAction {
  readonly type: ChargeActionType;
  readonly url?: string | null;
  readonly processor_response?: string | null;
}

export interface SavedMethodChargeResponse {
  readonly order_id: string | null;
  readonly payment_id: string;
  readonly reference: string;
  readonly gateway: PaymentGateway;
  readonly saved_payment_method?: boolean;
  readonly charge_status: SavedChargeStatus;
  readonly requires_action: boolean;
  readonly action: ChargeAction | null;
  readonly message: string | null;
  readonly idempotent?: boolean;
}

export interface SubmitChargeActionRequest {
  readonly action_type: ChargeActionType;
  /** OTP/PIN/phone/birthday; omit only for pending polls. Never persist. */
  readonly value?: string;
}
