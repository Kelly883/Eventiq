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
      <div className={`banner-upload__dropzone${dragging ? ' banner-upload__dropzone--dragging' : ''}`}
        onDragOver={(e) => { e.preventDefault(); if (!busy) setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); processFile(e.dataTransfer.files?.[0]); }}>
        {preview ? (
          <div className="banner-upload__preview">
            <img src={preview} alt="Banner preview" className="banner-upload__image" />
            <div className="banner-upload__actions">
              <button type="button" onClick={() => fileInputRef.current?.click()} className="banner-upload__replace" disabled={busy}>Replace</button>
              <button type="button" onClick={handleRemove} className="banner-upload__remove" disabled={busy}>Remove</button>
            </div>
          </div>
        ) : (
          <label htmlFor={id} className="banner-upload__label">
            <span className="banner-upload__icon" aria-hidden="true">📷</span>
            <span className="banner-upload__text">Click to upload banner, or drag and drop an image here</span>
            <span className="banner-upload__hint">1200×628 JPG/PNG/GIF/WEBP, max 5MB</span>
          </label>
        )}
        <input ref={fileInputRef} id={id} type="file" accept="image/jpeg,image/png,image/gif,image/webp"
          aria-label="Upload banner image" aria-describedby={displayError ? `${id}-error` : undefined}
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
