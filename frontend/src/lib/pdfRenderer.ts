/**
 * Universal PDF Page Renderer, Full Text-Layer Extractor & High-Resolution Edited PDF Exporter
 * Powered by PDF.js (local /pdfjs/ assets with CDN fallback) + HTML5 Canvas + jsPDF
 */

export interface DetectedTextMatch {
  page: number; // 1-indexed
  key: 'clientName' | 'projectCity' | 'model' | 'offerNo' | 'price' | 'dearSalutation';
  xPercent: number;
  yPercent: number;
  widthPercent: number;
  heightPercent: number;
  originalText: string;
}

export interface PdfPageInfo {
  pageNumber: number; // 1-indexed
  imageDataUrl: string; // High-res PNG of the original PDF page
  widthPt: number;
  heightPt: number;
  widthMm: number;
  heightMm: number;
  displayWidth: number; // Normalized CSS px width (793.28 for A4 portrait)
  displayHeight: number;
  canvasWidth: number;
  canvasHeight: number;
  orientation: 'p' | 'l';
}

export interface PdfTextBlock {
  id: string;
  page: number; // 1-indexed
  originalText: string;
  text: string;
  source: 'native' | 'added';
  /** Current position & dimensions (% of page displayWidth / displayHeight) */
  xPercent: number;
  yPercent: number;
  widthPercent: number;
  heightPercent: number;
  /** Original bounding box (% of page) used to seamlessly mask original PDF glyphs once modified/deleted */
  origXPercent: number;
  origYPercent: number;
  origWidthPercent: number;
  origHeightPercent: number;
  /** Typography (fontSize is in CSS px relative to page displayWidth) */
  fontSize: number;
  fontFamily: string;
  fontWeight: 'normal' | 'bold';
  fontStyle: 'normal' | 'italic';
  textDecoration: 'none' | 'underline';
  textAlign: 'left' | 'center' | 'right';
  color: string;
  /** Sampled background fill color behind native text, or 'transparent' for new text */
  bgColor: string;
  /** True if text, position, size, or styling differs from the untouched PDF */
  isModified: boolean;
  /** True if user erased/deleted this native block (mask remains drawn, no text rendered) */
  isDeleted?: boolean;
}

export interface PdfWhiteoutBox {
  id: string;
  page: number;
  xPercent: number;
  yPercent: number;
  widthPercent: number;
  heightPercent: number;
  color: string;
}

export interface PdfImageOverlay {
  id: string;
  page: number;
  dataUrl: string;
  name: string;
  xPercent: number;
  yPercent: number;
  widthPercent: number;
  heightPercent: number;
}

export interface UploadedPdfEditorState {
  textBlocks: PdfTextBlock[];
  whiteoutBoxes: PdfWhiteoutBox[];
  imageOverlays: PdfImageOverlay[];
}

export interface RenderedPdfResult {
  numPages: number;
  pages: PdfPageInfo[];
  pageImages: string[];
  textBlocks: PdfTextBlock[];
  matches: DetectedTextMatch[];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((n) => n.toString(16).padStart(2, '0'))
      .join('')
  );
}

/**
 * Loads PDF.js from local /pdfjs/ static bundle first (works offline & behind firewalls),
 * with automatic fallback to cdnjs if unavailable.
 */
async function ensurePdfJsLoaded(): Promise<any> {
  if (typeof window === 'undefined') {
    throw new Error('PDF rendering requires a browser environment');
  }

  const existing = (window as any).pdfjsLib;
  if (existing && typeof existing.getDocument === 'function') {
    return existing;
  }

  const loadScript = (src: string, workerSrc: string): Promise<any> =>
    new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.onload = () => {
        const loaded = (window as any).pdfjsLib;
        if (loaded && typeof loaded.getDocument === 'function') {
          loaded.GlobalWorkerOptions.workerSrc = workerSrc;
          resolve(loaded);
        } else {
          reject(new Error(`PDF.js loaded from ${src} but pdfjsLib was undefined`));
        }
      };
      script.onerror = () => reject(new Error(`Failed to load PDF.js from ${src}`));
      document.head.appendChild(script);
    });

  try {
    return await loadScript('/pdfjs/pdf.min.js', '/pdfjs/pdf.worker.min.js');
  } catch {
    return await loadScript(
      'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
      'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'
    );
  }
}

