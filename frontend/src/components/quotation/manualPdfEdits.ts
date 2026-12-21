// Compact 3-way DOM patch engine for Quotation "Edit on PDF"
// Preserves manual inline PDF edits alongside subsequent Quotation Form edits across all stages (1-4)
// for a specific customer/quotation without storing heavy base64 background images.

export interface ManualPdfEditPatch {
  kind: 'replace' | 'remove' | 'insert';
  anchorKey: string;
  path: string;
  tag: string;
  beforeHtml?: string;
  afterHtml?: string;
  outerHtml?: string;
  parentAnchorKey?: string;
  parentPath?: string;
  afterAnchorKey?: string;
  insertIndex?: number;
}

export type ManualPdfEditsByPage = Record<number, ManualPdfEditPatch[]>;

export interface ManualPdfEditsStore {
  standard?: ManualPdfEditsByPage;
  circle?: ManualPdfEditsByPage;
}

const INLINE_ONLY_TAGS = new Set([
  'span',
  'b',
  'i',
  'u',
  's',
  'strong',
  'em',
  'br',
  'font',
  'sub',
  'sup',
  'a',
  'small',
  'mark',
  'abbr',
]);

const GENERIC_CLASSES = new Set(['t', 'im', 'bg', 'page', 'circle-page']);

/**
 * Normalizes a quotation Offer No into its stage-independent customer base key.
 * e.g. "AE/QTN/ AE-211226-5-2" -> "AE/QTN/AE-211226-5"
 */
export function normalizeBaseOfferKey(rawOfferNo?: string): string {
  if (!rawOfferNo) return '';
  return rawOfferNo
    .trim()
    .replace(/-[1234]$/, '')
    .replace(/\s+/g, '')
    .toUpperCase();
}

export function getManualEditsStorageKey(rawOfferNo?: string): string {
  const baseKey = normalizeBaseOfferKey(rawOfferNo);
  return `alpha_pdf_patches_v2_${baseKey || 'DEFAULT'}`;
}

export function normalizeHtmlForCompare(html?: string): string {
  if (!html) return '';
  return html
    .replace(/\u00a0|&nbsp;/gi, ' ')
    .replace(/>\s+</g, '><')
    .replace(/\s+/g, ' ')
    .trim();
}

