import type { FC } from 'react';

export interface QRCodeDisplayProps {
  data: string;
  size?: number;
  label?: string;
  lazy?: boolean;
}

declare const QRCodeDisplay: FC<QRCodeDisplayProps>;
export default QRCodeDisplay;
