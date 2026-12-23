/**
 * Universal PDF Page Renderer, Exact Font/Size Text-Layer Extractor & High-Res Edited PDF Exporter
 * Powered by PDF.js (local /pdfjs/ assets with CDN fallback) + Dynamic Google Fonts Loader + Canvas + jsPDF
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

export type CssFontWeight = '300' | '400' | '500' | '600' | '700' | '800' | '900' | 'normal' | 'bold';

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
  /** Human-readable detected PDF font label (e.g. "Montserrat", "Calibri", "Times New Roman") */
  fontLabel?: string;
  fontWeight: CssFontWeight;
  fontStyle: 'normal' | 'italic';
  textDecoration: 'none' | 'underline';
  textAlign: 'left' | 'center' | 'right';
  /** Letter spacing in CSS px at displayWidth scale (matched to original PDF glyph advance) */
  letterSpacing?: number;
  /** Font ascent ratio (ascent / em) for pixel-accurate baseline alignment */
  ascentRatio?: number;
  /** Original typography snapshot so "Restore" restores exact font/size/color too */
  origFontSize?: number;
  origFontFamily?: string;
  origFontWeight?: CssFontWeight;
  origFontStyle?: 'normal' | 'italic';
  origColor?: string;
  origBgColor?: string;
  origLetterSpacing?: number;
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

const LINE_HEIGHT_RATIO = 1.15;
const HALF_LEADING_RATIO = (LINE_HEIGHT_RATIO - 1) / 2; // 0.075

// Well-known Google Fonts (plus metric-compatible twins for Office fonts: Carlito=Calibri, Caladea=Cambria, Arimo=Arial, Tinos=Times, Cousine=Courier)
const GOOGLE_FONT_CATALOG: Record<string, string> = {
  montserrat: 'Montserrat',
  poppins: 'Poppins',
  roboto: 'Roboto',
  robotocondensed: 'Roboto Condensed',
  robotoslab: 'Roboto Slab',
  inter: 'Inter',
  lato: 'Lato',
  opensans: 'Open Sans',
  raleway: 'Raleway',
  nunito: 'Nunito',
  nunitosans: 'Nunito Sans',
  oswald: 'Oswald',
  worksans: 'Work Sans',
  merriweather: 'Merriweather',
  merriweathersans: 'Merriweather Sans',
  playfairdisplay: 'Playfair Display',
  ubuntu: 'Ubuntu',
  notosans: 'Noto Sans',
  notoserif: 'Noto Serif',
  ptsans: 'PT Sans',
  ptserif: 'PT Serif',
  sourcesanspro: 'Source Sans 3',
  sourcesans3: 'Source Sans 3',
  sourceserifpro: 'Source Serif 4',
  sourceserif4: 'Source Serif 4',
  mulish: 'Mulish',
  muli: 'Mulish',
  quicksand: 'Quicksand',
  rubik: 'Rubik',
  karla: 'Karla',
  barlow: 'Barlow',
  dmsans: 'DM Sans',
  plusjakartasans: 'Plus Jakarta Sans',
  manrope: 'Manrope',
  cabin: 'Cabin',
  hind: 'Hind',
  mukta: 'Mukta',
  outfit: 'Outfit',
  jost: 'Jost',
  firasans: 'Fira Sans',
  ibmplexsans: 'IBM Plex Sans',
  librebaskerville: 'Libre Baskerville',
  lora: 'Lora',
  bitter: 'Bitter',
  titilliumweb: 'Titillium Web',
  josefinsans: 'Josefin Sans',
  exo2: 'Exo 2',
  dosis: 'Dosis',
  arimo: 'Arimo',
  tinos: 'Tinos',
  cousine: 'Cousine',
  carlito: 'Carlito',
  caladea: 'Caladea',
  ebgaramond: 'EB Garamond',
  crimsonpro: 'Crimson Pro',
  archivo: 'Archivo',
  urbanist: 'Urbanist',
  lexend: 'Lexend',
  figtree: 'Figtree',
};

const loadedGoogleFonts = new Set<string>();

/**
 * Dynamically injects Google Fonts stylesheets for any detected PDF fonts so edited text
 * renders in the exact same typeface (with matching weights 300-900 and italics).
 */