function containsHugeBase64(html?: string): boolean {
  if (!html) return false;
  if (/<img[^>]*class=["'][^"']*\bbg\b[^"']*["']/i.test(html)) return true;
  if (html.length > 16000 && /data:image\//i.test(html)) return true;
  return false;
}

export function hasManualPdfEdits(pages?: ManualPdfEditsByPage | null): boolean {
  if (!pages || typeof pages !== 'object') return false;
  return Object.values(pages).some((list) => Array.isArray(list) && list.length > 0);
}

export function hasAnyStoreEdits(store?: ManualPdfEditsStore | null): boolean {
  if (!store || typeof store !== 'object') return false;
  return hasManualPdfEdits(store.standard) || hasManualPdfEdits(store.circle);
}

export function getEditedPageNumbers(pages?: ManualPdfEditsByPage | null): number[] {
  if (!pages || typeof pages !== 'object') return [];
  return Object.entries(pages)
    .filter(([, list]) => Array.isArray(list) && list.length > 0)
    .map(([k]) => Number(k))
    .filter((n) => !Number.isNaN(n))
    .sort((a, b) => a - b);
}

export function cleanEmptyPagesMap(pages?: ManualPdfEditsByPage | null): ManualPdfEditsByPage | undefined {
  if (!pages || typeof pages !== 'object') return undefined;
  const cleaned: ManualPdfEditsByPage = {};
  for (const [key, list] of Object.entries(pages)) {
    const pageNum = Number(key);
    if (!Number.isNaN(pageNum) && Array.isArray(list) && list.length > 0) {
      cleaned[pageNum] = list;
    }
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

export function cleanManualEditsStore(store?: ManualPdfEditsStore | null): ManualPdfEditsStore | undefined {
  if (!store || typeof store !== 'object') return undefined;
  const standard = cleanEmptyPagesMap(store.standard);
  const circle = cleanEmptyPagesMap(store.circle);
  if (!standard && !circle) return undefined;
  const result: ManualPdfEditsStore = {};
  if (standard) result.standard = standard;
  if (circle) result.circle = circle;
  return result;
}

function getElementPath(el: Element, root: Element): string {
  const parts: number[] = [];
  let curr: Element | null = el;
  while (curr && curr !== root) {
    const parent: Element | null = curr.parentElement;
    if (!parent) break;
    const idx = Array.prototype.indexOf.call(parent.children, curr);
    parts.unshift(idx);
    curr = parent;
  }
  return parts.join('.');
}

function getElementByPath(root: Element, path: string): Element | null {
  if (path === '') return root;
  const segments = path.split('.').map((s) => parseInt(s, 10));
  let curr: Element = root;
  for (const idx of segments) {
    if (Number.isNaN(idx) || idx < 0 || idx >= curr.children.length) {
      return null;
    }
    curr = curr.children[idx];
  }
  return curr;
}

function getSemanticClass(el: Element): string | null {
  if (!el.classList || el.classList.length === 0) return null;
  for (let i = 0; i < el.classList.length; i++) {
    const cls = el.classList[i];
    if (!cls || GENERIC_CLASSES.has(cls) || /^c\d+$/i.test(cls)) continue;
    return cls;
  }
  return null;
}

function extractPositionSignature(el: Element): string | null {
  const styleAttr = el.getAttribute('style') || '';
  if (!styleAttr) return null;

  const zMatch = styleAttr.match(/z-index\s*:\s*(-?\d+)/i);
  const zPart = zMatch ? `z${zMatch[1]}` : '';

  let coordPart = '';
  const matrixMatch = styleAttr.match(
    /matrix\(\s*[^,]+,\s*[^,]+,\s*[^,]+,\s*[^,]+,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)/i
  );
  if (matrixMatch) {
    const x = Math.round(parseFloat(matrixMatch[1]) * 10) / 10;
    const y = Math.round(parseFloat(matrixMatch[2]) * 10) / 10;
    coordPart = `@${x},${y}`;
  } else {
    const leftMatch = styleAttr.match(/(?:^|;)\s*left\s*:\s*(-?\d+(?:\.\d+)?)px/i);
    const topMatch = styleAttr.match(/(?:^|;)\s*top\s*:\s*(-?\d+(?:\.\d+)?)px/i);
    if (leftMatch && topMatch) {
      const x = Math.round(parseFloat(leftMatch[1]) * 10) / 10;
      const y = Math.round(parseFloat(topMatch[1]) * 10) / 10;
      coordPart = `@${x},${y}`;
    }
  }

  if (!zPart && !coordPart) return null;
  return `pos:${zPart}${coordPart}`;
}

function normalizeRowLabelFromCell(cell: Element | null): string {
  if (!cell) return '';
  const text = (cell.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!text) return '';
  // For rows whose first cell contains dynamic values after a label colon (e.g. "Name: Mr. X", "Date: 21/12/2026")
  const colonMatch = text.match(/^([a-z0-9\s/&.-]{2,28}:)/);
  if (colonMatch) {
    return colonMatch[1].trim();
  }
  return text.slice(0, 48);
}

function getTableAnchorKey(table: Element, root: Element): string {
  const semCls = getSemanticClass(table);
  if (semCls) return semCls;
  const tables: Element[] = Array.from(root.querySelectorAll('table'));
  const idx = tables.indexOf(table);
  return `t${idx >= 0 ? idx : 0}`;
}

function getTableCellAnchorKey(cell: Element, root: Element): string | null {
  const tr = cell.closest('tr');
  const table = cell.closest('table');
  if (!tr || !table || !root.contains(table)) return null;

  const tableKey = getTableAnchorKey(table, root);
  const firstCell = tr.children[0] || null;
  const rowLabel = normalizeRowLabelFromCell(firstCell);
  const cellIdx = Array.prototype.indexOf.call(tr.children, cell);

  // Disambiguate if multiple rows in the same table share the same first-cell label (e.g. two "Feature" headers)
  const allRows = Array.from(table.querySelectorAll('tr'));
  let occIdx = 0;
  for (const r of allRows) {
    if (r === tr) break;
    if (normalizeRowLabelFromCell(r.children[0] || null) === rowLabel) {
      occIdx++;
    }
  }
  const dupSuffix = occIdx > 0 ? `#${occIdx}` : '';
  return `td:${tableKey}:${rowLabel || `r${allRows.indexOf(tr)}`}${dupSuffix}:${cellIdx}`;
}

function getOwnStrongAnchor(el: Element, root: Element): string | null {
  if (el === root) return 'root';

  const id = el.getAttribute('id');
  if (id && id.trim()) {
    return `id:${id.trim()}`;
  }

  const tag = el.tagName.toLowerCase();
  if (tag === 'td' || tag === 'th') {
    const tdKey = getTableCellAnchorKey(el, root);
    if (tdKey) return tdKey;
  }

  const semCls = getSemanticClass(el);
  if (semCls) {
    const matches = Array.from(root.querySelectorAll(`.${CSS_ESCAPE_SAFE(semCls)}`));
    const idx = matches.indexOf(el);
    return idx > 0 ? `cls:${semCls}#${idx}` : `cls:${semCls}`;
  }

  const posSig = extractPositionSignature(el);
  if (posSig) {
    return posSig;
  }

  return null;
}

function CSS_ESCAPE_SAFE(cls: string): string {
  return cls.replace(/([^a-zA-Z0-9_-])/g, '\\$1');
}

function getSiblingTagIndex(el: Element): number {
  const parent = el.parentElement;
  if (!parent) return 0;
  let idx = 0;
  const targetTag = el.tagName;
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (child === el) return idx;
    if (child.tagName === targetTag) idx++;
  }
  return idx;
}

export function computeAnchorKey(el: Element, root: Element): string {
  const own = getOwnStrongAnchor(el, root);
  if (own) return own;

  // Walk upward to nearest strong ancestor and append relative tag-index chain
  const chain: string[] = [];
  let curr: Element | null = el;
  while (curr && curr !== root) {
    const strong = getOwnStrongAnchor(curr, root);
    if (strong) {
      return `${strong}>${chain.join('>')}`;
    }
    chain.unshift(`${curr.tagName.toLowerCase()}[${getSiblingTagIndex(curr)}]`);
    curr = curr.parentElement;
  }

  return `root>${chain.join('>')}`;
}

function isAtomicBlock(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'img' || tag === 'style' || tag === 'script') return true;
  if (el.children.length === 0) return true;
  // pdf2htmlEX text divs are always atomic blocks (e.g. <div class="t c23"><span class="c31">...</span>...</div>)
  if (tag === 'div' && el.classList.contains('t')) return true;
  // Elements whose children are purely inline formatting tags
  for (let i = 0; i < el.children.length; i++) {
    if (!INLINE_ONLY_TAGS.has(el.children[i].tagName.toLowerCase())) {
      return false;
    }
  }
  return true;
}

function getDirectTextSignature(el: Element): string {
  let out = '';
  for (let i = 0; i < el.childNodes.length; i++) {
    const node = el.childNodes[i];
    if (node.nodeType === 3) {
      out += node.textContent || '';
    }
  }
  return out.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function diffChildrenList(
  baseParent: Element,
  editParent: Element,
  baseRoot: Element,
  editRoot: Element,
  patches: ManualPdfEditPatch[]
): void {
  const baseKids = Array.from(baseParent.children);
  const editKids = Array.from(editParent.children);

  // Trim identical prefix
  let prefix = 0;
  while (
    prefix < baseKids.length &&
    prefix < editKids.length &&
    baseKids[prefix].tagName === editKids[prefix].tagName &&
    normalizeHtmlForCompare(baseKids[prefix].outerHTML) === normalizeHtmlForCompare(editKids[prefix].outerHTML)
  ) {
    prefix++;
  }

  // Trim identical suffix
  let baseEnd = baseKids.length - 1;
  let editEnd = editKids.length - 1;
  while (
    baseEnd >= prefix &&
    editEnd >= prefix &&
    baseKids[baseEnd].tagName === editKids[editEnd].tagName &&
    normalizeHtmlForCompare(baseKids[baseEnd].outerHTML) === normalizeHtmlForCompare(editKids[editEnd].outerHTML)
  ) {
    baseEnd--;
    editEnd--;
  }

  const baseMid = baseKids.slice(prefix, baseEnd + 1);
  const editMid = editKids.slice(prefix, editEnd + 1);

  if (baseMid.length === 0 && editMid.length === 0) return;

  // Match middle elements by anchorKey first, then by same tag order
  const editMatched = new Set<number>();
  const baseToEdit = new Map<number, number>();

  const editAnchorMap = new Map<string, number[]>();
  editMid.forEach((el, idx) => {
    const key = computeAnchorKey(el, editRoot);
    const list = editAnchorMap.get(key) || [];
    list.push(idx);
    editAnchorMap.set(key, list);
  });

  baseMid.forEach((bEl, bIdx) => {
    const bKey = computeAnchorKey(bEl, baseRoot);
    const candidates = editAnchorMap.get(bKey);
    if (candidates) {
      const free = candidates.find((eIdx) => !editMatched.has(eIdx) && editMid[eIdx].tagName === bEl.tagName);
      if (free !== undefined) {
        baseToEdit.set(bIdx, free);
        editMatched.add(free);
      }
    }
  });

  // Secondary positional match for remaining elements with identical tag
  let nextEditScan = 0;
  baseMid.forEach((bEl, bIdx) => {
    if (baseToEdit.has(bIdx)) return;
    while (nextEditScan < editMid.length && editMatched.has(nextEditScan)) {
      nextEditScan++;
    }
    if (nextEditScan < editMid.length && editMid[nextEditScan].tagName === bEl.tagName) {
      baseToEdit.set(bIdx, nextEditScan);
      editMatched.add(nextEditScan);
      nextEditScan++;
    }
  });

  // Emit recursive diffs for matched pairs and 'remove' for unmatched base elements
  baseMid.forEach((bEl, bIdx) => {
    const eIdx = baseToEdit.get(bIdx);
    if (eIdx !== undefined) {
      walkDiff(bEl, editMid[eIdx], baseRoot, editRoot, patches);
    } else if (!containsHugeBase64(bEl.outerHTML)) {
      patches.push({
        kind: 'remove',
        anchorKey: computeAnchorKey(bEl, baseRoot),
        path: getElementPath(bEl, baseRoot),
        tag: bEl.tagName.toLowerCase(),
        beforeHtml: bEl.innerHTML,
      });
    }
  });

  // Emit 'insert' for unmatched new edit elements
  const parentAnchorKey = computeAnchorKey(baseParent, baseRoot);
  const parentPath = getElementPath(baseParent, baseRoot);

  editMid.forEach((eEl, eIdx) => {
    if (editMatched.has(eIdx)) return;
    if (containsHugeBase64(eEl.outerHTML)) return;

    // Find closest preceding element in editKids that corresponds to an existing base element
    let afterAnchorKey: string | undefined;
    const absoluteEditIdx = prefix + eIdx;
    for (let k = absoluteEditIdx - 1; k >= 0; k--) {
      if (k < prefix) {
        afterAnchorKey = computeAnchorKey(baseKids[k], baseRoot);
        break;
      }
      const midIdx = k - prefix;
      for (const [bIdx, mappedEIdx] of Array.from(baseToEdit.entries())) {
        if (mappedEIdx === midIdx) {
          afterAnchorKey = computeAnchorKey(baseMid[bIdx], baseRoot);
          break;
        }
      }
      if (afterAnchorKey) break;
    }

    patches.push({
      kind: 'insert',
      anchorKey: '',
      path: '',
      tag: eEl.tagName.toLowerCase(),
      outerHtml: eEl.outerHTML,
      parentAnchorKey,
      parentPath,
      afterAnchorKey,
      insertIndex: absoluteEditIdx,
    });
  });
}

function walkDiff(
  baseEl: Element,
  editEl: Element,
  baseRoot: Element,
  editRoot: Element,
  patches: ManualPdfEditPatch[]
): void {
  const tag = baseEl.tagName.toLowerCase();
  if (tag === 'img' || tag === 'style' || tag === 'script') return;

  if (normalizeHtmlForCompare(baseEl.innerHTML) === normalizeHtmlForCompare(editEl.innerHTML)) {
    return;
  }

  // Atomic leaf/text element -> emit minimal 'replace' patch
  if (baseEl !== baseRoot && isAtomicBlock(baseEl)) {
    if (containsHugeBase64(baseEl.innerHTML) || containsHugeBase64(editEl.innerHTML)) return;
    patches.push({
      kind: 'replace',
      anchorKey: computeAnchorKey(baseEl, baseRoot),
      path: getElementPath(baseEl, baseRoot),
      tag,
      beforeHtml: baseEl.innerHTML,
      afterHtml: editEl.innerHTML,
    });
    return;
  }

  const baseKids = Array.from(baseEl.children);
  const editKids = Array.from(editEl.children);

  // If children count & tags match, check if direct text nodes changed; otherwise recurse per child
  const sameShape =
    baseKids.length === editKids.length &&
    baseKids.every((bKid, idx) => bKid.tagName === editKids[idx].tagName);

  if (sameShape) {
    if (baseEl !== baseRoot && getDirectTextSignature(baseEl) !== getDirectTextSignature(editEl)) {
      if (!containsHugeBase64(baseEl.innerHTML) && !containsHugeBase64(editEl.innerHTML)) {
        patches.push({
          kind: 'replace',
          anchorKey: computeAnchorKey(baseEl, baseRoot),
          path: getElementPath(baseEl, baseRoot),
          tag,
          beforeHtml: baseEl.innerHTML,
          afterHtml: editEl.innerHTML,
        });
      }
      return;
    }
    for (let i = 0; i < baseKids.length; i++) {
      walkDiff(baseKids[i], editKids[i], baseRoot, editRoot, patches);
    }
    return;
  }

  // Shape changed (e.g. user pressed Enter inside a <td>, <p>, or <li> creating child <div>/<br> nodes)
  if (baseEl !== baseRoot && (tag === 'td' || tag === 'th' || tag === 'p' || tag === 'li')) {
    if (!containsHugeBase64(baseEl.innerHTML) && !containsHugeBase64(editEl.innerHTML)) {
      patches.push({
        kind: 'replace',
        anchorKey: computeAnchorKey(baseEl, baseRoot),
        path: getElementPath(baseEl, baseRoot),
        tag,
        beforeHtml: baseEl.innerHTML,
        afterHtml: editEl.innerHTML,
      });
    }
    return;
  }

  // Container with structural child additions/removals (.page, .page2-intro-block, <tbody>, <ul>, etc.)
  diffChildrenList(baseEl, editEl, baseRoot, editRoot, patches);
}

/**
 * Diffs a page's baseline DOM HTML against its manually edited DOM HTML and returns compact patches.
 */
export function diffPageHtmlToPatches(baselineHtml: string, editedHtml: string): ManualPdfEditPatch[] {
  if (typeof document === 'undefined') return [];
  if (!baselineHtml || !editedHtml) return [];
  if (normalizeHtmlForCompare(baselineHtml) === normalizeHtmlForCompare(editedHtml)) return [];

  const baseBox = document.createElement('div');
  baseBox.innerHTML = baselineHtml;
  const editBox = document.createElement('div');
  editBox.innerHTML = editedHtml;

  const baseRoot = baseBox.querySelector('.page') || baseBox;
  const editRoot = editBox.querySelector('.page') || editBox;

  const patches: ManualPdfEditPatch[] = [];
  walkDiff(baseRoot, editRoot, baseRoot, editRoot, patches);
  return patches;
}

function patchTargetMatches(a: ManualPdfEditPatch, b: ManualPdfEditPatch): boolean {
  if (a.kind === 'insert' || b.kind === 'insert') return false;
  if (a.anchorKey && b.anchorKey) {
    return a.anchorKey === b.anchorKey && a.tag === b.tag;
  }
  return a.path === b.path && a.tag === b.tag;
}

/**
 * Merges newly captured manual patches from a subsequent "Edit on PDF" session onto existing patches.
 * Preserves the original form-rendered `beforeHtml` when continuing to edit a previously patched element,
 * drops patches reverted back to `beforeHtml`, and refreshes `beforeHtml` if the Form had already changed
 * that element prior to this manual edit session.
 */
export function mergeManualPatches(
  existing: ManualPdfEditPatch[] | undefined,
  incoming: ManualPdfEditPatch[]
): ManualPdfEditPatch[] {
  const result: ManualPdfEditPatch[] = Array.isArray(existing) ? existing.map((p) => ({ ...p })) : [];

  for (const inc of incoming) {
    if (inc.kind === 'insert') {
      const incNorm = normalizeHtmlForCompare(inc.outerHtml);
      const alreadyExists = result.some(
        (p) =>
          p.kind === 'insert' &&
          (p.parentAnchorKey || p.parentPath) === (inc.parentAnchorKey || inc.parentPath) &&
          normalizeHtmlForCompare(p.outerHtml) === incNorm
      );
      if (!alreadyExists) {
        result.push({ ...inc });
      }
      continue;
    }

    const existingIdx = result.findIndex((p) => patchTargetMatches(p, inc));
    if (existingIdx === -1) {
      result.push({ ...inc });
      continue;
    }

    const prev = result[existingIdx];

    if (inc.kind === 'remove') {
      result[existingIdx] = {
        ...inc,
        beforeHtml:
          prev.kind === 'replace' &&
          normalizeHtmlForCompare(inc.beforeHtml) === normalizeHtmlForCompare(prev.afterHtml)
            ? prev.beforeHtml
            : inc.beforeHtml,
      };
      continue;
    }

    // inc.kind === 'replace'
    if (prev.kind === 'replace') {
      const continuingPreviousManualEdit =
        normalizeHtmlForCompare(inc.beforeHtml) === normalizeHtmlForCompare(prev.afterHtml);

      if (continuingPreviousManualEdit) {
        // If user manually edited back to the original Form value, remove the patch
        if (normalizeHtmlForCompare(inc.afterHtml) === normalizeHtmlForCompare(prev.beforeHtml)) {
          result.splice(existingIdx, 1);
        } else {
          result[existingIdx] = {
            ...inc,
            beforeHtml: prev.beforeHtml,
          };
        }
      } else {
        // Form had changed the value since the old patch, and now user manually edited the new value
        result[existingIdx] = { ...inc };
      }
    } else {
      result[existingIdx] = { ...inc };
    }
  }

  return result;
}

/**
 * Merges two ManualPdfEditsStore objects (e.g., current local edits + DB loaded edits for the same customer).
 */
export function mergeManualEditsStores(
  primary?: ManualPdfEditsStore | null,
  fallback?: ManualPdfEditsStore | null
): ManualPdfEditsStore | undefined {
  const mergeTemplate = (
    pMap?: ManualPdfEditsByPage,
    fMap?: ManualPdfEditsByPage
  ): ManualPdfEditsByPage | undefined => {
    if (!hasManualPdfEdits(pMap) && !hasManualPdfEdits(fMap)) return undefined;
    if (!hasManualPdfEdits(pMap)) return cleanEmptyPagesMap(fMap);
    if (!hasManualPdfEdits(fMap)) return cleanEmptyPagesMap(pMap);

    const merged: ManualPdfEditsByPage = {};
    const allPages = new Set<number>([
      ...Object.keys(fMap || {}).map(Number),
      ...Object.keys(pMap || {}).map(Number),
    ]);
    for (const pageNum of Array.from(allPages)) {
      if (Number.isNaN(pageNum)) continue;
      const pList = pMap?.[pageNum];
      const fList = fMap?.[pageNum];
      if (pList && pList.length > 0 && fList && fList.length > 0) {
        merged[pageNum] = mergeManualPatches(fList, pList);
      } else if (pList && pList.length > 0) {
        merged[pageNum] = pList;
      } else if (fList && fList.length > 0) {
        merged[pageNum] = fList;
      }
    }
    return cleanEmptyPagesMap(merged);
  };

  return cleanManualEditsStore({
    standard: mergeTemplate(primary?.standard, fallback?.standard),
    circle: mergeTemplate(primary?.circle, fallback?.circle),
  });
}

interface TextSpanChange {
  start: number;
  end: number;
  replacement: string;
}

function isIndexInsideTagOrEntity(str: string, idx: number): boolean {
  // Check if inside an HTML tag <...>
  const lastLt = str.lastIndexOf('<', idx - 1);
  const lastGt = str.lastIndexOf('>', idx - 1);
  if (lastLt > lastGt) return true;

  // Check if inside an HTML entity &...;
  const lastAmp = str.lastIndexOf('&', idx - 1);
  const lastSemi = str.lastIndexOf(';', idx - 1);
  if (lastAmp > lastSemi && idx - lastAmp <= 10) {
    const semiAhead = str.indexOf(';', idx);
    if (semiAhead !== -1 && semiAhead - lastAmp <= 12) {
      return true;
    }
  }
  return false;
}

function hasBalancedAngleBrackets(str: string): boolean {
  let depth = 0;
  for (let i = 0; i < str.length; i++) {
    if (str[i] === '<') {
      depth++;
      if (depth > 1) return false;
    } else if (str[i] === '>') {
      depth--;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

function findSingleChangedSpan(base: string, modified: string): TextSpanChange | null {
  if (base === modified) return null;

  let start = 0;
  const minLen = Math.min(base.length, modified.length);
  while (start < minLen && base[start] === modified[start]) {
    start++;
  }

  let baseEnd = base.length;
  let modEnd = modified.length;
  while (baseEnd > start && modEnd > start && base[baseEnd - 1] === modified[modEnd - 1]) {
    baseEnd--;
    modEnd--;
  }

  // Never slice inside an HTML tag or entity
  if (isIndexInsideTagOrEntity(base, start) || isIndexInsideTagOrEntity(base, baseEnd)) {
    return null;
  }

  const replacement = modified.slice(start, modEnd);
  if (!hasBalancedAngleBrackets(base.slice(start, baseEnd)) || !hasBalancedAngleBrackets(replacement)) {
    return null;
  }

  return { start, end: baseEnd, replacement };
}

/**
 * 3-way HTML merge for a single element:
 * - If Form did NOT change this element (fresh === before): apply manual edit (`after`).
 * - If BOTH Form and Manual edited strictly separate, non-overlapping parts of the same paragraph
 *   (e.g. Form changed "120 days" while manual edit changed "20 to 30 days" in the same paragraph):
 *   combine BOTH edits cleanly!
 * - If Form explicitly changed the same text that was manually edited: newer Form edit (`fresh`) wins.
 */
function threeWayMergeElementHtml(beforeHtml: string, afterHtml: string, freshHtml: string): string {
  const normBefore = normalizeHtmlForCompare(beforeHtml);
  const normFresh = normalizeHtmlForCompare(freshHtml);
  const normAfter = normalizeHtmlForCompare(afterHtml);

  // Fast path 1: Form did not touch this element -> preserve manual PDF edit
  if (normFresh === normBefore) {
    return afterHtml;
  }
  // Fast path 2: Fresh already matches manual edit
  if (normFresh === normAfter) {
    return freshHtml;
  }

  // Attempt non-overlapping 3-way span merge on the same paragraph/block
  const manualSpan = findSingleChangedSpan(beforeHtml, afterHtml);
  const formSpan = findSingleChangedSpan(beforeHtml, freshHtml);

  if (manualSpan && formSpan) {
    // Require a clear untouched whitespace-containing gap (>= 12 chars) between the two edits
    // so separate sentences/clauses in a long paragraph merge cleanly (e.g. Delivery Days + Installation days),
    // while two edits within the same short price/name value never corrupt each other (Form wins cleanly).
    if (manualSpan.end < formSpan.start) {
      const gap = beforeHtml.slice(manualSpan.end, formSpan.start);
      if (gap.length >= 12 && /\s/.test(gap)) {
        return (
          beforeHtml.slice(0, manualSpan.start) +
          manualSpan.replacement +
          gap +
          formSpan.replacement +
          beforeHtml.slice(formSpan.end)
        );
      }
    }
    if (formSpan.end < manualSpan.start) {
      const gap = beforeHtml.slice(formSpan.end, manualSpan.start);
      if (gap.length >= 12 && /\s/.test(gap)) {
        return (
          beforeHtml.slice(0, formSpan.start) +
          formSpan.replacement +
          gap +
          manualSpan.replacement +
          beforeHtml.slice(manualSpan.end)
        );
      }
    }
  }

  // Overlapping edit on the exact same value: Form edit occurred after manual edit -> Form value wins
  return freshHtml;
}

function buildAnchorIndex(root: Element): Map<string, Element[]> {
  const map = new Map<string, Element[]>();
  const all = root.querySelectorAll('*');
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    const key = computeAnchorKey(el, root);
    const list = map.get(key);
    if (list) {
      list.push(el);
    } else {
      map.set(key, [el]);
    }
  }
  return map;
}

function resolveTargetElement(
  root: Element,
  anchorIndex: Map<string, Element[]>,
  anchorKey: string,
  path: string,
  tag: string,
  beforeHtml?: string
): Element | null {
  if (anchorKey === 'root') return root;

  if (anchorKey) {
    const candidates = anchorIndex.get(anchorKey)?.filter((el) => el.tagName.toLowerCase() === tag);
    if (candidates && candidates.length === 1) {
      return candidates[0];
    }
    if (candidates && candidates.length > 1) {
      const byPath = candidates.find((el) => getElementPath(el, root) === path);
      if (byPath) return byPath;
      if (beforeHtml !== undefined) {
        const normBefore = normalizeHtmlForCompare(beforeHtml);
        const byContent = candidates.find((el) => normalizeHtmlForCompare(el.innerHTML) === normBefore);
        if (byContent) return byContent;
      }
      return candidates[0];
    }
  }

  // Fallback: structural path with strict tag match
  if (path !== undefined) {
    const byPath = getElementByPath(root, path);
    if (byPath && byPath.tagName.toLowerCase() === tag) {
      return byPath;
    }
  }

  return null;
}

/**
 * Applies saved manual PDF edit patches onto freshly generated Form-driven page HTML.
 */
export function applyManualPdfPatches(
  freshHtml: string,
  patches?: ManualPdfEditPatch[] | null
): string {
  if (typeof document === 'undefined') return freshHtml;
  if (!freshHtml || !Array.isArray(patches) || patches.length === 0) return freshHtml;

  const container = document.createElement('div');
  container.innerHTML = freshHtml;
  const root = container.querySelector('.page') || container;

  // Apply replaces first, then inserts, then removes so indices/anchors remain maximally stable
  const replaces = patches.filter((p) => p.kind === 'replace');
  const inserts = patches.filter((p) => p.kind === 'insert');
  const removes = patches.filter((p) => p.kind === 'remove');

  if (replaces.length > 0) {
    const anchorIndex = buildAnchorIndex(root);
    for (const patch of replaces) {
      if (patch.beforeHtml === undefined || patch.afterHtml === undefined) continue;
      if (containsHugeBase64(patch.afterHtml)) continue;
      const target = resolveTargetElement(root, anchorIndex, patch.anchorKey, patch.path, patch.tag, patch.beforeHtml);
      if (!target || target === root) continue;
      target.innerHTML = threeWayMergeElementHtml(patch.beforeHtml, patch.afterHtml, target.innerHTML);
    }
  }

  if (inserts.length > 0) {
    for (const patch of inserts) {
      if (!patch.outerHtml || containsHugeBase64(patch.outerHtml)) continue;
      const anchorIndex = buildAnchorIndex(root);
      let parent: Element | null = null;
      if (patch.parentAnchorKey === 'root') {
        parent = root;
      } else if (patch.parentAnchorKey) {
        parent = anchorIndex.get(patch.parentAnchorKey)?.[0] || null;
      }
      if (!parent && patch.parentPath !== undefined) {
        parent = getElementByPath(root, patch.parentPath);
      }
      if (!parent) continue;

      const normInsert = normalizeHtmlForCompare(patch.outerHtml);
      const alreadyPresent = Array.from(parent.children).some(
        (c) => normalizeHtmlForCompare(c.outerHTML) === normInsert
      );
      if (alreadyPresent) continue;

      const temp = document.createElement('div');
      temp.innerHTML = patch.outerHtml;
      const newNode = temp.firstElementChild;
      if (!newNode) continue;

      let inserted = false;
      if (patch.afterAnchorKey) {
        const refEl = anchorIndex.get(patch.afterAnchorKey)?.find((el) => el.parentElement === parent);
        if (refEl) {
          parent.insertBefore(newNode, refEl.nextSibling);
          inserted = true;
        }
      }
      if (!inserted) {
        const idx = typeof patch.insertIndex === 'number' ? patch.insertIndex : parent.children.length;
        const clamped = Math.max(0, Math.min(idx, parent.children.length));
        parent.insertBefore(newNode, parent.children[clamped] || null);
      }
    }
  }

  if (removes.length > 0) {
    const anchorIndex = buildAnchorIndex(root);
    for (const patch of removes) {
      const target = resolveTargetElement(root, anchorIndex, patch.anchorKey, patch.path, patch.tag, patch.beforeHtml);
      if (!target || target === root) continue;
      // Only remove if Form didn't materially alter this element since it was deleted
      if (
        patch.beforeHtml === undefined ||
        normalizeHtmlForCompare(target.innerHTML) === normalizeHtmlForCompare(patch.beforeHtml)
      ) {
        target.remove();
      }
    }
  }

  return container.innerHTML;
}