/**
 * Samples background color from a 2px ring outside a text box and dominant ink color inside it.
 * This lets edited text seamlessly blend over white paper, colored banners, or shaded table rows.
 */
function sampleBoxColors(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  canvasHeight: number,
  x: number,
  y: number,
  w: number,
  h: number
): { bgColor: string; textColor: string } {
  try {
    const pad = 3;
    const rx = Math.max(0, Math.floor(x - pad));
    const ry = Math.max(0, Math.floor(y - pad));
    const rw = Math.min(canvasWidth - rx, Math.ceil(w + pad * 2));
    const rh = Math.min(canvasHeight - ry, Math.ceil(h + pad * 2));

    if (rw <= 2 || rh <= 2) {
      return { bgColor: '#ffffff', textColor: '#111827' };
    }

    const imgData = ctx.getImageData(rx, ry, rw, rh).data;

    // 1. Sample outer perimeter pixels for dominant background color (bucketed in 16-unit bins)
    const buckets = new Map<string, { count: number; r: number; g: number; b: number }>();
    const addBgPixel = (px: number, py: number) => {
      if (px < 0 || py < 0 || px >= rw || py >= rh) return;
      const idx = (py * rw + px) * 4;
      const a = imgData[idx + 3];
      if (a < 100) return;
      const r = imgData[idx];
      const g = imgData[idx + 1];
      const b = imgData[idx + 2];
      const key = `${r >> 4}_${g >> 4}_${b >> 4}`;
      const bkt = buckets.get(key);
      if (bkt) {
        bkt.count++;
        bkt.r += r;
        bkt.g += g;
        bkt.b += b;
      } else {
        buckets.set(key, { count: 1, r, g, b });
      }
    };

    const stepX = Math.max(1, Math.floor(rw / 24));
    for (let px = 0; px < rw; px += stepX) {
      addBgPixel(px, 0);
      addBgPixel(px, 1);
      addBgPixel(px, rh - 1);
      addBgPixel(px, rh - 2);
    }
    const stepY = Math.max(1, Math.floor(rh / 10));
    for (let py = 0; py < rh; py += stepY) {
      addBgPixel(0, py);
      addBgPixel(1, py);
      addBgPixel(rw - 1, py);
      addBgPixel(rw - 2, py);
    }

    let bgR = 255;
    let bgG = 255;
    let bgB = 255;
    let maxCount = 0;
    buckets.forEach((bkt) => {
      if (bkt.count > maxCount) {
        maxCount = bkt.count;
        bgR = bkt.r / bkt.count;
        bgG = bkt.g / bkt.count;
        bgB = bkt.b / bkt.count;
      }
    });

    // Snap near-white backgrounds cleanly to pure white
    if (bgR > 244 && bgG > 244 && bgB > 244) {
      bgR = 255;
      bgG = 255;
      bgB = 255;
    }

    const bgColor = rgbToHex(bgR, bgG, bgB);

    // 2. Sample inner pixels with strong contrast against bgColor to estimate text ink color
    const inkSamples: Array<{ dist: number; r: number; g: number; b: number }> = [];
    const innerStepX = Math.max(1, Math.floor(rw / 60));
    const innerStepY = Math.max(1, Math.floor(rh / 18));
    for (let py = pad; py < rh - pad; py += innerStepY) {
      for (let px = pad; px < rw - pad; px += innerStepX) {
        const idx = (py * rw + px) * 4;
        const r = imgData[idx];
        const g = imgData[idx + 1];
        const b = imgData[idx + 2];
        const dist = Math.hypot(r - bgR, g - bgG, b - bgB);
        if (dist > 45) {
          inkSamples.push({ dist, r, g, b });
        }
      }
    }

    let textColor: string;
    if (inkSamples.length > 0) {
      // Average the top 35% highest-contrast ink pixels (avoids anti-aliased edge gray halos)
      inkSamples.sort((a, b) => b.dist - a.dist);
      const take = Math.max(1, Math.ceil(inkSamples.length * 0.35));
      let sr = 0;
      let sg = 0;
      let sb = 0;
      for (let i = 0; i < take; i++) {
        sr += inkSamples[i].r;
        sg += inkSamples[i].g;
        sb += inkSamples[i].b;
      }
      const tr = sr / take;
      const tg = sg / take;
      const tb = sb / take;
      // Snap near-black ink cleanly to dark charcoal/black
      if (tr < 35 && tg < 35 && tb < 35) {
        textColor = '#000000';
      } else if (tr > 240 && tg > 240 && tb > 240) {
        textColor = '#ffffff';
      } else {
        textColor = rgbToHex(tr, tg, tb);
      }
    } else {
      const lum = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;
      textColor = lum < 128 ? '#ffffff' : '#000000';
    }

    return { bgColor, textColor };
  } catch {
    return { bgColor: '#ffffff', textColor: '#111827' };
  }
}

