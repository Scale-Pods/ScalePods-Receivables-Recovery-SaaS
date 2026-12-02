import React, { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Sparkles, ZoomIn, ZoomOut } from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface InvoiceDocumentViewerProps {
  documentUrl: string | null;
  isPdf: boolean;
  isImage: boolean;
  isText: boolean;
  documentText: string | null;
}

const MIN_SCALE = 0.5;
const MAX_SCALE = 3;
const SCALE_STEP = 0.25;

export const InvoiceDocumentViewer: React.FC<InvoiceDocumentViewerProps> = ({
  documentUrl,
  isPdf,
  isImage,
  isText,
  documentText,
}) => {
  const [scale, setScale] = useState(1);
  const [pageNumber, setPageNumber] = useState(1);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [renderError, setRenderError] = useState(false);
  const [containerWidth, setContainerWidth] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const viewportRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const renderTaskRef = useRef<RenderTask | null>(null);
  const dragOriginRef = useRef<{ x: number; y: number; left: number; top: number } | null>(null);

  // Measure the scroll viewport so scale=1 (100%) always fits the visible width cleanly.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;

    const updateWidth = () => {
      if (el.clientWidth > 0) setContainerWidth(el.clientWidth);
    };
    updateWidth();

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateWidth);
      return () => window.removeEventListener('resize', updateWidth);
    }

    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Reset zoom and scroll when switching between uploaded files.
  useEffect(() => {
    setScale(1);
    setPageNumber(1);
    if (viewportRef.current) {
      viewportRef.current.scrollTop = 0;
      viewportRef.current.scrollLeft = 0;
    }
  }, [documentUrl]);

  // Support Ctrl/Cmd + mouse wheel (and trackpad pinch) to zoom inside the viewer without browser page zoom.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.15 : -0.15;
      setScale((current) =>
        Math.min(MAX_SCALE, Math.max(MIN_SCALE, Number((current + delta).toFixed(2))))
      );
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  useEffect(() => {
    if (!documentUrl || !isPdf) {
      setPdfDoc(null);
      setPageNumber(1);
      return;
    }

    let cancelled = false;
    let loadingTask: PDFDocumentLoadingTask | null = null;

    setRenderError(false);
    setPdfDoc(null);
    setPageNumber(1);

    loadingTask = pdfjsLib.getDocument({ url: documentUrl });
    loadingTask.promise
      .then((doc) => {
        if (!cancelled) {
          setPdfDoc(doc);
          setPageNumber(1);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          console.error('Unable to open PDF document', error);
          setRenderError(true);
        }
      });

    return () => {
      cancelled = true;
      renderTaskRef.current?.cancel();
      if (loadingTask) void loadingTask.destroy().catch(() => undefined);
    };
  }, [documentUrl, isPdf]);

  useEffect(() => {
    if (!isPdf || !pdfDoc) return;

    let cancelled = false;
    renderTaskRef.current?.cancel();

    pdfDoc
      .getPage(pageNumber)
      .then((page) => {
        if (cancelled) return;
        const canvas = canvasRef.current;
        const context = canvas?.getContext('2d');
        if (!canvas || !context) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const availableWidth = containerWidth > 40 ? containerWidth - 28 : 0;
        const fitScale =
          availableWidth > 0 && baseViewport.width > 0
            ? Math.min(2, Math.max(0.4, availableWidth / baseViewport.width))
            : 1;
        const effectiveScale = Math.max(0.25, fitScale * scale);

        const viewport = page.getViewport({ scale: effectiveScale });
        const outputScale = Math.min(Math.max(window.devicePixelRatio || 1, 2), 3);
        canvas.width = Math.floor(viewport.width * outputScale);
        canvas.height = Math.floor(viewport.height * outputScale);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const renderTask = page.render({
          canvas,
          canvasContext: context,
          viewport,
          transform: outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined,
        });
        renderTaskRef.current = renderTask;

        renderTask.promise.catch((error) => {
          if (!cancelled && error?.name !== 'RenderingCancelledException') {
            console.error('Unable to render PDF page', error);
            setRenderError(true);
          }
        });
      })
      .catch((error) => {
        if (!cancelled) {
          console.error('Unable to load PDF page', error);
          setRenderError(true);
        }
      });

    return () => {
      cancelled = true;
      renderTaskRef.current?.cancel();
    };
  }, [isPdf, pdfDoc, pageNumber, scale, containerWidth]);

  const zoomIn = () => setScale((current) => Math.min(MAX_SCALE, Number((current + SCALE_STEP).toFixed(2))));
  const zoomOut = () => setScale((current) => Math.max(MIN_SCALE, Number((current - SCALE_STEP).toFixed(2))));
  const resetZoom = () => setScale(1);
  const prevPage = () => setPageNumber((current) => Math.max(1, current - 1));
  const nextPage = () => {
    if (pdfDoc) setPageNumber((current) => Math.min(current + 1, pdfDoc.numPages));
  };

  // Click-and-drag panning makes inspecting zoomed invoices effortless.
  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = viewportRef.current;
    if (!el || e.button !== 0) return;
    if (el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight) return;
    dragOriginRef.current = {
      x: e.clientX,
      y: e.clientY,
      left: el.scrollLeft,
      top: el.scrollTop,
    };
    setIsDragging(true);
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = viewportRef.current;
    const origin = dragOriginRef.current;
    if (!el || !origin) return;
    el.scrollLeft = origin.left - (e.clientX - origin.x);
    el.scrollTop = origin.top - (e.clientY - origin.y);
  };

  const stopDragging = () => {
    dragOriginRef.current = null;
    setIsDragging(false);
  };

  const imagePixelWidth =
    containerWidth > 40 ? Math.max(200, Math.round((containerWidth - 28) * scale)) : undefined;

  return (
    <div className="relative flex-1 min-h-0 h-full w-full flex flex-col overflow-hidden">
      <div
        ref={viewportRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={stopDragging}
        onMouseLeave={stopDragging}
        className={`document-canvas relative flex-1 min-h-0 overflow-auto bg-slate-100/70 dark:bg-[#08090F] ${
          isDragging ? 'cursor-grabbing' : scale > 1 ? 'cursor-grab' : ''
        }`}
      >
        <div className="min-h-full w-max min-w-full flex items-start justify-center p-3 pb-14">
          {isPdf && (
            <>
              {pdfDoc && !renderError ? (
                <canvas
                  ref={canvasRef}
                  className="h-fit w-fit max-w-none bg-white shadow-[0_8px_30px_rgba(0,0,0,0.14)] dark:shadow-black/50"
                />
              ) : (
                <div className="flex flex-col items-center justify-center gap-2 py-16 text-xs text-zinc-500 dark:text-zinc-400">
                  {renderError ? 'Unable to display this PDF.' : 'Loading document...'}
                </div>
              )}
            </>
          )}

          {isImage && documentUrl && (
            <img
              src={documentUrl}
              alt="Uploaded invoice document"
              draggable={false}
              className="h-auto max-w-none select-none object-contain bg-white shadow-[0_8px_30px_rgba(0,0,0,0.14)] dark:shadow-black/50"
              style={imagePixelWidth ? { width: `${imagePixelWidth}px` } : { width: `${scale * 100}%` }}
            />
          )}

          {isText && (
            <pre
              className="w-full max-w-none overflow-visible whitespace-pre-wrap p-4 font-mono leading-relaxed text-zinc-700 dark:text-zinc-300"
              style={{ fontSize: `${11 * scale}px` }}
            >
              {documentText || 'Reading text document...'}
            </pre>
          )}

          {!documentUrl && (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 py-16 text-zinc-500 dark:text-zinc-400">
              <Sparkles className="w-8 h-8 text-zinc-400 dark:text-zinc-600" />
              <span className="text-xs font-medium">No document available</span>
            </div>
          )}
        </div>
      </div>

      {/* Floating zoom & page controls stay pinned cleanly even while scrolling */}
      {documentUrl && (
        <div className="pointer-events-auto absolute bottom-3 right-3 z-20 flex items-center gap-1 rounded-xl border border-slate-200/90 dark:border-white/10 bg-white/95 dark:bg-[#0C0D18]/95 p-1 shadow-lg backdrop-blur-md">
          <button
            type="button"
            onClick={zoomOut}
            disabled={scale <= MIN_SCALE}
            aria-label="Zoom out"
            title="Zoom out"
            className="p-1.5 rounded-lg text-zinc-600 dark:text-zinc-300 hover:text-purple-600 dark:hover:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-900/20 transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={resetZoom}
            title="Reset zoom to fit width (100%)"
            className="px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums text-zinc-600 dark:text-zinc-300 hover:text-purple-600 dark:hover:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-900/20 transition-colors cursor-pointer"
          >
            {Math.round(scale * 100)}%
          </button>
          <button
            type="button"
            onClick={zoomIn}
            disabled={scale >= MAX_SCALE}
            aria-label="Zoom in"
            title="Zoom in"
            className="p-1.5 rounded-lg text-zinc-600 dark:text-zinc-300 hover:text-purple-600 dark:hover:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-900/20 transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          {isPdf && pdfDoc && pdfDoc.numPages > 1 && (
            <>
              <span className="mx-0.5 h-4 w-px bg-slate-200 dark:bg-white/10" />
              <button
                type="button"
                onClick={prevPage}
                disabled={pageNumber <= 1}
                aria-label="Previous page"
                title="Previous page"
                className="p-1.5 rounded-lg text-zinc-600 dark:text-zinc-300 hover:text-purple-600 dark:hover:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-900/20 transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="px-1 text-[10px] font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                {pageNumber}/{pdfDoc.numPages}
              </span>
              <button
                type="button"
                onClick={nextPage}
                disabled={pageNumber >= pdfDoc.numPages}
                aria-label="Next page"
                title="Next page"
                className="p-1.5 rounded-lg text-zinc-600 dark:text-zinc-300 hover:text-purple-600 dark:hover:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-900/20 transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
};
