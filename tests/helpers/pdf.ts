import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

/** One positioned text run extracted from a real compiled PDF. */
export interface PdfTextItem {
  page: number;
  str: string;
  /** X coordinate of the text origin in PDF points (origin bottom-left). */
  x: number;
  /** Baseline Y coordinate in PDF points (origin bottom-left). */
  y: number;
  width: number;
  height: number;
  fontName: string;
}

export interface PdfPageInfo {
  page: number;
  width: number;
  height: number;
}

export interface PdfMetadata {
  producer: string;
  creator: string;
  title: string;
}

export interface PdfDocumentText {
  bytes: Buffer;
  numPages: number;
  pages: PdfPageInfo[];
  items: PdfTextItem[];
  pageTexts: string[];
  /** Concatenated text per page, pages separated by newlines. */
  text: string;
  metadata: PdfMetadata;
}

/**
 * Parse a real PDF with pdfjs-dist (legacy Node build) and extract text runs,
 * page geometry and document metadata. No worker is spawned; fonts are not
 * converted, so extraction is deterministic and fast in Node.
 */
export async function extractPdfText(input: Uint8Array | Buffer): Promise<PdfDocumentText> {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorkerFetch: false,
    disableFontFace: true,
    verbosity: 0,
  });
  const doc = await loadingTask.promise;
  try {
    const pages: PdfPageInfo[] = [];
    const items: PdfTextItem[] = [];
    const pageTexts: string[] = [];
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      pages.push({ page: pageNumber, width: viewport.width, height: viewport.height });
      const content = await page.getTextContent();
      let pageText = '';
      for (const rawItem of content.items) {
        if (!('str' in rawItem)) continue;
        const item = rawItem;
        const transform = item.transform;
        items.push({
          page: pageNumber,
          str: item.str,
          x: transform[4] ?? 0,
          y: transform[5] ?? 0,
          width: item.width,
          height: item.height,
          fontName: item.fontName,
        });
        pageText += item.str;
      }
      pageTexts.push(pageText);
    }
    const rawMeta = await doc.getMetadata();
    const info = (rawMeta.info ?? {}) as Record<string, unknown>;
    return {
      bytes,
      numPages: doc.numPages,
      pages,
      items,
      pageTexts,
      text: pageTexts.join('\n'),
      metadata: {
        producer: String(info.Producer ?? ''),
        creator: String(info.Creator ?? ''),
        title: String(info.Title ?? ''),
      },
    };
  } finally {
    await loadingTask.destroy();
  }
}

/** Find the first positioned text item whose string contains the needle. */
export function findTextItem(doc: PdfDocumentText, needle: string): PdfTextItem | undefined {
  return doc.items.find((item) => item.str.includes(needle));
}

/** All positioned text items on a page whose string contains the needle. */
export function findTextItems(doc: PdfDocumentText, needle: string): PdfTextItem[] {
  return doc.items.filter((item) => item.str.includes(needle));
}

export interface TextLineSpan {
  page: number;
  /** Baseline Y (PDF bottom-left coordinates) shared by the line. */
  y: number;
  minX: number;
  maxX: number;
  width: number;
  centerX: number;
  items: PdfTextItem[];
}

/**
 * Horizontal extent of the text line that contains \`item\` (items sharing the
 * same page and baseline Y within \`tolerance\` points). Used to measure real
 * PDF geometry such as a full-width table caption vs a single-column caption.
 */
export function lineSpanFor(doc: PdfDocumentText, item: PdfTextItem, tolerance = 3): TextLineSpan {
  const lineItems = doc.items.filter(
    (candidate) =>
      candidate.page === item.page &&
      Math.abs(candidate.y - item.y) <= tolerance &&
      candidate.str.trim().length > 0,
  );
  const minX = Math.min(...lineItems.map((candidate) => candidate.x));
  const maxX = Math.max(...lineItems.map((candidate) => candidate.x + candidate.width));
  return {
    page: item.page,
    y: item.y,
    minX,
    maxX,
    width: maxX - minX,
    centerX: (minX + maxX) / 2,
    items: lineItems,
  };
}

/**
 * Count the image-paint operations across all pages of a PDF with PDF.js's
 * operator list (a real structural check that raster images were embedded and
 * painted, not just referenced).
 */
export async function countPdfImagePaints(input: Uint8Array | Buffer): Promise<number> {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(bytes), useWorkerFetch: false, disableFontFace: true, verbosity: 0 });
  const doc = await loadingTask.promise;
  try {
    const imageOps = new Set<number>([
      pdfjs.OPS.paintImageXObject,
      pdfjs.OPS.paintInlineImageXObject,
      pdfjs.OPS.paintImageMaskXObject,
      pdfjs.OPS.paintImageXObjectRepeat,
      pdfjs.OPS.paintInlineImageXObjectGroup,
    ]);
    let count = 0;
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      const ops = await page.getOperatorList();
      for (const fn of ops.fnArray) {
        if (imageOps.has(fn)) count += 1;
      }
    }
    return count;
  } finally {
    await loadingTask.destroy();
  }
}

/** Page width/height for a page number, with a clear error if absent. */
export function pageInfo(doc: PdfDocumentText, page: number): PdfPageInfo {
  const info = doc.pages.find((candidate) => candidate.page === page);
  if (!info) throw new Error('PDF page ' + page + ' not found (document has ' + doc.numPages + ' page(s))');
  return info;
}