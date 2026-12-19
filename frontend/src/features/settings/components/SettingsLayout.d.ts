import type { ReactElement } from 'react';

export interface SettingsNavItem {
  to: string;
  labelKey: string;
  label: string;
  description: string;
}

export declare const settingsNavItems: SettingsNavItem[];
declare const SettingsLayout: () => ReactElement;
export default SettingsLayout;
