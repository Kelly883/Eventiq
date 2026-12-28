import React, { useEffect, useRef, useState } from 'react';
const MAX_FILE_SIZE = 5 * 1024 * 1024;
const ACCEPTED_TYPES = ['image/jpeg','image/png','image/gif','image/webp'];
const ACCEPTED_EXTENSIONS = ['jpg','jpeg','png','gif','webp'];
/**
 * Banner picker: click or drag-and-drop, type/size validation (image only,
 * max 5MB), preview with replace/remove, upload progress when the parent
 * reports it. The parent owns the upload itself (POST
 * /organizer/events/:id/upload-banner after save — a new event has no id).
 */
const BannerUpload = ({ value, onChange, error, onErrorClear, disabled = false, uploadProgress = null, isUploading = false, id = 'banner-upload' }) => {
  const [preview, setPreview] = useState(value || '');
  const [internalError, setInternalError] = useState('');
  const [dragging, setDragging] = useState(false);
  const objectUrlRef = useRef(null); const fileInputRef = useRef(null);
  useEffect(() => { if (value !== objectUrlRef.current) setPreview(value || ''); }, [value]);
  useEffect(() => () => { if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current); }, []);
  const processFile = (file) => {
    if (!file || disabled) return;
    const extension = file.name.split('.').pop()?.toLowerCase();
    if (!ACCEPTED_TYPES.includes(file.type) && !ACCEPTED_EXTENSIONS.includes(extension)) {
      setInternalError('Invalid file type. Only JPG, PNG, GIF, and WebP are allowed.'); return;
    }
    if (file.size > MAX_FILE_SIZE) { setInternalError('File too large. Maximum size is 5MB.'); return; }
    setInternalError(''); onErrorClear?.();
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    const objectUrl = URL.createObjectURL(file); objectUrlRef.current = objectUrl;
    setPreview(objectUrl); onChange?.(file, objectUrl);
  };
  const handleRemove = () => {
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    objectUrlRef.current = null; setPreview(''); setInternalError(''); onErrorClear?.(); onChange?.(null, '');
  };
  const displayError = error || internalError; const busy = disabled || isUploading;
  return (
    <div className="banner-upload">
      <div className={`banner-upload__dropzone focus-within:ring-2 focus-within:ring-[#4f46e5]${dragging ? ' banner-upload__dropzone--dragging' : ''}`}
        onDragOver={(e) => { e.preventDefault(); if (!busy) setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); processFile(e.dataTransfer.files?.[0]); }}>
        {preview ? (
          <div className="banner-upload__preview">
            <img src={preview} alt="Banner preview" className="banner-upload__image" />
            <div className="banner-upload__actions">
              <button type="button" onClick={() => fileInputRef.current?.click()} className="banner-upload__replace inline-flex min-h-[44px] items-center px-3" disabled={busy}>Replace</button>
              <button type="button" onClick={handleRemove} className="banner-upload__remove inline-flex min-h-[44px] items-center" disabled={busy}>Remove</button>
            </div>
          </div>
        ) : (
          <label htmlFor={id} className="banner-upload__label">
            <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="banner-upload__icon h-6 w-6 text-[#4f46e5]"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z" /><circle cx="12" cy="13" r="3.5" /></svg>
            <span className="banner-upload__text">Click to upload banner, or drag and drop an image here</span>
            <span className="banner-upload__hint">1200×628 JPG/PNG/GIF/WEBP, max 5MB</span>
          </label>
        )}
        <input ref={fileInputRef} id={id} type="file" accept="image/jpeg,image/png,image/gif,image/webp"
          aria-label="Upload banner image" aria-invalid={Boolean(displayError)} aria-describedby={displayError ? `${id}-error` : undefined}
          onChange={(e) => { processFile(e.target.files?.[0]); e.target.value = ''; }}
          disabled={busy} className="banner-upload__input" />
      </div>
      {isUploading && (
        <div className="banner-upload__progress" role="status">
          <progress value={uploadProgress ?? undefined} max={100} aria-label="Banner upload progress" />
          <span>{uploadProgress != null ? `Uploading banner… ${Math.round(uploadProgress)}%` : 'Uploading banner…'}</span>
        </div>
      )}
      {displayError && <p id={`${id}-error`} className="banner-upload__error" role="alert">{displayError}</p>}
    </div>
  );
};
export default BannerUpload;
