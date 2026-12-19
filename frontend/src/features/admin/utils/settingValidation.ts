/**
 * Semantic validation for platform settings. Type checks alone let
 * commission = -1000 or a fraud threshold of 9000 through; rules here
 * are keyed by setting-key meaning, with generic fallbacks by suffix.
 * Returns the coerced value to send, or an error message. `hint`
 * describes the accepted range for display under the field.
 */
export interface SettingLike {
  settingKey: string;
  valueType: 'string' | 'number' | 'boolean' | 'json' | string;
}

export interface SettingValidation {
  value?: unknown;
  error?: string;
  hint?: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CURRENCY_RE = /^[A-Z]{3}$/;

function numberRule(key: string): { min: number; max: number; integer?: boolean; hint: string } {
  if (/commission|percentage|percent/.test(key)) {
    return { min: 0, max: 100, hint: 'Percentage between 0 and 100.' };
  }
  if (/threshold|risk_score|score/.test(key)) {
    return { min: 0, max: 100, hint: 'Risk score between 0 and 100.' };
  }
  if (/_days$/.test(key)) {
    return { min: 1, max: 36500, integer: true, hint: 'Whole number of days, at least 1.' };
  }
  if (/(_count|_limit|_max|_min|_attempts|_retries)$/.test(key)) {
    return { min: 0, max: 1000000, integer: true, hint: 'Whole number, 0 or more.' };
  }
  if (/amount|fee|price|rate/.test(key)) {
    return { min: 0, max: Number.MAX_SAFE_INTEGER, hint: 'Amount of 0 or more.' };
  }
  return { min: -Number.MAX_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER, hint: 'A number.' };
}

export function settingHint(setting: SettingLike): string | undefined {
  const key = setting.settingKey.toLowerCase();
  if (setting.valueType === 'number') return numberRule(key).hint;
  if (key.endsWith('_email') || key.includes('support_email')) return 'A valid email address.';
  if (key.endsWith('_currency')) return 'Three-letter ISO currency code, e.g. NGN.';
  if (key === 'platform.maintenance_mode') {
    return 'When on, non-admin traffic is blocked from the platform.';
  }
  return undefined;
}

export function validateSetting(setting: SettingLike, draft: string): SettingValidation {
  const key = setting.settingKey.toLowerCase();
  const hint = settingHint(setting);

  if (setting.valueType === 'boolean') {
    if (draft !== 'true' && draft !== 'false') return { error: 'Value must be true or false.', hint };
    return { value: draft === 'true', hint };
  }

  if (setting.valueType === 'number') {
    if (draft.trim() === '') return { error: 'Value is required.', hint };
    const value = Number(draft);
    if (!Number.isFinite(value)) return { error: 'Value must be a number.', hint };
    const rule = numberRule(key);
    if (rule.integer && !Number.isInteger(value)) {
      return { error: `Value must be a whole number. ${rule.hint}`, hint };
    }
    if (value < rule.min || value > rule.max) {
      return { error: `Value is out of range. ${rule.hint}`, hint };
    }
    return { value, hint };
  }

  if (setting.valueType === 'json') {
    try {
      const value: unknown = JSON.parse(draft);
      if (value === null || typeof value !== 'object') {
        return { error: 'Value must be a JSON object or array.', hint };
      }
      return { value, hint };
    } catch {
      return { error: 'Value must be valid JSON.', hint };
    }
  }

  // string
  const value = draft.trim();
  if (key.endsWith('_email') || key.includes('support_email')) {
    if (!EMAIL_RE.test(value)) return { error: 'Value must be a valid email address.', hint };
    return { value, hint };
  }
  if (key.endsWith('_currency')) {
    const upper = value.toUpperCase();
    if (!CURRENCY_RE.test(upper)) {
      return { error: 'Value must be a three-letter ISO currency code, e.g. NGN.', hint };
    }
    return { value: upper, hint };
  }
  if (key.endsWith('.name') || key.endsWith('_name') || key === 'platform.name') {
    if (!value) return { error: 'Value must not be empty.', hint };
    if (value.length > 255) return { error: 'Value must be 255 characters or fewer.', hint };
    return { value, hint };
  }
  if (value.length > 1000) return { error: 'Value must be 1000 characters or fewer.', hint };
  return { value: draft, hint };
}

/**
 * Cross-field fraud rule: the review threshold must stay below the
 * auto-block threshold, otherwise review never triggers. Checked
 * against the other setting's current saved value.
 */
export function validateFraudThresholdPair(
  setting: SettingLike,
  value: unknown,
  allSettings: Array<SettingLike & { settingValue: unknown }>,
): string | undefined {
  const key = setting.settingKey.toLowerCase();
  if (typeof value !== 'number') return undefined;
  const other = (suffix: string) =>
    allSettings.find((s) => s.settingKey.toLowerCase().endsWith(suffix));
  if (key.endsWith('fraud.review_threshold')) {
    const autoBlock = other('fraud.auto_block_threshold');
    if (autoBlock && typeof autoBlock.settingValue === 'number' && value >= autoBlock.settingValue) {
      return `Review threshold (${value}) must be below the auto-block threshold (${autoBlock.settingValue}), otherwise transactions are blocked before they can be reviewed.`;
    }
  }
  if (key.endsWith('fraud.auto_block_threshold')) {
    const review = other('fraud.review_threshold');
    if (review && typeof review.settingValue === 'number' && value <= review.settingValue) {
      return `Auto-block threshold (${value}) must be above the review threshold (${review.settingValue}), otherwise transactions are blocked before they can be reviewed.`;
    }
  }
  return undefined;
}
