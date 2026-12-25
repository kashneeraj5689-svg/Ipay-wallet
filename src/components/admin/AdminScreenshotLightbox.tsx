import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Maximize2, Minimize2, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';
import { isValidSafeImageUrl } from '../../lib/utils';

export interface LightboxMetaChip {
  label: string;
  value: string;
  mono?: boolean;
}

interface AdminScreenshotLightboxProps {
  open: boolean;
  src?: string | null;
  loading?: boolean;
  title?: string;
  subtitle?: string;
  metaChips?: LightboxMetaChip[];
  onClose: () => void;
  footerActions?: React.ReactNode;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;

export function AdminScreenshotLightbox({
  open,
  src,
  loading = false,
  title = 'Payment Screenshot Proof',
  subtitle,
  metaChips = [],
  onClose,
  footerActions,
}: AdminScreenshotLightboxProps) {
  const [zoom, setZoom] = useState(1);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({
    w: typeof window !== 'undefined' ? window.innerWidth : 1280,
    h: typeof window !== 'undefined' ? window.innerHeight : 800,
  });

  const pinchStartDistRef = useRef<number | null>(null);
  const pinchStartZoomRef = useRef<number>(1);
  const didPinchRef = useRef<boolean>(false);

  useEffect(() => {
    if (!open) {
      setZoom(1);
      setNaturalSize(null);
      return;
    }
    setZoom(1);
    setNaturalSize(null);
    setViewportSize({
      w: window.innerWidth,
      h: window.innerHeight,
    });

    const handleResize = () => {
      setViewportSize({
        w: window.innerWidth,
        h: window.innerHeight,
      });
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === '+' || e.key === '=') {
        setZoom((prev) => Math.min(MAX_ZOOM, Number((prev + 0.5).toFixed(2))));
      } else if (e.key === '-') {
        setZoom((prev) => Math.max(MIN_ZOOM, Number((prev - 0.5).toFixed(2))));
      } else if (e.key === '0') {
        setZoom(1);
      }
    };

    window.addEventListener('resize', handleResize);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  useEffect(() => {
    setZoom(1);
    setNaturalSize(null);
  }, [src]);

  const handleZoomIn = useCallback(() => {
    setZoom((prev) => Math.min(MAX_ZOOM, Number((prev + 0.5).toFixed(2))));
  }, []);

  const handleZoomOut = useCallback(() => {
    setZoom((prev) => Math.max(MIN_ZOOM, Number((prev - 0.5).toFixed(2))));
  }, []);

  const handleResetZoom = useCallback(() => {
    setZoom(1);
  }, []);

  const handleImageClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    if (didPinchRef.current) {
      didPinchRef.current = false;
      return;
    }
    setZoom((prev) => (prev > 1.05 ? 1 : 2.25));
  }, []);

