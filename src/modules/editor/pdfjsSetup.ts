import * as pdfjsLib from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFPageProxy } from 'pdfjs-dist';

/**
 * Single place where PDF.js is configured for the bundled build.
 *
 * The worker is imported with Vite's `?url` suffix so it is emitted as a
 * local asset (dev server + production build) and never fetched from a CDN.
 * Setting `workerSrc` here keeps every consumer on the same worker instance.
 */
if (pdfjsLib.GlobalWorkerOptions && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
}

export { pdfjsLib, workerUrl };

export type {
  PageViewport,
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
  RenderTask,
  TextLayer as PdfTextLayer,
} from 'pdfjs-dist';

/** TextContent returned by PDFPageProxy.getTextContent(). */
export type PdfTextContent = Awaited<ReturnType<PDFPageProxy['getTextContent']>>;
/** One text item (a run of glyphs) inside a page's text content. */
export type PdfTextItem = Extract<PdfTextContent['items'][number], { str: string }>;
/** Style record for a font name inside a page's text content. */
export type PdfTextStyle = PdfTextContent['styles'][string];
