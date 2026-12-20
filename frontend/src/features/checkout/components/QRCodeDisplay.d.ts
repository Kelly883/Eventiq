import type { FC } from 'react';

export interface QRCodeDisplayProps {
  data?: string | null;
  qrCodeData?: string | null;
  size?: number | 'sm' | 'md' | 'lg';
  label?: string;
  lazy?: boolean;
  showDownload?: boolean;
  onDownload?: (data: string) => void;
  downloadName?: string;
  loading?: boolean;
}

declare const QRCodeDisplay: FC<QRCodeDisplayProps>;
export default QRCodeDisplay;