function detectFontMetadata(fontName: string, styleFamily: string): {
  fontFamily: string;
  fontWeight: 'normal' | 'bold';
  fontStyle: 'normal' | 'italic';
} {
  const hint = `${fontName || ''} ${styleFamily || ''}`;
  const isBold = /bold|black|heavy|semibold|demi|700|800|900/i.test(hint);
  const isItalic = /italic|oblique/i.test(hint);

  let fontFamily = 'Arial, Helvetica, sans-serif';
  if (/courier|mono|consolas|code/i.test(hint)) {
    fontFamily = '"Courier New", Courier, monospace';
  } else if (/times|georgia|garamond|cambria|serif/i.test(hint) && !/sans/i.test(hint)) {
    fontFamily = 'Georgia, "Times New Roman", serif';
  } else if (/montserrat|poppins/i.test(hint)) {
    fontFamily = 'Montserrat, Arial, Helvetica, sans-serif';
  }

  return {
    fontFamily,
    fontWeight: isBold ? 'bold' : 'normal',
    fontStyle: isItalic ? 'italic' : 'normal',
  };
}

interface RawSpan {
  str: string;
  leftX: number;
  rightX: number;
  topY: number;
  bottomY: number;
  baselineY: number;
  fontHeightCanvas: number;
  fontFamily: string;
  fontWeight: 'normal' | 'bold';
  fontStyle: 'normal' | 'italic';
  isRotated: boolean;
}

/**
 * Renders every page of ANY uploaded PDF to crisp images AND extracts all editable text blocks
 * with exact positions, font styles, and sampled ink/background colors.
 */
