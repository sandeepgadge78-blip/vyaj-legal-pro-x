import {
  buildPdfImportDraft,
  preprocessImageForOcr,
  type PageText,
} from '../core/pdf-extractor.js';
import type { PdfImportDraft } from '../types/legal.js';

export interface PdfWorkerRequest {
  requestId: string;
  pdfBytes: ArrayBuffer;
  forceOcr?: boolean;
  highContrastRetry?: boolean;
  ocrLangs?: string;
  existingPaymentKeys?: string[];
}

export interface PdfWorkerResponse {
  requestId: string;
  status: 'progress' | 'done' | 'error';
  stage?: string;
  progressPct?: number;
  pages?: PageText[];
  draft?: PdfImportDraft;
  error?: string;
}

interface PdfTextItem {
  str?: string;
  hasEOL?: boolean;
  width?: number;
  transform?: number[];
}

interface PdfJsLike {
  GlobalWorkerOptions?: { workerSrc: string };
  getDocument(src: Record<string, unknown>): {
    promise: Promise<{
      numPages: number;
      getPage(num: number): Promise<{
        getTextContent(): Promise<{ items: PdfTextItem[] }>;
        getViewport(opts: { scale: number }): { width: number; height: number };
        render(opts: Record<string, unknown>): { promise: Promise<void> };
      }>;
    }>;
  };
}

export function selectSmartPageNumbers(numPages: number, scanAllPages: boolean = false): number[] {
  if (scanAllPages || numPages <= 15) return Array.from({ length: numPages }, (_, i) => i + 1);
  const set = new Set<number>();
  for (let p = 1; p <= Math.min(12, numPages); p++) set.add(p);
  for (let p = Math.max(1, numPages - 2); p <= numPages; p++) set.add(p);
  return Array.from(set).sort((a, b) => a - b);
}

export function resolvePdfWorkerUrl(baseHref?: string): string | null {
  const href = baseHref ?? (typeof globalThis.location !== 'undefined' ? globalThis.location.href : '');
  if (!href || !/^https?:/i.test(href)) return null;
  return new URL('./pdfjs/pdf.worker.min.mjs', href).href;
}

function reconstructLines(items: PdfTextItem[]): string {
  const lines: string[] = [];
  let current = '';
  let lastY: number | null = null;
  let lastEndX: number | null = null;

  for (const it of items) {
    const s = typeof it.str === 'string' ? it.str : '';
    const x = Array.isArray(it.transform) && typeof it.transform[4] === 'number' ? it.transform[4] : null;
    const y = Array.isArray(it.transform) && typeof it.transform[5] === 'number' ? it.transform[5] : null;
    const w = typeof it.width === 'number' ? it.width : s.length * 4;

    if (lastY !== null && y !== null && Math.abs(y - lastY) > 2.5) {
      if (current.trim()) lines.push(current.trim());
      current = s;
    } else {
      const xGap = lastEndX !== null && x !== null ? x - lastEndX : 0;
      const sep = !current || !s
        ? ''
        : xGap > 30
          ? '   '
          : (!current.endsWith(' ') && !s.startsWith(' ') ? ' ' : '');
      current += sep + s;
    }

    if (it.hasEOL) {
      if (current.trim()) lines.push(current.trim());
      current = '';
      lastY = null;
      lastEndX = null;
    } else {
      if (y !== null) lastY = y;
      if (x !== null) lastEndX = x + w;
    }
  }
  if (current.trim()) lines.push(current.trim());
  return lines.join('\n').trim();
}

async function renderPageToPngBlob(
  page: {
    getViewport(opts: { scale: number }): { width: number; height: number };
    render(opts: Record<string, unknown>): { promise: Promise<void> };
  },
  highContrastRetry: boolean,
): Promise<Blob | null> {
  const viewport = page.getViewport({ scale: highContrastRetry ? 2.4 : 1.8 });
  const w = Math.ceil(viewport.width);
  const h = Math.ceil(viewport.height);

  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    await page.render({ canvasContext: ctx, viewport }).promise;
    const imgData = ctx.getImageData(0, 0, w, h);
    imgData.data.set(preprocessImageForOcr(imgData.data, w, h, highContrastRetry));
    ctx.putImageData(imgData, 0, 0);
    return new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), 'image/png'));
  }

  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    await page.render({ canvasContext: ctx, viewport }).promise;
    const imgData = ctx.getImageData(0, 0, w, h);
    imgData.data.set(preprocessImageForOcr(imgData.data, w, h, highContrastRetry));
    ctx.putImageData(imgData, 0, 0);
    return canvas.convertToBlob({ type: 'image/png' });
  }

  return null;
}

