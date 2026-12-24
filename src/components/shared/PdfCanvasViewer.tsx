"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { useTranslations } from "next-intl";
import { getStoredUser } from "@/lib/auth";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFWorker, RenderTask } from "pdfjs-dist";

interface PdfCanvasViewerProps {
  fileUrl: string;
  className?: string;
}

type PdfJs = typeof import("pdfjs-dist");

let pdfjsPromise: Promise<{ pdfjs: PdfJs; worker: PDFWorker }> | null = null;

/**
 * pdf.js touches browser globals as soon as it is imported, so it is loaded
 * on demand from an effect, never at module level. The worker is created once
 * and shared by every document.
 */
function loadPdfJs(): Promise<{ pdfjs: PdfJs; worker: PDFWorker }> {
  if (!pdfjsPromise) {
    pdfjsPromise = import("pdfjs-dist").then((pdfjs) => {
      // Handing every document the same worker object means closing one
      // document never tears the worker down under the others.
      const port = new Worker(new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url), {
        type: "module",
      });
      // pdf.js types `port` as null-only although it takes a Worker.
      const worker = new pdfjs.PDFWorker({ port: port as unknown as null });
      return { pdfjs, worker };
    });
    // A failed load must not be cached, or a retry would fail the same way.
    pdfjsPromise.catch(() => {
      pdfjsPromise = null;
    });
  }
  return pdfjsPromise;
}

/**
 * Draws a PDF onto canvases instead of handing it to the browser's viewer.
 *
 * That is what keeps it from being saved with a click: there is no toolbar
 * with a download or print button, no embedded file to right-click, and no
 * text layer to copy from. It is a deterrent, not a lock. The bytes still
 * travel to the browser, so someone who opens the network tab can fetch the
 * file; only the storage side (private bucket, short-lived signed URLs) can
 * close that.
 */
export default function PdfCanvasViewer({ fileUrl, className }: PdfCanvasViewerProps) {
  const t = useTranslations("dash");
  const containerRef = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [width, setWidth] = useState(0);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Stamped onto every page so a leaked copy or screenshot points back to the
  // account it came from. Read in an effect: localStorage is browser-only.
  const [watermark, setWatermark] = useState("readamcm.com");

  useEffect(() => {
    const user = getStoredUser();
    if (user) setWatermark([user.full_name, user.email].filter(Boolean).join(" · "));
  }, []);

  useEffect(() => {
    let cancelled = false;
    let task: PDFDocumentLoadingTask | null = null;
    setDoc(null);
    setError(false);

    loadPdfJs()
      .then(({ pdfjs, worker }) => {
        if (cancelled) return null;
        task = pdfjs.getDocument({ url: fileUrl, worker });
        return task.promise;
      })
      .then((pdf) => {
        if (pdf && !cancelled) setDoc(pdf);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });

    return () => {
      cancelled = true;
      void task?.destroy();
    };
  }, [fileUrl, attempt]);

  // Pages are drawn to fit the container, so they are redrawn when it resizes.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      setWidth(Math.floor(entry.contentRect.width));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Save and print shortcuts would otherwise reach the browser's own handlers.
  useEffect(() => {
    function blockShortcuts(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && ["s", "p"].includes(e.key.toLowerCase())) {
        e.preventDefault();
      }
    }
    window.addEventListener("keydown", blockShortcuts);
    return () => window.removeEventListener("keydown", blockShortcuts);
  }, []);

  return (
    <div
      ref={containerRef}
      onContextMenu={(e) => e.preventDefault()}
      className={`select-none overflow-y-auto bg-gray-100 [-webkit-touch-callout:none] print:hidden ${className ?? ""}`}
    >
      {error ? (
        <div className="flex min-h-64 flex-col items-center justify-center gap-3 px-6 text-center text-gray-500">
          <AlertTriangle className="size-7 text-orange-400" />
          <p className="text-sm">{t("pdfLoadFailed")}</p>
          <button
            type="button"
            onClick={() => setAttempt((n) => n + 1)}
            className="rounded-lg border border-gray-200 bg-white px-4 py-2 text-xs font-semibold text-gray-700 transition-colors hover:bg-gray-50"
          >
            {t("tryAgain")}
          </button>
        </div>
      ) : !doc || width === 0 ? (
        <div className="flex min-h-64 items-center justify-center text-sm text-gray-400">
          {t("pdfLoading")}
        </div>
      ) : (
        <div className="mx-auto flex flex-col gap-3 py-3">
          {Array.from({ length: doc.numPages }, (_, i) => (
            <PdfPage key={i + 1} doc={doc} pageNumber={i + 1} width={width} watermark={watermark} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Tiles faint diagonal text over the page. It is drawn into the canvas pixels
 * rather than laid over as an element, so it cannot be hidden from devtools
 * and is present in any screenshot.
 */
function stampWatermark(canvas: HTMLCanvasElement, text: string) {
  const ctx = canvas.getContext("2d");
  if (!ctx || !text) return;
  const size = Math.max(14, Math.round(canvas.width / 28));
  ctx.save();
  ctx.font = `600 ${size}px sans-serif`;
  ctx.fillStyle = "rgba(37, 99, 235, 0.16)";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(-Math.PI / 6);
  const stepY = size * 5;
  const stepX = ctx.measureText(text).width + size * 3;
  const reach = Math.hypot(canvas.width, canvas.height);
  for (let row = 0, y = -reach; y < reach; row++, y += stepY) {
    // Alternate rows are offset so the text does not line up in columns.
    for (let x = -reach + (row % 2 ? stepX / 2 : 0); x < reach; x += stepX) {
      ctx.fillText(text, x, y);
    }
  }
  ctx.restore();
}

function PdfPage({
  doc,
  pageNumber,
  width,
  watermark,
}: {
  doc: PDFDocumentProxy;
  pageNumber: number;
  width: number;
  watermark: string;
}) {
  const holderRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const taskRef = useRef<RenderTask | null>(null);
  const [visible, setVisible] = useState(pageNumber === 1);
  const [ratio, setRatio] = useState(1.414);

  // Pages draw only once they are near the viewport, so a long PDF does not
  // render every page up front.
  useEffect(() => {
    const el = holderRef.current;
    if (!el || visible) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setVisible(true);
      },
      { rootMargin: "600px 0px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [visible]);

  const draw = useCallback(async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const page = await doc.getPage(pageNumber);
    const base = page.getViewport({ scale: 1 });
    setRatio(base.height / base.width);

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const viewport = page.getViewport({ scale: (width / base.width) * dpr });
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    // One canvas cannot take two renders at once, so a resize mid-draw
    // cancels the one in flight before starting the next.
    taskRef.current?.cancel();
    const task = page.render({ canvas, viewport });
    taskRef.current = task;
    await task.promise;
    stampWatermark(canvas, watermark);
  }, [doc, pageNumber, width, watermark]);

  useEffect(() => {
    if (!visible) return;
    void draw().catch(() => {
      // A cancelled render rejects; the draw that replaced it carries on, so
      // there is nothing to surface.
    });
    return () => taskRef.current?.cancel();
  }, [visible, draw]);

  return (
    <div
      ref={holderRef}
      className="mx-auto bg-white shadow-sm"
      style={{ width, height: Math.round(width * ratio) }}
    >
      {visible && <canvas ref={canvasRef} draggable={false} className="size-full" />}
    </div>
  );
}