export async function renderUploadedPdfPages(
  file: File,
  onProgress?: (current: number, total: number) => void
): Promise<RenderedPdfResult> {
  const arrayBuffer = await file.arrayBuffer();
  const pdfjs = await ensurePdfJsLoaded();

  const loadingTask = pdfjs.getDocument({ data: arrayBuffer });
  const pdfDoc = await loadingTask.promise;
  const numPages: number = pdfDoc.numPages;

  const pages: PdfPageInfo[] = [];
  const pageImages: string[] = [];
  const textBlocks: PdfTextBlock[] = [];
  const matches: DetectedTextMatch[] = [];

  for (let pageNum = 1; pageNum <= numPages; pageNum++) {
    if (onProgress) onProgress(pageNum, numPages);

    const page = await pdfDoc.getPage(pageNum);
    const baseViewport = page.getViewport({ scale: 1.0 });
    const widthPt = baseViewport.width;
    const heightPt = baseViewport.height;
    const widthMm = Number(((widthPt / 72) * 25.4).toFixed(2));
    const heightMm = Number(((heightPt / 72) * 25.4).toFixed(2));
    const orientation: 'p' | 'l' = widthPt > heightPt ? 'l' : 'p';

    // Normalize display size so portrait A4 is 793.28 x 1122.72 and landscape scales cleanly
    const displayWidth = orientation === 'l' ? 960 : 793.28;
    const displayHeight = Number((displayWidth * (heightPt / widthPt)).toFixed(2));

    // Render at crisp 2x scale (capped at 2200px max dimension for memory safety on huge blueprints)
    const maxDim = Math.max(widthPt, heightPt);
    const renderScale = Math.min(2.0, Math.max(1.25, 2200 / maxDim));
    const viewport = page.getViewport({ scale: renderScale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    if (!ctx) continue;

    // White paper base before rendering PDF (handles transparent PDFs cleanly)
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvasContext: ctx,
      viewport,
    }).promise;

    const imageDataUrl = canvas.toDataURL('image/png');
    pageImages.push(imageDataUrl);
    pages.push({
      pageNumber: pageNum,
      imageDataUrl,
      widthPt,
      heightPt,
      widthMm,
      heightMm,
      displayWidth,
      displayHeight,
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
      orientation,
    });

    // Extract ALL text items and smartly group into editable lines/cells
    try {
      const textContent = await page.getTextContent();
      const items = (textContent.items || []) as any[];
      const styles = (textContent.styles || {}) as Record<string, { fontFamily?: string; ascent?: number; descent?: number }>;

      const rawSpans: RawSpan[] = [];

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const rawStr: string = typeof item.str === 'string' ? item.str : '';
        if (!rawStr || !rawStr.trim()) continue;
        if (!Array.isArray(item.transform) || item.transform.length < 6) continue;

        const tx = pdfjs.Util.transform(viewport.transform, item.transform);
        const fontHeightCanvas =
          Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]) || 12 * renderScale;
        if (fontHeightCanvas < 3) continue;

        const angleRad = Math.atan2(tx[1], tx[0]);
        const isRotated = Math.abs(angleRad) > 0.2;

        const leftX = tx[4];
        const baselineY = tx[5];
        const widthCanvas =
          item.width && item.width > 0
            ? Math.abs(item.width * viewport.scale)
            : Math.max(fontHeightCanvas * 0.52 * rawStr.length, 6);

        const topY = baselineY - fontHeightCanvas * 0.86;
        const bottomY = baselineY + fontHeightCanvas * 0.24;

        const styleInfo = styles[item.fontName] || {};
        const fontMeta = detectFontMetadata(item.fontName || '', styleInfo.fontFamily || '');

        rawSpans.push({
          str: rawStr,
          leftX,
          rightX: leftX + widthCanvas,
          topY,
          bottomY,
          baselineY,
          fontHeightCanvas,
          fontFamily: fontMeta.fontFamily,
          fontWeight: fontMeta.fontWeight,
          fontStyle: fontMeta.fontStyle,
          isRotated,
        });

        // Legacy field matches (kept for backward compatibility)
        if (/CLIENT\s*NAME/i.test(rawStr)) {
          matches.push({
            page: pageNum,
            key: 'clientName',
            xPercent: Math.max(0, (leftX / canvas.width) * 100),
            yPercent: Math.max(0, (topY / canvas.height) * 100),
            widthPercent: 50,
            heightPercent: 4,
            originalText: rawStr,
          });
        } else if (/Project\s*City/i.test(rawStr)) {
          matches.push({
            page: pageNum,
            key: 'projectCity',
            xPercent: Math.max(0, (leftX / canvas.width) * 100),
            yPercent: Math.max(0, (topY / canvas.height) * 100),
            widthPercent: 45,
            heightPercent: 3.5,
            originalText: rawStr,
          });
        } else if (/MODEL\s*:/i.test(rawStr)) {
          matches.push({
            page: pageNum,
            key: 'model',
            xPercent: Math.max(0, (leftX / canvas.width) * 100),
            yPercent: Math.max(0, (topY / canvas.height) * 100),
            widthPercent: 45,
            heightPercent: 3.5,
            originalText: rawStr,
          });
        } else if (/(?:Offer\s*No|OFFER\s*NO)/i.test(rawStr)) {
          matches.push({
            page: pageNum,
            key: 'offerNo',
            xPercent: Math.max(0, (leftX / canvas.width) * 100),
            yPercent: Math.max(0, (topY / canvas.height) * 100),
            widthPercent: 45,
            heightPercent: 3.5,
            originalText: rawStr,
          });
        } else if (/^Dear\s+/i.test(rawStr) && pageNum === 2) {
          matches.push({
            page: pageNum,
            key: 'dearSalutation',
            xPercent: Math.max(0, (leftX / canvas.width) * 100),
            yPercent: Math.max(0, (topY / canvas.height) * 100),
            widthPercent: 40,
            heightPercent: 3.5,
            originalText: rawStr,
          });
        }
      }

      // Sort top-to-bottom (bucketed by approximate line height), then left-to-right
      rawSpans.sort((a, b) => {
        const yTol = Math.min(a.fontHeightCanvas, b.fontHeightCanvas) * 0.35;
        if (Math.abs(a.baselineY - b.baselineY) <= yTol) {
          return a.leftX - b.leftX;
        }
        return a.baselineY - b.baselineY;
      });

      // Merge adjacent spans on the same baseline into natural editable lines/table cells
      const merged: RawSpan[] = [];
      for (const span of rawSpans) {
        const prev = merged[merged.length - 1];
        if (prev && !prev.isRotated && !span.isRotated) {
          const maxH = Math.max(prev.fontHeightCanvas, span.fontHeightCanvas);
          const sameLine = Math.abs(span.baselineY - prev.baselineY) <= maxH * 0.36;
          const similarSize =
            Math.abs(span.fontHeightCanvas - prev.fontHeightCanvas) / maxH <= 0.28;
          const gap = span.leftX - prev.rightX;
          // Keep table columns separate (gap > 1.15 * fontHeight) while merging words in the same line
          const sameSegment = gap >= -maxH * 0.5 && gap <= maxH * 1.15;

          if (sameLine && similarSize && sameSegment) {
            const needsSpace =
              gap > maxH * 0.14 &&
              !prev.str.endsWith(' ') &&
              !span.str.startsWith(' ');
            prev.str = prev.str + (needsSpace ? ' ' : '') + span.str;
            prev.rightX = Math.max(prev.rightX, span.rightX);
            prev.topY = Math.min(prev.topY, span.topY);
            prev.bottomY = Math.max(prev.bottomY, span.bottomY);
            prev.fontHeightCanvas = Math.max(prev.fontHeightCanvas, span.fontHeightCanvas);
            if (span.fontWeight === 'bold' && prev.str.trim().length <= span.str.trim().length * 2) {
              prev.fontWeight = 'bold';
            }
            continue;
          }
        }
        merged.push({ ...span });
      }

      // Convert merged spans to PdfTextBlock items with sampled ink & background colors
      const padXCanvas = Math.max(2, canvas.width * 0.0025);
      const padYCanvas = Math.max(1.5, canvas.height * 0.0014);

      merged.forEach((line, idx) => {
        const cleanText = line.str.replace(/\s+$/g, '');
        if (!cleanText.trim()) return;

        const boxX = Math.max(0, line.leftX);
        const boxY = Math.max(0, line.topY);
        const boxW = Math.max(8, line.rightX - line.leftX);
        const boxH = Math.max(line.fontHeightCanvas * 1.12, line.bottomY - line.topY);

        const { bgColor, textColor } = sampleBoxColors(
          ctx,
          canvas.width,
          canvas.height,
          boxX,
          boxY,
          boxW,
          boxH
        );

        const maskX = Math.max(0, boxX - padXCanvas);
        const maskY = Math.max(0, boxY - padYCanvas);
        const maskW = Math.min(canvas.width - maskX, boxW + padXCanvas * 2.2);
        const maskH = Math.min(canvas.height - maskY, boxH + padYCanvas * 2.2);

        const xPercent = Number(((boxX / canvas.width) * 100).toFixed(4));
        const yPercent = Number(((boxY / canvas.height) * 100).toFixed(4));
        const widthPercent = Number(((Math.max(boxW, 12) / canvas.width) * 100).toFixed(4));
        const heightPercent = Number(((boxH / canvas.height) * 100).toFixed(4));

        const origXPercent = Number(((maskX / canvas.width) * 100).toFixed(4));
        const origYPercent = Number(((maskY / canvas.height) * 100).toFixed(4));
        const origWidthPercent = Number(((maskW / canvas.width) * 100).toFixed(4));
        const origHeightPercent = Number(((maskH / canvas.height) * 100).toFixed(4));

        const fontSizeDisplayPx = Number(
          Math.max(6, Math.min(120, (line.fontHeightCanvas / canvas.width) * displayWidth)).toFixed(1)
        );

        textBlocks.push({
          id: `p${pageNum}_b${idx}`,
          page: pageNum,
          originalText: cleanText,
          text: cleanText,
          source: 'native',
          xPercent,
          yPercent,
          widthPercent,
          heightPercent,
          origXPercent,
          origYPercent,
          origWidthPercent,
          origHeightPercent,
          fontSize: fontSizeDisplayPx,
          fontFamily: line.fontFamily,
          fontWeight: line.fontWeight,
          fontStyle: line.fontStyle,
          textDecoration: 'none',
          textAlign: 'left',
          color: textColor,
          bgColor,
          isModified: false,
          isDeleted: false,
        });
      });
    } catch (e) {
      console.warn(`[PDF Editor] Could not extract text layer on page ${pageNum}:`, e);
    }
  }

  return {
    numPages,
    pages,
    pageImages,
    textBlocks,
    matches,
  };
}