export async function extractPagesRealPdf(
  pdfBytes: Uint8Array,
  options: {
    forceOcr?: boolean;
    highContrastRetry?: boolean;
    scanAllPages?: boolean;
    ocrLangs?: string;
    onProgress?: (stage: string, pct: number) => void;
  } = {},
): Promise<PageText[]> {
  const { forceOcr = false, highContrastRetry = false, scanAllPages = false, ocrLangs = 'eng', onProgress } = options;
  onProgress?.('Loading PDF engine', 10);

  const pdfjs = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as PdfJsLike;
  const workerUrl = resolvePdfWorkerUrl();
  if (pdfjs.GlobalWorkerOptions && workerUrl) {
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  }

  const pdfDoc = await pdfjs.getDocument({
    data: pdfBytes.slice(),
    isEvalSupported: false,
    useSystemFonts: true,
    disableFontFace: true,
  }).promise;

  const targetPages = selectSmartPageNumbers(pdfDoc.numPages, scanAllPages);
  const pages: PageText[] = [];
  let ocrWorker: { recognize(blob: Blob): Promise<{ data: { text: string } }>; terminate(): Promise<unknown> } | null = null;
  try {
    for (let idx = 0; idx < targetPages.length; idx++) {
      const pageNum = targetPages[idx]!;
      onProgress?.(`Reading page ${pageNum}/${pdfDoc.numPages}`, 15 + Math.round(((idx + 1) / targetPages.length) * 65));
      const page = await pdfDoc.getPage(pageNum);
      let pageText = '';
      let usedOcr = false;
      if (!forceOcr) {
        const content = await page.getTextContent();
        pageText = reconstructLines(content.items);
      }
      if (forceOcr || pageText.length < 25) {
        const blob = await renderPageToPngBlob(page, highContrastRetry);
        if (blob) {
          onProgress?.(`Running OCR on page ${pageNum}/${pdfDoc.numPages}`, 25 + Math.round(((idx + 1) / targetPages.length) * 60));
          if (!ocrWorker) {
            const Tesseract = await import('tesseract.js');
            ocrWorker = await Tesseract.createWorker(ocrLangs);
          }
          const result = await ocrWorker.recognize(blob);
          pageText = result.data.text.trim();
          usedOcr = true;
        }
      }
      pages.push({ pageNumber: pageNum, text: pageText, usedOcr });
    }
  } finally {
    if (ocrWorker) await ocrWorker.terminate();
  }
  return pages;
}

const workerGlobal = globalThis as unknown as {
  document?: unknown;
  addEventListener?: (type: string, cb: (ev: { data: PdfWorkerRequest }) => void) => void;
  postMessage?: (msg: PdfWorkerResponse) => void;
};

if (typeof workerGlobal.document === 'undefined' && typeof workerGlobal.addEventListener === 'function' && typeof workerGlobal.postMessage === 'function') {
  const post = workerGlobal.postMessage.bind(workerGlobal);
  workerGlobal.addEventListener('message', async (ev) => {
    const req = ev.data;
    try {
      const rawBytes = new Uint8Array(req.pdfBytes);
      const pages = await extractPagesRealPdf(rawBytes, {
        forceOcr: req.forceOcr,
        highContrastRetry: req.highContrastRetry,
        ocrLangs: req.ocrLangs ?? 'eng+mar',
        onProgress: (stage, progressPct) => {
          post({ requestId: req.requestId, status: 'progress', stage, progressPct });
        },
      });
      post({ requestId: req.requestId, status: 'progress', stage: 'Mapping 13 Court PDF sections', progressPct: 90 });
      const draft = await buildPdfImportDraft({
        pages,
        rawPdfBytes: rawBytes,
        existingPaymentKeys: new Set(req.existingPaymentKeys ?? []),
      });
      post({ requestId: req.requestId, status: 'done', progressPct: 100, pages, draft });
    } catch (err) {
      post({
        requestId: req.requestId,
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