async function loadGoogleFontsIfNeeded(googleFontNames: string[]): Promise<void> {
  if (typeof document === 'undefined' || googleFontNames.length === 0) return;

  const toLoad = Array.from(new Set(googleFontNames)).filter((f) => !loadedGoogleFonts.has(f));
  if (toLoad.length === 0) return;

  toLoad.forEach((f) => loadedGoogleFonts.add(f));

  const familiesQuery = toLoad
    .map(
      (name) =>
        `family=${encodeURIComponent(name)}:ital,wght@0,300;0,400;0,500;0,600;0,700;0,800;0,900;1,400;1,700`
    )
    .join('&');

  const href = `https://fonts.googleapis.com/css2?${familiesQuery}&display=swap`;

  await new Promise<void>((resolve) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    const done = () => resolve();
    link.onload = done;
    link.onerror = done;
    document.head.appendChild(link);
    // Don't block rendering if network/CDN is offline
    setTimeout(done, 1800);
  });

  if (document.fonts && document.fonts.ready) {
    try {
      await Promise.race([
        document.fonts.ready,
        new Promise((resolve) => setTimeout(resolve, 1200)),
      ]);
    } catch {
      // ignore
    }
  }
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

interface ResolvedPdfFont {
  fontFamily: string;
  fontLabel: string;
  fontWeight: CssFontWeight;
  fontStyle: 'normal' | 'italic';
  ascentRatio: number;
  descentRatio: number;
  googleFontToLoad?: string;
}

/**
 * Resolves the REAL typeface, numeric weight (300-900), italic, and ascent ratio from
 * PDF.js's decoded `page.commonObjs.get(fontName)` object + `textContent.styles[fontName]`.
 */