function loadImageAsync(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const paragraphs = text.split('\n');
  const outLines: string[] = [];

  for (const para of paragraphs) {
    if (!para) {
      outLines.push('');
      continue;
    }
    if (maxWidth <= 0 || ctx.measureText(para).width <= maxWidth) {
      outLines.push(para);
      continue;
    }

    const words = para.split(/(\s+)/);
    let current = '';
    for (const token of words) {
      const candidate = current + token;
      if (current && ctx.measureText(candidate).width > maxWidth) {
        outLines.push(current.trimEnd());
        const trimmed = token.trimStart();
        if (ctx.measureText(trimmed).width > maxWidth) {
          // Hard-wrap single ultra-long token
          let chunk = '';
          for (const ch of trimmed) {
            if (chunk && ctx.measureText(chunk + ch).width > maxWidth) {
              outLines.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          current = chunk;
        } else {
          current = trimmed;
        }
      } else {
        current = candidate;
      }
    }
    if (current || outLines.length === 0) {
      outLines.push(current);
    }
  }
  return outLines;
}

/**
 * Composites every edited page of an uploaded PDF directly onto high-resolution 2D canvases
 * (preserving exact page dimensions, orientation, sampled masks, edited/added text, whiteouts,
 * and placed images/signatures) and returns a ready-to-save jsPDF instance.
 */
export async function exportEditedUploadedPdfToJsPdf(
  pages: PdfPageInfo[],
  editorState: UploadedPdfEditorState,
  onProgress?: (pageNum: number, totalPages: number) => void
): Promise<any> {
  if (!pages || pages.length === 0) {
    throw new Error('No PDF pages available to export');
  }

  const { jsPDF } = await import('jspdf');
  let pdf: any = null;

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    if (onProgress) onProgress(i + 1, pages.length);

    const canvas = document.createElement('canvas');
    canvas.width = page.canvasWidth;
    canvas.height = page.canvasHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;

    // 1. Draw crisp original PDF page image
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    try {
      const baseImg = await loadImageAsync(page.imageDataUrl);
      ctx.drawImage(baseImg, 0, 0, canvas.width, canvas.height);
    } catch (e) {
      console.warn(`Could not load base image for page ${page.pageNumber}:`, e);
    }

    const scaleX = canvas.width / page.displayWidth;
    const scaleY = canvas.height / page.displayHeight;

    // 2. Draw Whiteout / Cover Boxes for this page
    const pageWhiteouts = editorState.whiteoutBoxes.filter((w) => w.page === page.pageNumber);
    for (const box of pageWhiteouts) {
      ctx.save();
      ctx.fillStyle = box.color || '#ffffff';
      ctx.fillRect(
        (box.xPercent / 100) * canvas.width,
        (box.yPercent / 100) * canvas.height,
        (box.widthPercent / 100) * canvas.width,
        (box.heightPercent / 100) * canvas.height
      );
      ctx.restore();
    }

    // 3. Draw Original-Text Masks for all modified or erased native text blocks
    const pageBlocks = editorState.textBlocks.filter((b) => b.page === page.pageNumber);
    for (const block of pageBlocks) {
      if (block.source === 'native' && (block.isModified || block.isDeleted)) {
        if (block.bgColor && block.bgColor !== 'transparent') {
          ctx.save();
          ctx.fillStyle = block.bgColor;
          ctx.fillRect(
            (block.origXPercent / 100) * canvas.width,
            (block.origYPercent / 100) * canvas.height,
            (block.origWidthPercent / 100) * canvas.width,
            (block.origHeightPercent / 100) * canvas.height
          );
          ctx.restore();
        }
      }
    }

    // 4. Draw Edited Native Text Blocks & Newly Added Text Blocks
    for (const block of pageBlocks) {
      const shouldDraw = (block.source === 'added' || block.isModified) && !block.isDeleted;
      if (!shouldDraw) continue;

      const xPx = (block.xPercent / 100) * canvas.width;
      const yPx = (block.yPercent / 100) * canvas.height;
      const boxWidthPx = Math.max(20, (block.widthPercent / 100) * canvas.width);
      const fontSizePx = block.fontSize * scaleX;
      const lineHeightPx = fontSizePx * 1.18;

      ctx.save();
      ctx.font = `${block.fontStyle === 'italic' ? 'italic ' : ''}${block.fontWeight === 'bold' ? 'bold ' : ''}${fontSizePx}px ${block.fontFamily || 'Arial, Helvetica, sans-serif'}`;
      ctx.textBaseline = 'top';

      // Wrap lines cleanly if multi-line or exceeding box width
      const lines = wrapTextLines(ctx, block.text || '', boxWidthPx + 2 * scaleX);

      // Draw optional background fill behind newly added boxes (or moved native boxes)
      if (block.source === 'added' && block.bgColor && block.bgColor !== 'transparent') {
        const fillPadX = 3 * scaleX;
        const fillPadY = 2 * scaleY;
        const totalTextHeight = Math.max(lineHeightPx, lines.length * lineHeightPx);
        ctx.fillStyle = block.bgColor;
        ctx.fillRect(
          xPx - fillPadX,
          yPx - fillPadY,
          boxWidthPx + fillPadX * 2,
          totalTextHeight + fillPadY * 2
        );
      }

      ctx.fillStyle = block.color || '#000000';
      ctx.strokeStyle = block.color || '#000000';

      lines.forEach((lineStr, lineIdx) => {
        const lineY = yPx + lineIdx * lineHeightPx;
        const measured = ctx.measureText(lineStr).width;
        let drawX = xPx;
        if (block.textAlign === 'center') {
          drawX = xPx + (boxWidthPx - measured) / 2;
        } else if (block.textAlign === 'right') {
          drawX = xPx + (boxWidthPx - measured);
        }

        ctx.fillText(lineStr, drawX, lineY);

        if (block.textDecoration === 'underline' && lineStr.trim().length > 0) {
          const underlineY = lineY + fontSizePx * 1.04;
          ctx.lineWidth = Math.max(1, fontSizePx * 0.065);
          ctx.beginPath();
          ctx.moveTo(drawX, underlineY);
          ctx.lineTo(drawX + measured, underlineY);
          ctx.stroke();
        }
      });

      ctx.restore();
    }

    // 5. Draw Placed Images / Signatures / Stamps
    const pageImagesOverlays = editorState.imageOverlays.filter((im) => im.page === page.pageNumber);
    for (const overlay of pageImagesOverlays) {
      try {
        const overlayImg = await loadImageAsync(overlay.dataUrl);
        ctx.drawImage(
          overlayImg,
          (overlay.xPercent / 100) * canvas.width,
          (overlay.yPercent / 100) * canvas.height,
          (overlay.widthPercent / 100) * canvas.width,
          (overlay.heightPercent / 100) * canvas.height
        );
      } catch (e) {
        console.warn(`Could not render image overlay ${overlay.name}:`, e);
      }
    }

    const imgData = canvas.toDataURL('image/png');
    if (i === 0) {
      pdf = new jsPDF({
        orientation: page.orientation,
        unit: 'mm',
        format: [page.widthMm, page.heightMm],
        compress: true,
      });
    } else {
      pdf.addPage([page.widthMm, page.heightMm], page.orientation);
    }

    pdf.addImage(imgData, 'PNG', 0, 0, page.widthMm, page.heightMm, undefined, 'FAST');
  }

  return pdf;
}
