import React, { useEffect, useState, useRef } from 'react';
import { QRCodeSVG } from 'qrcode.react';

const SIZE_MAP = { sm: 192, md: 224, lg: 256 };
const QRCodeDisplay = ({ data, qrCodeData, size = 200, label = 'QR Code', lazy = false, showDownload = false, onDownload, downloadName = 'ticket-qr.svg', loading = false }) => {
  const value = data ?? qrCodeData;
  const px = typeof size === 'number' ? size : (SIZE_MAP[size] ?? 200);
  const containerRef = useRef(null);
  const [render, setRender] = useState(!lazy);

  useEffect(() => {
    if (!lazy) return;
    const el = containerRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          setRender(true);
          observer.disconnect();
        }
      },
      { threshold: 0.1 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [lazy]);

  if (loading) {
    return <div role="status" aria-label="Loading QR code" className="animate-pulse rounded-lg bg-slate-100" style={{ width: px, maxWidth: '100%', aspectRatio: '1', height: 'auto' }} />;
  }
  if (!value) {
    return (
      <div
        ref={containerRef}
        className="flex items-center justify-center text-sm text-gray-500"
        style={{ width: px, maxWidth: '100%', aspectRatio: '1', height: 'auto' }}
        role="img"
        aria-label={label}
      >
        QR code not available
      </div>
    );
  }

  if (!render) {
    return (
      <div
        ref={containerRef}
        className="relative"
        style={{ width: px, maxWidth: '100%', aspectRatio: '1', height: 'auto' }}
        role="img"
        aria-label={label}
      >
        <div className="absolute inset-0 flex items-center justify-center bg-slate-100 rounded-lg border border-slate-200 animate-pulse">
          <span className="text-xs text-slate-400">QR code</span>
        </div>
      </div>
    );
  }

  const handleDownload = () => {
    const svg = containerRef.current?.querySelector('svg');
    if (svg) {
      const blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = downloadName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    }
    onDownload?.(value);
  };
  return (
    <div className="flex flex-col items-center gap-3">
    <div
      ref={containerRef}
      className="relative"
      style={{ width: px, maxWidth: '100%', aspectRatio: '1', height: 'auto' }}
    >
      <QRCodeSVG
        value={value}
        size={px}
        className="h-auto max-w-full"
        level="M"
        includeMargin
        aria-label={label}
        title={label}
      />
    </div>
    {showDownload && (
      <button type="button" onClick={handleDownload} aria-label="Download QR code"
        className="rounded-md px-4 py-2 text-sm font-medium text-indigo-600 hover:text-indigo-800">
        Download QR code
      </button>
    )}
    </div>
  );
};

export default QRCodeDisplay;