function resolveRealPdfFont(
  page: any,
  internalFontName: string,
  styleInfo: { fontFamily?: string; ascent?: number; descent?: number }
): ResolvedPdfFont {
  let fontObj: any = null;
  try {
    if (internalFontName) {
      if (page?.commonObjs?.has?.(internalFontName)) {
        fontObj = page.commonObjs.get(internalFontName);
      } else if (page?.objs?.has?.(internalFontName)) {
        fontObj = page.objs.get(internalFontName);
      }
    }
  } catch {
    // ignore
  }

  const rawPdfName: string = String(fontObj?.name || '').trim();
  // Strip 6-letter PDF subset tag like "ABCDEF+Montserrat-Bold" -> "Montserrat-Bold"
  const cleanPdfName = rawPdfName.replace(/^[A-Z]{6}\+/, '');
  const styleFallback = String(fontObj?.fallbackName || styleInfo?.fontFamily || 'sans-serif');
  const fullHint = `${cleanPdfName} ${styleFallback}`;

  // 1. Exact CSS Font Weight (300..900)
  let fontWeight: CssFontWeight = '400';
  if (fontObj?.black || /\bblack\b|heavy|ultra(?!light)/i.test(cleanPdfName)) {
    fontWeight = '900';
  } else if (/extrabold|ultrabold|xbold/i.test(cleanPdfName)) {
    fontWeight = '800';
  } else if (/semibold|demibold|\bdemi\b/i.test(cleanPdfName)) {
    fontWeight = '600';
  } else if (fontObj?.bold || /bold|\bbd\b/i.test(cleanPdfName)) {
    fontWeight = '700';
  } else if (/medium|\bmed\b/i.test(cleanPdfName)) {
    fontWeight = '500';
  } else if (/light|thin|hairline/i.test(cleanPdfName)) {
    fontWeight = '300';
  }

  // 2. Exact Font Style
  const isItalic = Boolean(fontObj?.italic || /italic|oblique|\bit\b/i.test(cleanPdfName));
  const fontStyle: 'normal' | 'italic' = isItalic ? 'italic' : 'normal';

  // 3. Exact Ascent / Descent Ratio
  let ascentRatio = 0.82;
  let descentRatio = 0.22;
  const rawAscent = typeof fontObj?.ascent === 'number' ? fontObj.ascent : styleInfo?.ascent;
  const rawDescent = typeof fontObj?.descent === 'number' ? fontObj.descent : styleInfo?.descent;
  if (typeof rawAscent === 'number' && rawAscent > 0.45 && rawAscent < 1.2) {
    ascentRatio = Number(rawAscent.toFixed(3));
  }
  if (typeof rawDescent === 'number' && Math.abs(rawDescent) > 0.05 && Math.abs(rawDescent) < 0.5) {
    descentRatio = Number(Math.abs(rawDescent).toFixed(3));
  }

  // 4. Parse Base Family Name from PDF PostScript name (handles multi-hyphen suffixes like "-Bold-Italic", "PS-BoldMT")
  const baseNameRaw = cleanPdfName
    .split(',')[0]
    .replace(
      /(?:[-_ ]*(?:ExtraBold|UltraBold|SemiBold|DemiBold|BoldItalic|BoldOblique|Bold|Black|Heavy|Medium|Regular|Normal|Roman|Book|Light|ExtraLight|UltraLight|Thin|Italic|Oblique|Condensed|Narrow|Extended|PSMT|PS|MT|Std|Pro|LT|W\d+|RegularMT|BoldMT|ItalicMT))+$/gi,
      ''
    )
    .replace(/[-_]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();

  const normalizedKey = baseNameRaw.toLowerCase().replace(/[^a-z0-9]/g, '');

  // Check exact Google Font match first (e.g. Montserrat, Poppins, Roboto, Lato, Open Sans, Inter, etc.)
  const matchedGoogle = GOOGLE_FONT_CATALOG[normalizedKey];
  if (matchedGoogle) {
    const generic = /serif/i.test(matchedGoogle) || /garamond|lora|baskerville|bitter|crimson|playfair|merriweather|tinos|caladea/i.test(matchedGoogle)
      ? 'serif'
      : /mono|cousine/i.test(matchedGoogle)
      ? 'monospace'
      : 'sans-serif';
    return {
      fontFamily: `"${matchedGoogle}", ${generic}`,
      fontLabel: matchedGoogle,
      fontWeight,
      fontStyle,
      ascentRatio,
      descentRatio,
      googleFontToLoad: matchedGoogle,
    };
  }

  // Standard Office / OS / PostScript Fonts (with metric-identical Google fallbacks where helpful)
  if (/calibri/i.test(normalizedKey)) {
    return {
      fontFamily: 'Calibri, "Carlito", "Segoe UI", Arial, sans-serif',
      fontLabel: 'Calibri',
      fontWeight,
      fontStyle,
      ascentRatio,
      descentRatio,
      googleFontToLoad: 'Carlito',
    };
  }
  if (/cambria/i.test(normalizedKey)) {
    return {
      fontFamily: 'Cambria, "Caladea", Georgia, serif',
      fontLabel: 'Cambria',
      fontWeight,
      fontStyle,
      ascentRatio,
      descentRatio,
      googleFontToLoad: 'Caladea',
    };
  }
  if (/arial|arimo|liberationsans/i.test(normalizedKey)) {
    return {
      fontFamily: 'Arial, "Arimo", Helvetica, sans-serif',
      fontLabel: 'Arial',
      fontWeight,
      fontStyle,
      ascentRatio,
      descentRatio,
    };
  }
  if (/helvetica|nimbussan/i.test(normalizedKey)) {
    return {
      fontFamily: '"Helvetica Neue", Helvetica, Arial, sans-serif',
      fontLabel: 'Helvetica',
      fontWeight,
      fontStyle,
      ascentRatio,
      descentRatio,
    };
  }
  if (/times|nimbusrom|liberationserif/i.test(normalizedKey)) {
    return {
      fontFamily: '"Times New Roman", "Tinos", Times, serif',
      fontLabel: 'Times New Roman',
      fontWeight,
      fontStyle,
      ascentRatio,
      descentRatio,
      googleFontToLoad: 'Tinos',
    };
  }
  if (/georgia/i.test(normalizedKey)) {
    return {
      fontFamily: 'Georgia, "Times New Roman", serif',
      fontLabel: 'Georgia',
      fontWeight,
      fontStyle,
      ascentRatio,
      descentRatio,
    };
  }
  if (/verdana/i.test(normalizedKey)) {
    return {
      fontFamily: 'Verdana, Geneva, sans-serif',
      fontLabel: 'Verdana',
      fontWeight,
      fontStyle,
      ascentRatio,
      descentRatio,
    };
  }
  if (/tahoma/i.test(normalizedKey)) {
    return {
      fontFamily: 'Tahoma, Geneva, sans-serif',
      fontLabel: 'Tahoma',
      fontWeight,
      fontStyle,
      ascentRatio,
      descentRatio,
    };
  }
  if (/segoeui/i.test(normalizedKey)) {
    return {
      fontFamily: '"Segoe UI", Arial, sans-serif',
      fontLabel: 'Segoe UI',
      fontWeight,
      fontStyle,
      ascentRatio,
      descentRatio,
    };
  }
  if (/trebuchet/i.test(normalizedKey)) {
    return {
      fontFamily: '"Trebuchet MS", Helvetica, sans-serif',
      fontLabel: 'Trebuchet MS',
      fontWeight,
      fontStyle,
      ascentRatio,
      descentRatio,
    };
  }
  if (/centurygothic|futura|avantgarde/i.test(normalizedKey)) {
    return {
      fontFamily: '"Century Gothic", "Jost", Futura, Arial, sans-serif',
      fontLabel: baseNameRaw || 'Century Gothic',
      fontWeight,
      fontStyle,
      ascentRatio,
      descentRatio,
      googleFontToLoad: 'Jost',
    };
  }
  if (/garamond/i.test(normalizedKey)) {
    return {
      fontFamily: 'Garamond, "EB Garamond", Georgia, serif',
      fontLabel: 'Garamond',
      fontWeight,
      fontStyle,
      ascentRatio,
      descentRatio,
      googleFontToLoad: 'EB Garamond',
    };
  }
  if (/palatino|bookantiqua/i.test(normalizedKey)) {
    return {
      fontFamily: '"Palatino Linotype", "Book Antiqua", Palatino, Georgia, serif',
      fontLabel: 'Palatino',
      fontWeight,
      fontStyle,
      ascentRatio,
      descentRatio,
    };
  }
  if (/courier|consolas|monaco|menlo|mono|code/i.test(fullHint)) {
    return {
      fontFamily: '"Courier New", "Cousine", Courier, monospace',
      fontLabel: baseNameRaw || 'Courier New',
      fontWeight,
      fontStyle,
      ascentRatio,
      descentRatio,
    };
  }

  // Fallback: if PDF has a clean named font (installed locally on OS), include it first with clean generic fallback!
  const isSerif = /serif/i.test(styleFallback) && !/sans/i.test(styleFallback);
  const genericFamily = isSerif ? 'Georgia, "Times New Roman", serif' : 'Arial, Helvetica, sans-serif';
  if (baseNameRaw && baseNameRaw.length >= 2 && !/^f\d+$/i.test(baseNameRaw) && !/^g\s*d\d/i.test(baseNameRaw)) {
    return {
      fontFamily: `"${baseNameRaw}", ${genericFamily}`,
      fontLabel: baseNameRaw,
      fontWeight,
      fontStyle,
      ascentRatio,
      descentRatio,
    };
  }

  return {
    fontFamily: genericFamily,
    fontLabel: isSerif ? 'Georgia (Serif)' : 'Arial (Sans)',
    fontWeight,
    fontStyle,
    ascentRatio,
    descentRatio,
  };
}

interface RawSpan {
  str: string;
  internalFontName: string;
  leftX: number;
  rightX: number;
  topY: number;
  bottomY: number;
  baselineY: number;
  fontHeightCanvas: number;
  fontFamily: string;
  fontLabel: string;
  fontWeight: CssFontWeight;
  fontStyle: 'normal' | 'italic';
  ascentRatio: number;
  descentRatio: number;
  isRotated: boolean;
}

/**
 * Calibrates subtle letterSpacing (in CSS px at displayWidth scale) so edited text matches
 * the exact horizontal advance width of the original PDF text without distorting fontSize.
 */
function calibrateLetterSpacing(
  measureCtx: CanvasRenderingContext2D | null,
  text: string,
  actualDisplayWidthPx: number,
  fontSizePx: number,
  fontFamily: string,
  fontWeight: CssFontWeight,
  fontStyle: 'normal' | 'italic'
): number {
  if (!measureCtx || text.length < 4 || actualDisplayWidthPx <= 4) return 0;
  try {
    measureCtx.font = `${fontStyle === 'italic' ? 'italic ' : ''}${fontWeight} ${fontSizePx}px ${fontFamily}`;
    const measured = measureCtx.measureText(text).width;
    if (!measured || measured <= 0) return 0;
    const ratio = actualDisplayWidthPx / measured;
    // Only apply fine tracking adjustment when browser font width is reasonably close (within +/-18%)
    if (ratio < 0.82 || ratio > 1.18) return 0;
    const deltaPerChar = (actualDisplayWidthPx - measured) / Math.max(1, text.length - 1);
    const clamped = Math.max(-fontSizePx * 0.06, Math.min(fontSizePx * 0.12, deltaPerChar));
    return Math.abs(clamped) < 0.08 ? 0 : Number(clamped.toFixed(2));
  } catch {
    return 0;
  }
}

/**
 * Renders every page of ANY uploaded PDF to crisp images AND extracts all editable text blocks
 * preserving exact font family, numeric weight (300-900), italic, font size, letter spacing,
 * baseline alignment, and sampled ink/background colors.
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
  const googleFontsNeeded = new Set<string>();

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

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Render first so PDF.js decodes and populates page.commonObjs with real font metadata!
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

    // Extract ALL text items and resolve real fonts from page.commonObjs
    try {
      const textContent = await page.getTextContent();
      const items = (textContent.items || []) as any[];
      const styles = (textContent.styles || {}) as Record<
        string,
        { fontFamily?: string; ascent?: number; descent?: number }
      >;

      // Cache resolved font metadata per internal fontName on this page
      const fontMetaCache = new Map<string, ResolvedPdfFont>();
      const getFontMeta = (fontName: string): ResolvedPdfFont => {
        const cached = fontMetaCache.get(fontName);
        if (cached) return cached;
        const resolved = resolveRealPdfFont(page, fontName, styles[fontName] || {});
        if (resolved.googleFontToLoad) {
          googleFontsNeeded.add(resolved.googleFontToLoad);
        }
        fontMetaCache.set(fontName, resolved);
        return resolved;
      };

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

        const fontMeta = getFontMeta(item.fontName || '');

        const leftX = tx[4];
        const baselineY = tx[5];
        const widthCanvas =
          item.width && item.width > 0
            ? Math.abs(item.width * viewport.scale)
            : Math.max(fontHeightCanvas * 0.52 * rawStr.length, 6);

        const topY = baselineY - fontHeightCanvas * Math.max(fontMeta.ascentRatio, 0.84);
        const bottomY = baselineY + fontHeightCanvas * Math.max(fontMeta.descentRatio, 0.24);

        rawSpans.push({
          str: rawStr,
          internalFontName: item.fontName || '',
          leftX,
          rightX: leftX + widthCanvas,
          topY,
          bottomY,
          baselineY,
          fontHeightCanvas,
          fontFamily: fontMeta.fontFamily,
          fontLabel: fontMeta.fontLabel,
          fontWeight: fontMeta.fontWeight,
          fontStyle: fontMeta.fontStyle,
          ascentRatio: fontMeta.ascentRatio,
          descentRatio: fontMeta.descentRatio,
          isRotated,
        });

        // Legacy field matches (backward compatibility)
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

      // Sort top-to-bottom then left-to-right
      rawSpans.sort((a, b) => {
        const yTol = Math.min(a.fontHeightCanvas, b.fontHeightCanvas) * 0.3;
        if (Math.abs(a.baselineY - b.baselineY) <= yTol) {
          return a.leftX - b.leftX;
        }
        return a.baselineY - b.baselineY;
      });

      // STRICT Span Merging: ONLY merge spans with identical font family, weight, italic, and nearly identical size (<= 5%)
      // so bold labels never overwrite regular values and font sizes never jump!
      const merged: RawSpan[] = [];
      for (const span of rawSpans) {
        const prev = merged[merged.length - 1];
        if (prev && !prev.isRotated && !span.isRotated) {
          const maxH = Math.max(prev.fontHeightCanvas, span.fontHeightCanvas);
          const sameLine = Math.abs(span.baselineY - prev.baselineY) <= maxH * 0.28;
          const sameSize = Math.abs(span.fontHeightCanvas - prev.fontHeightCanvas) / maxH <= 0.05;
          const sameStyle =
            prev.internalFontName === span.internalFontName ||
            (prev.fontFamily === span.fontFamily &&
              prev.fontWeight === span.fontWeight &&
              prev.fontStyle === span.fontStyle);
          const gap = span.leftX - prev.rightX;
          const sameSegment = gap >= -maxH * 0.45 && gap <= maxH * 1.05;

          if (sameLine && sameSize && sameStyle && sameSegment) {
            const needsSpace =
              gap > maxH * 0.14 &&
              !prev.str.endsWith(' ') &&
              !span.str.startsWith(' ');
            prev.str = prev.str + (needsSpace ? ' ' : '') + span.str;
            prev.rightX = Math.max(prev.rightX, span.rightX);
            prev.topY = Math.min(prev.topY, span.topY);
            prev.bottomY = Math.max(prev.bottomY, span.bottomY);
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
        const boxW = Math.max(8, line.rightX - line.leftX);
        const maskTopRaw = Math.max(0, line.topY);
        const maskBottomRaw = Math.min(canvas.height, line.bottomY);
        const boxH = Math.max(line.fontHeightCanvas * 1.12, maskBottomRaw - maskTopRaw);

        const { bgColor, textColor } = sampleBoxColors(
          ctx,
          canvas.width,
          canvas.height,
          boxX,
          maskTopRaw,
          boxW,
          boxH
        );

        // Pixel-accurate CSS box top aligned to original PDF baseline with line-height: 1.15
        const cssTopCanvas = Math.max(
          0,
          line.baselineY - line.fontHeightCanvas * (line.ascentRatio + HALF_LEADING_RATIO)
        );

        const maskX = Math.max(0, boxX - padXCanvas);
        const maskY = Math.max(0, maskTopRaw - padYCanvas);
        const maskW = Math.min(canvas.width - maskX, boxW + padXCanvas * 2.4);
        const maskH = Math.min(canvas.height - maskY, boxH + padYCanvas * 2.4);

        const xPercent = Number(((boxX / canvas.width) * 100).toFixed(4));
        const yPercent = Number(((cssTopCanvas / canvas.height) * 100).toFixed(4));
        const widthPercent = Number(((Math.max(boxW, 12) / canvas.width) * 100).toFixed(4));
        const heightPercent = Number(
          (((line.fontHeightCanvas * LINE_HEIGHT_RATIO) / canvas.height) * 100).toFixed(4)
        );

        const origXPercent = Number(((maskX / canvas.width) * 100).toFixed(4));
        const origYPercent = Number(((maskY / canvas.height) * 100).toFixed(4));
        const origWidthPercent = Number(((maskW / canvas.width) * 100).toFixed(4));
        const origHeightPercent = Number(((maskH / canvas.height) * 100).toFixed(4));

        // Exact 1:1 display font size in CSS px (2 decimal places — zero rounding jump!)
        const fontSizeDisplayPx = Number(
          Math.max(5, Math.min(140, (line.fontHeightCanvas / canvas.width) * displayWidth)).toFixed(2)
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
          fontLabel: line.fontLabel,
          fontWeight: line.fontWeight,
          fontStyle: line.fontStyle,
          textDecoration: 'none',
          textAlign: 'left',
          letterSpacing: 0,
          ascentRatio: line.ascentRatio,
          origFontSize: fontSizeDisplayPx,
          origFontFamily: line.fontFamily,
          origFontWeight: line.fontWeight,
          origFontStyle: line.fontStyle,
          origColor: textColor,
          origBgColor: bgColor,
          origLetterSpacing: 0,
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

  // Load any Google Fonts detected in the uploaded PDF BEFORE calibrating letter-spacing
  if (googleFontsNeeded.size > 0) {
    await loadGoogleFontsIfNeeded(Array.from(googleFontsNeeded));
  }

  // Calibrate subtle letterSpacing against the loaded real fonts so edited text matches original PDF width
  if (typeof document !== 'undefined' && textBlocks.length > 0) {
    const mCanvas = document.createElement('canvas');
    const mCtx = mCanvas.getContext('2d');
    const pageByNum = new Map<number, PdfPageInfo>();
    pages.forEach((p) => pageByNum.set(p.pageNumber, p));

    for (const block of textBlocks) {
      const pInfo = pageByNum.get(block.page);
      if (!pInfo) continue;
      const actualDisplayWidthPx = (block.widthPercent / 100) * pInfo.displayWidth;
      const spacing = calibrateLetterSpacing(
        mCtx,
        block.originalText,
        actualDisplayWidthPx,
        block.fontSize,
        block.fontFamily,
        block.fontWeight,
        block.fontStyle
      );
      block.letterSpacing = spacing;
      block.origLetterSpacing = spacing;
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

function measureTrackedWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  trackingPx: number
): number {
  const base = ctx.measureText(text).width;
  if (!trackingPx || text.length <= 1) return base;
  return base + trackingPx * (text.length - 1);
}

function fillTrackedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  trackingPx: number
): void {
  if (!trackingPx || Math.abs(trackingPx) < 0.05 || text.length <= 1) {
    ctx.fillText(text, x, y);
    return;
  }
  let curX = x;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    ctx.fillText(ch, curX, y);
    curX += ctx.measureText(ch).width + trackingPx;
  }
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  trackingPx: number = 0
): string[] {
  const paragraphs = text.split('\n');
  const outLines: string[] = [];

  for (const para of paragraphs) {
    if (!para) {
      outLines.push('');
      continue;
    }
    if (maxWidth <= 0 || measureTrackedWidth(ctx, para, trackingPx) <= maxWidth) {
      outLines.push(para);
      continue;
    }

    const words = para.split(/(\s+)/);
    let current = '';
    for (const token of words) {
      const candidate = current + token;
      if (current && measureTrackedWidth(ctx, candidate, trackingPx) > maxWidth) {
        outLines.push(current.trimEnd());
        const trimmed = token.trimStart();
        if (measureTrackedWidth(ctx, trimmed, trackingPx) > maxWidth) {
          let chunk = '';
          for (const ch of trimmed) {
            if (chunk && measureTrackedWidth(ctx, chunk + ch, trackingPx) > maxWidth) {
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
 * preserving exact page dimensions, orientation, real PDF fonts, exact numeric weights,
 * font sizes, letter spacing, baseline alignment, masks, whiteouts, and placed images.
 */
export async function exportEditedUploadedPdfToJsPdf(
  pages: PdfPageInfo[],
  editorState: UploadedPdfEditorState,
  onProgress?: (pageNum: number, totalPages: number) => void
): Promise<any> {
  if (!pages || pages.length === 0) {
    throw new Error('No PDF pages available to export');
  }

  if (typeof document !== 'undefined' && document.fonts && document.fonts.ready) {
    try {
      await document.fonts.ready;
    } catch {
      // ignore
    }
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

    // 4. Draw Edited Native Text Blocks & Newly Added Text Blocks with exact font/size/baseline/tracking
    for (const block of pageBlocks) {
      const shouldDraw = (block.source === 'added' || block.isModified) && !block.isDeleted;
      if (!shouldDraw) continue;

      const xPx = (block.xPercent / 100) * canvas.width;
      const yPx = (block.yPercent / 100) * canvas.height;
      const boxWidthPx = Math.max(20, (block.widthPercent / 100) * canvas.width);
      const fontSizePx = block.fontSize * scaleX;
      const lineHeightPx = fontSizePx * LINE_HEIGHT_RATIO;
      const trackingPx = (block.letterSpacing || 0) * scaleX;
      const ascentRatio = block.ascentRatio ?? 0.82;

      ctx.save();
      const weightToken = block.fontWeight || '400';
      ctx.font = `${block.fontStyle === 'italic' ? 'italic ' : ''}${weightToken} ${fontSizePx}px ${block.fontFamily || 'Arial, Helvetica, sans-serif'}`;
      ctx.textBaseline = 'alphabetic';

      const lines = wrapTextLines(ctx, block.text || '', boxWidthPx + 4 * scaleX, trackingPx);

      // Draw optional background fill behind newly added text boxes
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
        const baselineY =
          yPx + lineIdx * lineHeightPx + fontSizePx * (ascentRatio + HALF_LEADING_RATIO);
        const measured = measureTrackedWidth(ctx, lineStr, trackingPx);
        let drawX = xPx;
        if (block.textAlign === 'center') {
          drawX = xPx + (boxWidthPx - measured) / 2;
        } else if (block.textAlign === 'right') {
          drawX = xPx + (boxWidthPx - measured);
        }

        fillTrackedText(ctx, lineStr, drawX, baselineY, trackingPx);

        if (block.textDecoration === 'underline' && lineStr.trim().length > 0) {
          const underlineY = baselineY + fontSizePx * 0.14;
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