  const handleWheel = useCallback((e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.25 : -0.25;
      setZoom((prev) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number((prev + delta).toFixed(2)))));
    }
  }, []);

  const handleTouchStart = useCallback(
    (e: React.TouchEvent) => {
      if (e.touches.length === 2) {
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        pinchStartDistRef.current = Math.hypot(dx, dy);
        pinchStartZoomRef.current = zoom;
        didPinchRef.current = true;
      }
    },
    [zoom]
  );

  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchStartDistRef.current && pinchStartDistRef.current > 0) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const currentDist = Math.hypot(dx, dy);
      const nextZoom = Math.min(
        MAX_ZOOM,
        Math.max(MIN_ZOOM, Number(((pinchStartZoomRef.current * currentDist) / pinchStartDistRef.current).toFixed(2)))
      );
      setZoom(nextZoom);
    }
  }, []);

  const handleTouchEnd = useCallback((e: React.TouchEvent) => {
    if (e.touches.length < 2) {
      pinchStartDistRef.current = null;
    }
  }, []);

  if (!open) return null;

  const hasValidImage = isValidSafeImageUrl(src);

  // Compute fitted pixel dimensions inside 95vw x 90vh (accounting for top/bottom chrome) so zoom scales predictably & scrolls all edges cleanly
  let zoomedWidthPx: number | undefined;
  let zoomedHeightPx: number | undefined;
  if (zoom > 1 && naturalSize && naturalSize.w > 0 && naturalSize.h > 0) {
    const maxW = viewportSize.w * 0.95;
    const maxH = viewportSize.h * 0.85;
    const fitScale = Math.min(maxW / naturalSize.w, maxH / naturalSize.h);
    zoomedWidthPx = Math.round(naturalSize.w * fitScale * zoom);
    zoomedHeightPx = Math.round(naturalSize.h * fitScale * zoom);
  }

  return (
    <div
      className="fixed inset-0 z-[100] bg-black/95 flex flex-col text-white"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      {/* Top Toolbar */}
      <div className="px-3 sm:px-6 py-3 border-b border-white/15 bg-black/85 flex flex-wrap items-center justify-between gap-2.5 sm:gap-4 shrink-0">
        <div className="min-w-0 flex-1 basis-[200px]">
          <div className="flex items-center gap-3 flex-wrap">
            <h3 className="text-sm sm:text-base font-bold text-white truncate">{title}</h3>
            {subtitle && (
              <span className="text-xs text-slate-300 font-mono truncate">{subtitle}</span>
            )}
          </div>
          {metaChips.length > 0 && (
            <div className="flex items-center gap-2 flex-wrap mt-1.5">
              {metaChips.map((chip) => (
                <span
                  key={`${chip.label}-${chip.value}`}
                  className="px-2.5 py-0.5 rounded-md bg-white/10 border border-white/15 text-[11px] text-slate-200 inline-flex items-center gap-1.5"
                >
                  <span className="text-slate-400">{chip.label}:</span>
                  <strong className={chip.mono ? 'font-mono text-white' : 'text-white'}>
                    {chip.value}
                  </strong>
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {hasValidImage && (
            <div className="inline-flex items-center gap-1 rounded-xl bg-white/10 border border-white/15 p-1">
              <button
                type="button"
                onClick={handleZoomOut}
                disabled={zoom <= MIN_ZOOM}
                className="min-h-[32px] min-w-[32px] rounded-lg hover:bg-white/15 disabled:opacity-40 flex items-center justify-center text-white cursor-pointer"
                title="Zoom Out (-)"
                aria-label="Zoom out"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={handleResetZoom}
                className="min-h-[32px] px-2 rounded-lg hover:bg-white/15 text-xs font-mono font-bold text-white tabular-nums cursor-pointer"
                title="Reset Zoom (0)"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                onClick={handleZoomIn}
                disabled={zoom >= MAX_ZOOM}
                className="min-h-[32px] min-w-[32px] rounded-lg hover:bg-white/15 disabled:opacity-40 flex items-center justify-center text-white cursor-pointer"
                title="Zoom In (+)"
                aria-label="Zoom in"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setZoom((prev) => (prev > 1.05 ? 1 : 2.25))}
                className="min-h-[32px] px-2 rounded-lg hover:bg-white/15 text-[11px] font-semibold text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                title={zoom > 1.05 ? 'Fit to screen' : 'Zoom 225%'}
              >
                {zoom > 1.05 ? (
                  <>
                    <Minimize2 className="w-3.5 h-3.5" />
                    Fit
                  </>
                ) : (
                  <>
                    <Maximize2 className="w-3.5 h-3.5" />
                    Zoom
                  </>
                )}
              </button>
              {zoom > 1 && (
                <button
                  type="button"
                  onClick={handleResetZoom}
                  className="min-h-[32px] min-w-[32px] rounded-lg hover:bg-white/15 flex items-center justify-center text-slate-300 cursor-pointer"
                  title="Reset view"
                  aria-label="Reset view"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={onClose}
            className="min-h-[38px] px-4 rounded-xl bg-white hover:bg-slate-200 text-[#0F172A] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shadow-lg"
            aria-label="Close full-screen screenshot viewer"
          >
            <X className="w-4 h-4" />
            Close
          </button>
        </div>
      </div>

      {/* Main Image Viewport */}
      <div
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            onClose();
          }
        }}
        onWheel={handleWheel}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        className="flex-1 overflow-auto flex p-2 sm:p-4 touch-pan-x touch-pan-y"
      >
        {loading ? (
          <div className="m-auto flex flex-col items-center gap-3 text-slate-300">
            <Loader2 className="w-8 h-8 animate-spin text-white" />
            <p className="text-xs font-medium">Loading full-resolution screenshot...</p>
          </div>
        ) : hasValidImage ? (
          <div className="m-auto flex items-center justify-center">
            <img
              src={src}
              alt={title}
              referrerPolicy="no-referrer"
              draggable={false}
              onClick={handleImageClick}
              onLoad={(e) => {
                const img = e.currentTarget;
                if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                  setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
                }
              }}
              style={
                zoom > 1 && zoomedWidthPx && zoomedHeightPx
                  ? {
                      width: `${zoomedWidthPx}px`,
                      height: `${zoomedHeightPx}px`,
                      maxWidth: 'none',
                      maxHeight: 'none',
                    }
                  : zoom > 1
                    ? {
                        transform: `scale(${zoom})`,
                        transformOrigin: 'center center',
                      }
                    : undefined
              }
              className={
                zoom > 1
                  ? 'object-contain rounded-lg shadow-2xl cursor-zoom-out select-none'
                  : 'max-w-[95vw] max-h-[90vh] w-auto h-auto object-contain rounded-lg shadow-2xl cursor-zoom-in select-none'
              }
            />
          </div>
        ) : (
          <div className="m-auto text-center space-y-2 text-slate-400">
            <p className="text-sm font-semibold text-slate-200">No screenshot available</p>
            <p className="text-xs">The payment screenshot could not be loaded for this order.</p>
          </div>
        )}
      </div>

      {/* Subtle Hint + Optional Action Bar */}
      <div className="px-4 sm:px-6 py-2.5 border-t border-white/15 bg-black/80 flex items-center justify-between gap-4 shrink-0 flex-wrap">
        <p className="text-[11px] text-slate-400">
          Click image or pinch to zoom ({Math.round(zoom * 100)}%) · Press Esc or Close (X) to exit
        </p>
        {footerActions && <div className="flex items-center gap-2">{footerActions}</div>}
      </div>
    </div>
  );
}
