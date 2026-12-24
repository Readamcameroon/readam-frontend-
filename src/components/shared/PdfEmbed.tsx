"use client";

import PdfCanvasViewer from "@/components/shared/PdfCanvasViewer";

interface PdfEmbedProps {
  title: string;
  fileUrl: string;
  className?: string;
}

/**
 * Shows a lesson PDF. Lessons are view-only, so the file is drawn onto
 * canvases by pdf.js rather than embedded with the browser's own viewer,
 * which would bring a download button and right-click Save with it. Drawing it
 * ourselves also scrolls and zooms properly on iOS, where an iframe showed
 * only the first page.
 */
export default function PdfEmbed({ fileUrl, className }: PdfEmbedProps) {
  return <PdfCanvasViewer fileUrl={fileUrl} className={className} />;
}
