'use client';

import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import {
  Type,
  Square,
  ImagePlus,
  MousePointer2,
  Bold,
  Italic,
  Underline,
  AlignLeft,
  AlignCenter,
  AlignRight,
  Trash2,
  RotateCcw,
  Undo2,
  Redo2,
  Plus,
  Minus,
  Move,
  Save,
  X,
  Eraser,
  Sparkles,
} from 'lucide-react';
import {
  PdfPageInfo,
  PdfTextBlock,
  PdfWhiteoutBox,
  PdfImageOverlay,
  UploadedPdfEditorState,
} from '../../lib/pdfRenderer';

type EditorTool = 'select' | 'addText' | 'whiteout';

type SelectedItem =
  | { kind: 'text'; id: string }
  | { kind: 'whiteout'; id: string }
  | { kind: 'image'; id: string }
  | null;

interface UploadedPdfLiveViewProps {
  pages: PdfPageInfo[];
  editorState: UploadedPdfEditorState;
  onChangeEditorState: (next: UploadedPdfEditorState) => void;
  isEditing: boolean;
  onSaveContent?: () => void;
  onCancelEdit?: () => void;
  onResetAll?: () => void;
  activePage?: number | null;
  scale?: number;
}

const BASE_FONT_OPTIONS = [
  { label: 'Arial (Sans)', value: 'Arial, "Arimo", Helvetica, sans-serif' },
  { label: 'Montserrat', value: '"Montserrat", sans-serif' },
  { label: 'Poppins', value: '"Poppins", sans-serif' },
  { label: 'Calibri', value: 'Calibri, "Carlito", "Segoe UI", Arial, sans-serif' },
  { label: 'Times New Roman', value: '"Times New Roman", "Tinos", Times, serif' },
  { label: 'Georgia (Serif)', value: 'Georgia, "Times New Roman", serif' },
  { label: 'Courier (Mono)', value: '"Courier New", "Cousine", Courier, monospace' },
];

function isBoldWeight(w?: string): boolean {
  if (!w) return false;
  if (w === 'bold') return true;
  const num = Number(w);
  return !Number.isNaN(num) && num >= 600;
}

function formatFontSizeLabel(sz: number): string {
  const rounded = Number(sz.toFixed(1));
  return Number.isInteger(rounded) ? `${rounded}` : `${rounded.toFixed(1)}`;
}

function cloneState(s: UploadedPdfEditorState): UploadedPdfEditorState {
  return {
    textBlocks: s.textBlocks.map((b) => ({ ...b })),
    whiteoutBoxes: s.whiteoutBoxes.map((w) => ({ ...w })),
    imageOverlays: s.imageOverlays.map((im) => ({ ...im })),
  };
}

let measureCtxSingleton: CanvasRenderingContext2D | null = null;
function measureTextPx(
  text: string,
  fontSize: number,
  fontFamily: string,
  fontWeight: string,
  fontStyle: string,
  letterSpacing: number = 0
): number {
  if (typeof document === 'undefined') return text.length * fontSize * 0.6;
  if (!measureCtxSingleton) {
    const c = document.createElement('canvas');
    measureCtxSingleton = c.getContext('2d');
  }
  if (!measureCtxSingleton) return text.length * fontSize * 0.6;
  measureCtxSingleton.font = `${fontStyle === 'italic' ? 'italic ' : ''}${fontWeight || '400'} ${fontSize}px ${fontFamily}`;
  const lines = (text || ' ').split('\n');
  let maxW = 0;
  for (const line of lines) {
    const base = measureCtxSingleton.measureText(line).width;
    const tracked = letterSpacing && line.length > 1 ? base + letterSpacing * (line.length - 1) : base;
    maxW = Math.max(maxW, tracked);
  }
  return maxW;
}

export default function UploadedPdfLiveView({
  pages,
  editorState,
  onChangeEditorState,
  isEditing,
  onSaveContent,
  onCancelEdit,
  onResetAll,
  activePage = null,
  scale = 1,
}: UploadedPdfLiveViewProps) {
  const [tool, setTool] = useState<EditorTool>('select');
  const [selected, setSelected] = useState<SelectedItem>(null);
  const [focusedTextId, setFocusedTextId] = useState<string | null>(null);
  const [undoStack, setUndoStack] = useState<UploadedPdfEditorState[]>([]);
  const [redoStack, setRedoStack] = useState<UploadedPdfEditorState[]>([]);
  const [whiteoutDraft, setWhiteoutDraft] = useState<{
    page: number;
    startX: number;
    startY: number;
    curX: number;
    curY: number;
  } | null>(null);

  const imageInputRef = useRef<HTMLInputElement>(null);
  const editorStateRef = useRef(editorState);
  editorStateRef.current = editorState;
  const historyCapturedForFocusRef = useRef<string | null>(null);

  // Reset tool & selection when leaving edit mode or loading a new PDF
  useEffect(() => {
    if (!isEditing) {
      setTool('select');
      setSelected(null);
      setFocusedTextId(null);
      setWhiteoutDraft(null);
    }
  }, [isEditing]);

  useEffect(() => {
    setUndoStack([]);
    setRedoStack([]);
    setSelected(null);
    setFocusedTextId(null);
  }, [pages]);

  const pagesToRender = useMemo(() => {
    if (activePage) {
      return pages.filter((p) => p.pageNumber === activePage);
    }
    return pages;
  }, [pages, activePage]);

  const pushUndo = useCallback((snapshot?: UploadedPdfEditorState) => {
    const snap = cloneState(snapshot || editorStateRef.current);
    setUndoStack((prev) => [...prev.slice(-39), snap]);
    setRedoStack([]);
  }, []);

  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const previous = prev[prev.length - 1];
      setRedoStack((r) => [...r.slice(-39), cloneState(editorStateRef.current)]);
      onChangeEditorState(cloneState(previous));
      return prev.slice(0, -1);
    });
  }, [onChangeEditorState]);

  const handleRedo = useCallback(() => {
    setRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const next = prev[prev.length - 1];
      setUndoStack((u) => [...u.slice(-39), cloneState(editorStateRef.current)]);
      onChangeEditorState(cloneState(next));
      return prev.slice(0, -1);
    });
  }, [onChangeEditorState]);

  const selectedTextBlock = useMemo(() => {
    if (selected?.kind !== 'text') return null;
    return editorState.textBlocks.find((b) => b.id === selected.id) || null;
  }, [selected, editorState.textBlocks]);

  const selectedWhiteout = useMemo(() => {
    if (selected?.kind !== 'whiteout') return null;
    return editorState.whiteoutBoxes.find((w) => w.id === selected.id) || null;
  }, [selected, editorState.whiteoutBoxes]);

  const selectedImage = useMemo(() => {
    if (selected?.kind !== 'image') return null;
    return editorState.imageOverlays.find((im) => im.id === selected.id) || null;
  }, [selected, editorState.imageOverlays]);

  const totalEditsCount = useMemo(() => {
    const modTexts = editorState.textBlocks.filter(
      (b) => b.source === 'added' || b.isModified || b.isDeleted
    ).length;
    return modTexts + editorState.whiteoutBoxes.length + editorState.imageOverlays.length;
  }, [editorState]);

  const hasAnyNativeText = useMemo(
    () => editorState.textBlocks.some((b) => b.source === 'native'),
    [editorState.textBlocks]
  );

  // Dynamically include every exact font detected from the uploaded PDF in the Font selector
  const fontOptions = useMemo(() => {
    const seen = new Set<string>();
    const pdfFonts: Array<{ label: string; value: string }> = [];
    for (const b of editorState.textBlocks) {
      if (b.source === 'native' && b.fontFamily && !seen.has(b.fontFamily)) {
        seen.add(b.fontFamily);
        pdfFonts.push({
          label: `${b.fontLabel || b.fontFamily.split(',')[0].replace(/['"]/g, '')} (PDF)`,
          value: b.fontFamily,
        });
      }
    }
    const merged = [...pdfFonts];
    for (const opt of BASE_FONT_OPTIONS) {
      if (!seen.has(opt.value)) {
        seen.add(opt.value);
        merged.push(opt);
      }
    }
    if (
      selectedTextBlock?.fontFamily &&
      !seen.has(selectedTextBlock.fontFamily)
    ) {
      merged.unshift({
        label: selectedTextBlock.fontLabel || selectedTextBlock.fontFamily.split(',')[0].replace(/['"]/g, ''),
        value: selectedTextBlock.fontFamily,
      });
    }
    return merged;
  }, [editorState.textBlocks, selectedTextBlock]);

  // Helpers to mutate text blocks
  const updateTextBlock = useCallback(
    (id: string, patch: Partial<PdfTextBlock>, recordHistory: boolean = false) => {
      const current = editorStateRef.current;
      if (recordHistory) pushUndo(current);
      const nextBlocks = current.textBlocks.map((b) => {
        if (b.id !== id) return b;
        return { ...b, ...patch };
      });
      onChangeEditorState({ ...current, textBlocks: nextBlocks });
    },
    [onChangeEditorState, pushUndo]
  );

  const handleTextValueChange = (block: PdfTextBlock, newValue: string, page: PdfPageInfo) => {
    if (historyCapturedForFocusRef.current !== block.id) {
      pushUndo(editorStateRef.current);
      historyCapturedForFocusRef.current = block.id;
    }

    // Measure text width using the EXACT same PDF font, weight, size, and letter-spacing
    // so the text box expands smoothly without ever shrinking or changing the PDF's font/size!
    const neededPx =
      measureTextPx(
        newValue,
        block.fontSize,
        block.fontFamily,
        block.fontWeight,
        block.fontStyle,
        block.letterSpacing || 0
      ) + 12;
    const neededPercent = (neededPx / page.displayWidth) * 100;
    const maxWidthPercent = Math.max(8, 98.5 - block.xPercent);
    const nextWidth = Math.min(
      maxWidthPercent,
      Math.max(block.origWidthPercent, block.widthPercent, neededPercent)
    );

    const lineCount = Math.max(1, newValue.split('\n').length);
    const minHeightPercent =
      ((lineCount * block.fontSize * 1.15) / page.displayHeight) * 100;
    const nextHeight = Math.max(block.origHeightPercent, minHeightPercent);

    const isBackToOriginal =
      block.source === 'native' &&
      newValue === block.originalText &&
      Math.abs(block.xPercent - block.origXPercent) < 0.8 &&
      Math.abs(block.yPercent - block.origYPercent) < 0.8 &&
      (block.origFontSize === undefined || block.fontSize === block.origFontSize) &&
      (block.origFontFamily === undefined || block.fontFamily === block.origFontFamily) &&
      (block.origFontWeight === undefined || block.fontWeight === block.origFontWeight);

    updateTextBlock(
      block.id,
      {
        text: newValue,
        widthPercent: Number(nextWidth.toFixed(3)),
        heightPercent: Number(nextHeight.toFixed(3)),
        isModified: block.source === 'added' ? true : !isBackToOriginal,
        isDeleted: false,
      },
      false
    );
  };

  const handleDeleteSelected = useCallback(() => {
    if (!selected) return;
    const current = editorStateRef.current;
    pushUndo(current);

    if (selected.kind === 'text') {
      const target = current.textBlocks.find((b) => b.id === selected.id);
      if (!target) return;
      if (target.source === 'added') {
        onChangeEditorState({
          ...current,
          textBlocks: current.textBlocks.filter((b) => b.id !== selected.id),
        });
      } else {
        onChangeEditorState({
          ...current,
          textBlocks: current.textBlocks.map((b) =>
            b.id === selected.id
              ? { ...b, isDeleted: true, isModified: true }
              : b
          ),
        });
      }
      setSelected(null);
      setFocusedTextId(null);
    } else if (selected.kind === 'whiteout') {
      onChangeEditorState({
        ...current,
        whiteoutBoxes: current.whiteoutBoxes.filter((w) => w.id !== selected.id),
      });
      setSelected(null);
    } else if (selected.kind === 'image') {
      onChangeEditorState({
        ...current,
        imageOverlays: current.imageOverlays.filter((im) => im.id !== selected.id),
      });
      setSelected(null);
    }
  }, [selected, onChangeEditorState, pushUndo]);

  const handleRestoreNativeBlock = (id: string) => {
    const current = editorStateRef.current;
    pushUndo(current);
    onChangeEditorState({
      ...current,
      textBlocks: current.textBlocks.map((b) =>
        b.id === id && b.source === 'native'
          ? {
              ...b,
              text: b.originalText,
              xPercent: b.origXPercent,
              yPercent: b.origYPercent,
              widthPercent: b.origWidthPercent,
              heightPercent: b.origHeightPercent,
              fontSize: b.origFontSize ?? b.fontSize,
              fontFamily: b.origFontFamily ?? b.fontFamily,
              fontWeight: b.origFontWeight ?? b.fontWeight,
              fontStyle: b.origFontStyle ?? b.fontStyle,
              color: b.origColor ?? b.color,
              bgColor: b.origBgColor ?? b.bgColor,
              letterSpacing: b.origLetterSpacing ?? b.letterSpacing,
              textDecoration: 'none',
              textAlign: 'left',
              isModified: false,
              isDeleted: false,
            }
          : b
      ),
    });
    setFocusedTextId(null);
  };

  const handleMatchOriginalTypography = (id: string) => {
    const current = editorStateRef.current;
    const target = current.textBlocks.find((b) => b.id === id);
    if (!target || target.source !== 'native') return;
    pushUndo(current);
    updateTextBlock(id, {
      fontSize: target.origFontSize ?? target.fontSize,
      fontFamily: target.origFontFamily ?? target.fontFamily,
      fontWeight: target.origFontWeight ?? target.fontWeight,
      fontStyle: target.origFontStyle ?? target.fontStyle,
      color: target.origColor ?? target.color,
      letterSpacing: target.origLetterSpacing ?? target.letterSpacing,
      isModified: true,
    });
  };

  // Keyboard shortcuts while editing
  useEffect(() => {
    if (!isEditing) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const activeTag = (document.activeElement?.tagName || '').toLowerCase();
      const inInput = activeTag === 'textarea' || activeTag === 'input' || activeTag === 'select';

      if (e.key === 'Escape') {
        setFocusedTextId(null);
        setSelected(null);
        setTool('select');
        return;
      }

      if (!inInput && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }

      if (!inInput && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }

      if (!inInput && (e.key === 'Delete' || e.key === 'Backspace') && selected) {
        e.preventDefault();
        handleDeleteSelected();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isEditing, selected, handleUndo, handleRedo, handleDeleteSelected]);

  // Add new text block on a page — inherits the dominant font & size from that uploaded PDF page!
  const addTextBlockAt = (pageNum: number, xPercent: number, yPercent: number) => {
    const current = editorStateRef.current;
    pushUndo(current);

    // Find most frequent native font/size on this page (or whole PDF) so new text matches the document
    const pageNatives = current.textBlocks.filter((b) => b.source === 'native' && b.page === pageNum);
    const pool = pageNatives.length > 0 ? pageNatives : current.textBlocks.filter((b) => b.source === 'native');
    let defaultFontFamily = 'Arial, "Arimo", Helvetica, sans-serif';
    let defaultFontLabel = 'Arial';
    let defaultFontSize = 14;
    let defaultColor = '#111827';
    let defaultAscent = 0.82;

    if (pool.length > 0) {
      const counts = new Map<string, { count: number; sample: PdfTextBlock }>();
      for (const b of pool) {
        const key = `${b.fontFamily}|${Math.round(b.fontSize)}`;
        const entry = counts.get(key);
        if (entry) entry.count++;
        else counts.set(key, { count: 1, sample: b });
      }
      let best: { count: number; sample: PdfTextBlock } | null = null;
      counts.forEach((v) => {
        if (!best || v.count > best.count) best = v;
      });
      if (best) {
        const sample = (best as { count: number; sample: PdfTextBlock }).sample;
        defaultFontFamily = sample.fontFamily;
        defaultFontLabel = sample.fontLabel || defaultFontLabel;
        defaultFontSize = sample.fontSize;
        defaultColor = sample.color || defaultColor;
        defaultAscent = sample.ascentRatio ?? defaultAscent;
      }
    }

    const id = `added_txt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const clampedX = Math.max(1, Math.min(72, xPercent));
    const clampedY = Math.max(1, Math.min(92, yPercent));
    const newBlock: PdfTextBlock = {
      id,
      page: pageNum,
      originalText: '',
      text: 'New Text',
      source: 'added',
      xPercent: Number(clampedX.toFixed(3)),
      yPercent: Number(clampedY.toFixed(3)),
      widthPercent: 26,
      heightPercent: 3.2,
      origXPercent: Number(clampedX.toFixed(3)),
      origYPercent: Number(clampedY.toFixed(3)),
      origWidthPercent: 26,
      origHeightPercent: 3.2,
      fontSize: defaultFontSize,
      fontFamily: defaultFontFamily,
      fontLabel: defaultFontLabel,
      fontWeight: '400',
      fontStyle: 'normal',
      textDecoration: 'none',
      textAlign: 'left',
      letterSpacing: 0,
      ascentRatio: defaultAscent,
      color: defaultColor,
      bgColor: 'transparent',
      isModified: true,
      isDeleted: false,
    };

    onChangeEditorState({
      ...current,
      textBlocks: [...current.textBlocks, newBlock],
    });
    setSelected({ kind: 'text', id });
    setFocusedTextId(id);
    setTool('select');
  };

  // Insert an image / stamp / signature file
  const handleInsertImageFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      if (!dataUrl) return;
      const img = new Image();
      img.onload = () => {
        const targetPageNum = activePage || pages[0]?.pageNumber || 1;
        const targetPage = pages.find((p) => p.pageNumber === targetPageNum) || pages[0];
        if (!targetPage) return;

        const widthPercent = 24;
        const pxW = (widthPercent / 100) * targetPage.displayWidth;
        const aspect = img.naturalHeight / Math.max(1, img.naturalWidth);
        const heightPercent = Math.min(50, Math.max(4, ((pxW * aspect) / targetPage.displayHeight) * 100));

        const id = `img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const current = editorStateRef.current;
        pushUndo(current);

        const overlay: PdfImageOverlay = {
          id,
          page: targetPageNum,
          dataUrl,
          name: file.name,
          xPercent: 38,
          yPercent: 42,
          widthPercent,
          heightPercent: Number(heightPercent.toFixed(3)),
        };

        onChangeEditorState({
          ...current,
          imageOverlays: [...current.imageOverlays, overlay],
        });
        setSelected({ kind: 'image', id });
        setFocusedTextId(null);
        setTool('select');
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  };

  // Drag / Resize helper using pointer events
  const startPointerDrag = (
    e: React.PointerEvent,
    page: PdfPageInfo,
    mode: 'move' | 'resize',
    target: { kind: 'text' | 'whiteout' | 'image'; id: string }
  ) => {
    e.preventDefault();
    e.stopPropagation();

    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const effectiveScale = scale || 1;
    const pageVisualW = page.displayWidth * effectiveScale;
    const pageVisualH = page.displayHeight * effectiveScale;

    const initial = editorStateRef.current;
    pushUndo(initial);

    let origX = 0;
    let origY = 0;
    let origW = 10;
    let origH = 4;

    if (target.kind === 'text') {
      const b = initial.textBlocks.find((x) => x.id === target.id);
      if (!b) return;
      origX = b.xPercent;
      origY = b.yPercent;
      origW = b.widthPercent;
      origH = b.heightPercent;
    } else if (target.kind === 'whiteout') {
      const w = initial.whiteoutBoxes.find((x) => x.id === target.id);
      if (!w) return;
      origX = w.xPercent;
      origY = w.yPercent;
      origW = w.widthPercent;
      origH = w.heightPercent;
    } else {
      const im = initial.imageOverlays.find((x) => x.id === target.id);
      if (!im) return;
      origX = im.xPercent;
      origY = im.yPercent;
      origW = im.widthPercent;
      origH = im.heightPercent;
    }

    const onMove = (ev: PointerEvent) => {
      const dxPct = ((ev.clientX - startClientX) / pageVisualW) * 100;
      const dyPct = ((ev.clientY - startClientY) / pageVisualH) * 100;
      const cur = editorStateRef.current;

      if (target.kind === 'text') {
        onChangeEditorState({
          ...cur,
          textBlocks: cur.textBlocks.map((b) => {
            if (b.id !== target.id) return b;
            if (mode === 'move') {
              return {
                ...b,
                xPercent: Number(Math.max(0, Math.min(96, origX + dxPct)).toFixed(3)),
                yPercent: Number(Math.max(0, Math.min(97, origY + dyPct)).toFixed(3)),
                isModified: true,
              };
            }
            return {
              ...b,
              widthPercent: Number(Math.max(4, Math.min(99 - b.xPercent, origW + dxPct)).toFixed(3)),
              heightPercent: Number(Math.max(1.8, Math.min(99 - b.yPercent, origH + dyPct)).toFixed(3)),
              isModified: true,
            };
          }),
        });
      } else if (target.kind === 'whiteout') {
        onChangeEditorState({
          ...cur,
          whiteoutBoxes: cur.whiteoutBoxes.map((w) => {
            if (w.id !== target.id) return w;
            if (mode === 'move') {
              return {
                ...w,
                xPercent: Number(Math.max(0, Math.min(98, origX + dxPct)).toFixed(3)),
                yPercent: Number(Math.max(0, Math.min(98, origY + dyPct)).toFixed(3)),
              };
            }
            return {
              ...w,
              widthPercent: Number(Math.max(1.5, Math.min(100 - w.xPercent, origW + dxPct)).toFixed(3)),
              heightPercent: Number(Math.max(1, Math.min(100 - w.yPercent, origH + dyPct)).toFixed(3)),
            };
          }),
        });
      } else {
        onChangeEditorState({
          ...cur,
          imageOverlays: cur.imageOverlays.map((im) => {
            if (im.id !== target.id) return im;
            if (mode === 'move') {
              return {
                ...im,
                xPercent: Number(Math.max(0, Math.min(96, origX + dxPct)).toFixed(3)),
                yPercent: Number(Math.max(0, Math.min(96, origY + dyPct)).toFixed(3)),
              };
            }
            return {
              ...im,
              widthPercent: Number(Math.max(3, Math.min(100 - im.xPercent, origW + dxPct)).toFixed(3)),
              heightPercent: Number(Math.max(3, Math.min(100 - im.yPercent, origH + dyPct)).toFixed(3)),
            };
          }),
        });
      }
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Page surface interaction for Add Text / Whiteout drawing / Deselect
  const handlePagePointerDown = (e: React.PointerEvent<HTMLDivElement>, page: PdfPageInfo) => {
    if (!isEditing) return;
    if (e.target !== e.currentTarget) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const xPct = ((e.clientX - rect.left) / rect.width) * 100;
    const yPct = ((e.clientY - rect.top) / rect.height) * 100;

    if (tool === 'addText') {
      addTextBlockAt(page.pageNumber, xPct, Math.max(0, yPct - 1.2));
      return;
    }

    if (tool === 'whiteout') {
      e.preventDefault();
      const startX = Math.max(0, Math.min(100, xPct));
      const startY = Math.max(0, Math.min(100, yPct));
      setWhiteoutDraft({
        page: page.pageNumber,
        startX,
        startY,
        curX: startX,
        curY: startY,
      });

      const onMove = (ev: PointerEvent) => {
        const cx = Math.max(0, Math.min(100, ((ev.clientX - rect.left) / rect.width) * 100));
        const cy = Math.max(0, Math.min(100, ((ev.clientY - rect.top) / rect.height) * 100));
        setWhiteoutDraft({
          page: page.pageNumber,
          startX,
          startY,
          curX: cx,
          curY: cy,
        });
      };

      const onUp = (ev: PointerEvent) => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        const endX = Math.max(0, Math.min(100, ((ev.clientX - rect.left) / rect.width) * 100));
        const endY = Math.max(0, Math.min(100, ((ev.clientY - rect.top) / rect.height) * 100));

        const rawW = Math.abs(endX - startX);
        const rawH = Math.abs(endY - startY);
        const isClick = rawW < 1.2 && rawH < 1.0;

        const boxX = isClick ? Math.min(82, startX) : Math.min(startX, endX);
        const boxY = isClick ? Math.min(95, startY) : Math.min(startY, endY);
        const boxW = isClick ? 18 : Math.max(2, rawW);
        const boxH = isClick ? 3.5 : Math.max(1.5, rawH);

        const id = `wo_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const current = editorStateRef.current;
        pushUndo(current);

        onChangeEditorState({
          ...current,
          whiteoutBoxes: [
            ...current.whiteoutBoxes,
            {
              id,
              page: page.pageNumber,
              xPercent: Number(boxX.toFixed(3)),
              yPercent: Number(boxY.toFixed(3)),
              widthPercent: Number(boxW.toFixed(3)),
              heightPercent: Number(boxH.toFixed(3)),
              color: '#ffffff',
            },
          ],
        });
        setWhiteoutDraft(null);
        setSelected({ kind: 'whiteout', id });
        setTool('select');
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      return;
    }

    // Select tool clicking blank space deselects
    setSelected(null);
    setFocusedTextId(null);
  };

  // Layout sizing
  const maxDisplayWidth = useMemo(() => {
    if (pagesToRender.length === 0) return 793.28;
    return Math.max(...pagesToRender.map((p) => p.displayWidth));
  }, [pagesToRender]);

  const pageGap = 28;
  const totalUnscaledHeight = useMemo(() => {
    const sum = pagesToRender.reduce((acc, p) => acc + p.displayHeight + pageGap, 32);
    return Math.ceil(sum);
  }, [pagesToRender]);

  const scaledWidth = Math.round(maxDisplayWidth * (scale || 1));
  const totalScaledHeight = Math.ceil(totalUnscaledHeight * (scale || 1));

  return (
    <div className="w-full flex flex-col items-center">
      {/* Hidden image upload input for Insert Image / Signature */}
      <input
        ref={imageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/svg+xml"
        className="hidden"
        onChange={handleInsertImageFile}
      />

      {/* INTERACTIVE PDF EDITOR TOOLBAR (Shown when Edit on PDF is active) */}
      {isEditing && (
        <div
          className="no-print sticky top-0 z-30 w-full mb-4 bg-slate-900/95 backdrop-blur-md border-2 border-amber-500/70 rounded-2xl p-2.5 sm:p-3 shadow-2xl space-y-2.5"
          style={{ maxWidth: Math.max(540, scaledWidth) }}
        >
          {/* Row 1: Primary Tools + Undo/Redo + Save/Cancel */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setTool('select')}
                className={`px-2.5 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                  tool === 'select'
                    ? 'bg-amber-500 text-slate-950 shadow-sm ring-1 ring-amber-300'
                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-white'
                }`}
                title="Click any text on the PDF to edit it directly, or drag/resize elements"
              >
                <MousePointer2 className="w-3.5 h-3.5" />
                <span>Edit Text</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setTool('addText');
                  setSelected(null);
                  setFocusedTextId(null);
                }}
                className={`px-2.5 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                  tool === 'addText'
                    ? 'bg-sky-500 text-white shadow-sm ring-1 ring-sky-300'
                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-white'
                }`}
                title="Click anywhere on any PDF page to place a new editable text box"
              >
                <Type className="w-3.5 h-3.5" />
                <span>+ Add Text</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setTool('whiteout');
                  setSelected(null);
                  setFocusedTextId(null);
                }}
                className={`px-2.5 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                  tool === 'whiteout'
                    ? 'bg-rose-500 text-white shadow-sm ring-1 ring-rose-300'
                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-white'
                }`}
                title="Drag or click on any PDF page to cover/whiteout text, numbers, or logos"
              >
                <Eraser className="w-3.5 h-3.5" />
                <span>Whiteout</span>
              </button>

              <button
                type="button"
                onClick={() => imageInputRef.current?.click()}
                className="px-2.5 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 bg-slate-800 text-slate-300 hover:bg-slate-700 hover:text-white transition-all cursor-pointer"
                title="Insert a signature, company stamp, or image onto the PDF"
              >
                <ImagePlus className="w-3.5 h-3.5 text-teal-400" />
                <span>+ Image / Sign</span>
              </button>

              <div className="h-5 w-px bg-slate-700 mx-0.5 hidden sm:block" />

              <button
                type="button"
                onClick={handleUndo}
                disabled={undoStack.length === 0}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition-colors"
                title="Undo (Ctrl+Z)"
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={handleRedo}
                disabled={redoStack.length === 0}
                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition-colors"
                title="Redo (Ctrl+Y)"
              >
                <Redo2 className="w-3.5 h-3.5" />
              </button>

              {totalEditsCount > 0 && (
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                  {totalEditsCount} {totalEditsCount === 1 ? 'edit' : 'edits'}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {totalEditsCount > 0 && onResetAll && (
                <button
                  type="button"
                  onClick={onResetAll}
                  className="px-2.5 py-1.5 bg-slate-800 hover:bg-rose-950 text-amber-300 hover:text-rose-300 border border-slate-700 rounded-xl text-xs font-semibold flex items-center gap-1 cursor-pointer transition-colors"
                  title="Reset uploaded PDF back to original untouched file"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset</span>
                </button>
              )}
              {onSaveContent && (
                <button
                  type="button"
                  onClick={() => {
                    setFocusedTextId(null);
                    setSelected(null);
                    onSaveContent();
                  }}
                  className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-black flex items-center gap-1.5 shadow-md ring-1 ring-emerald-400/50 cursor-pointer active:scale-95 transition-all"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Save Content</span>
                </button>
              )}
              {onCancelEdit && (
                <button
                  type="button"
                  onClick={onCancelEdit}
                  className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-semibold flex items-center gap-1 cursor-pointer transition-colors"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Cancel</span>
                </button>
              )}
            </div>
          </div>

          {/* Row 2: Contextual Formatting Bar for Selected Element OR Helpful Mode Hint */}
          {selectedTextBlock ? (
            <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-800 text-xs">
              <select
                value={selectedTextBlock.fontFamily}
                onChange={(e) => {
                  const chosen = fontOptions.find((o) => o.value === e.target.value);
                  updateTextBlock(
                    selectedTextBlock.id,
                    {
                      fontFamily: e.target.value,
                      fontLabel: chosen ? chosen.label.replace(/\s*\(PDF\)$/, '') : selectedTextBlock.fontLabel,
                      isModified: true,
                    },
                    true
                  );
                }}
                className="bg-slate-800 text-white border border-slate-700 rounded-lg px-2 py-1 text-[11px] font-semibold focus:outline-none focus:border-amber-400 max-w-[160px]"
                title="Font Family (auto-matched to uploaded PDF)"
              >
                {fontOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>

              {/* Font Size - / Value / + (preserves exact PDF decimal size) */}
              <div className="flex items-center bg-slate-800 border border-slate-700 rounded-lg overflow-hidden">
                <button
                  type="button"
                  onClick={() =>
                    updateTextBlock(
                      selectedTextBlock.id,
                      {
                        fontSize: Math.max(5, Number((selectedTextBlock.fontSize - 0.5).toFixed(2))),
                        isModified: true,
                      },
                      true
                    )
                  }
                  className="px-1.5 py-1 text-slate-300 hover:bg-slate-700 hover:text-white cursor-pointer"
                  title="Decrease Font Size (-0.5px)"
                >
                  <Minus className="w-3 h-3" />
                </button>
                <span
                  className="px-2 text-[11px] font-mono font-bold text-white min-w-[40px] text-center"
                  title="Exact font size in px (locked to original PDF size unless adjusted)"
                >
                  {formatFontSizeLabel(selectedTextBlock.fontSize)}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    updateTextBlock(
                      selectedTextBlock.id,
                      {
                        fontSize: Math.min(120, Number((selectedTextBlock.fontSize + 0.5).toFixed(2))),
                        isModified: true,
                      },
                      true
                    )
                  }
                  className="px-1.5 py-1 text-slate-300 hover:bg-slate-700 hover:text-white cursor-pointer"
                  title="Increase Font Size (+0.5px)"
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>

              {/* Bold / Italic / Underline */}
              <div className="flex items-center bg-slate-800 border border-slate-700 rounded-lg p-0.5 gap-0.5">
                <button
                  type="button"
                  onClick={() =>
                    updateTextBlock(
                      selectedTextBlock.id,
                      {
                        fontWeight: isBoldWeight(selectedTextBlock.fontWeight) ? '400' : '700',
                        isModified: true,
                      },
                      true
                    )
                  }
                  className={`p-1 rounded cursor-pointer ${
                    isBoldWeight(selectedTextBlock.fontWeight)
                      ? 'bg-amber-500 text-slate-950'
                      : 'text-slate-300 hover:bg-slate-700'
                  }`}
                  title={`Bold (Weight: ${selectedTextBlock.fontWeight})`}
                >
                  <Bold className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    updateTextBlock(
                      selectedTextBlock.id,
                      {
                        fontStyle: selectedTextBlock.fontStyle === 'italic' ? 'normal' : 'italic',
                        isModified: true,
                      },
                      true
                    )
                  }
                  className={`p-1 rounded cursor-pointer ${
                    selectedTextBlock.fontStyle === 'italic'
                      ? 'bg-amber-500 text-slate-950'
                      : 'text-slate-300 hover:bg-slate-700'
                  }`}
                  title="Italic"
                >
                  <Italic className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    updateTextBlock(
                      selectedTextBlock.id,
                      {
                        textDecoration:
                          selectedTextBlock.textDecoration === 'underline' ? 'none' : 'underline',
                        isModified: true,
                      },
                      true
                    )
                  }
                  className={`p-1 rounded cursor-pointer ${
                    selectedTextBlock.textDecoration === 'underline'
                      ? 'bg-amber-500 text-slate-950'
                      : 'text-slate-300 hover:bg-slate-700'
                  }`}
                  title="Underline"
                >
                  <Underline className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Text Alignment */}
              <div className="flex items-center bg-slate-800 border border-slate-700 rounded-lg p-0.5 gap-0.5">
                {(['left', 'center', 'right'] as const).map((align) => {
                  const Icon =
                    align === 'left' ? AlignLeft : align === 'center' ? AlignCenter : AlignRight;
                  return (
                    <button
                      key={align}
                      type="button"
                      onClick={() =>
                        updateTextBlock(
                          selectedTextBlock.id,
                          { textAlign: align, isModified: true },
                          true
                        )
                      }
                      className={`p-1 rounded cursor-pointer ${
                        selectedTextBlock.textAlign === align
                          ? 'bg-amber-500 text-slate-950'
                          : 'text-slate-300 hover:bg-slate-700'
                      }`}
                      title={`Align ${align}`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                    </button>
                  );
                })}
              </div>

              {/* Text Color */}
              <label
                className="flex items-center gap-1 bg-slate-800 border border-slate-700 rounded-lg px-2 py-1 text-[11px] text-slate-300 cursor-pointer"
                title="Text Color"
              >
                <span>Text</span>
                <input
                  type="color"
                  value={selectedTextBlock.color || '#000000'}
                  onChange={(e) =>
                    updateTextBlock(
                      selectedTextBlock.id,
                      { color: e.target.value, isModified: true },
                      true
                    )
                  }
                  className="w-4 h-4 rounded border-0 bg-transparent cursor-pointer p-0"
                />
              </label>

              {/* Background / Mask Color */}
              <label
                className="flex items-center gap-1 bg-slate-800 border border-slate-700 rounded-lg px-2 py-1 text-[11px] text-slate-300 cursor-pointer"
                title="Background / Mask Fill Color"
              >
                <span>Fill</span>
                <input
                  type="color"
                  value={
                    selectedTextBlock.bgColor && selectedTextBlock.bgColor !== 'transparent'
                      ? selectedTextBlock.bgColor
                      : '#ffffff'
                  }
                  onChange={(e) =>
                    updateTextBlock(
                      selectedTextBlock.id,
                      { bgColor: e.target.value, isModified: true },
                      true
                    )
                  }
                  className="w-4 h-4 rounded border-0 bg-transparent cursor-pointer p-0"
                />
              </label>

              {selectedTextBlock.source === 'added' && (
                <button
                  type="button"
                  onClick={() =>
                    updateTextBlock(
                      selectedTextBlock.id,
                      {
                        bgColor:
                          selectedTextBlock.bgColor === 'transparent' ? '#ffffff' : 'transparent',
                        isModified: true,
                      },
                      true
                    )
                  }
                  className={`px-2 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer ${
                    selectedTextBlock.bgColor === 'transparent'
                      ? 'bg-slate-800 text-slate-300 border-slate-700'
                      : 'bg-white text-slate-900 border-slate-300'
                  }`}
                  title="Toggle Transparent vs Solid Background"
                >
                  {selectedTextBlock.bgColor === 'transparent' ? 'No Fill' : 'Solid Fill'}
                </button>
              )}

              <div className="flex items-center gap-1 ml-auto">
                {selectedTextBlock.source === 'native' &&
                  ((selectedTextBlock.origFontSize !== undefined &&
                    selectedTextBlock.fontSize !== selectedTextBlock.origFontSize) ||
                    (selectedTextBlock.origFontFamily !== undefined &&
                      selectedTextBlock.fontFamily !== selectedTextBlock.origFontFamily) ||
                    (selectedTextBlock.origFontWeight !== undefined &&
                      selectedTextBlock.fontWeight !== selectedTextBlock.origFontWeight)) && (
                    <button
                      type="button"
                      onClick={() => handleMatchOriginalTypography(selectedTextBlock.id)}
                      className="px-2 py-1 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/40 text-emerald-300 border border-emerald-500/40 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                      title="Keep edited text but snap font & size back to original PDF style"
                    >
                      <Sparkles className="w-3 h-3" />
                      <span>Match PDF Font</span>
                    </button>
                  )}
                {selectedTextBlock.source === 'native' &&
                  (selectedTextBlock.isModified || selectedTextBlock.isDeleted) && (
                    <button
                      type="button"
                      onClick={() => handleRestoreNativeBlock(selectedTextBlock.id)}
                      className="px-2 py-1 rounded-lg bg-sky-600/20 hover:bg-sky-600/40 text-sky-300 border border-sky-500/40 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                      title="Restore this text back to original PDF"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Restore</span>
                    </button>
                  )}
                <button
                  type="button"
                  onClick={handleDeleteSelected}
                  className="px-2 py-1 rounded-lg bg-rose-600/20 hover:bg-rose-600/40 text-rose-300 border border-rose-500/40 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                  title={
                    selectedTextBlock.source === 'native'
                      ? 'Erase this text from the PDF'
                      : 'Delete this text box'
                  }
                >
                  <Trash2 className="w-3 h-3" />
                  <span>{selectedTextBlock.source === 'native' ? 'Erase' : 'Delete'}</span>
                </button>
              </div>
            </div>
          ) : selectedWhiteout ? (
            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-800 text-xs">
              <span className="text-[11px] font-bold text-slate-300 flex items-center gap-1">
                <Square className="w-3.5 h-3.5 text-rose-400" />
                Whiteout Cover Box Selected:
              </span>
              <label className="flex items-center gap-1.5 bg-slate-800 border border-slate-700 rounded-lg px-2 py-1 text-[11px] text-slate-300 cursor-pointer">
                <span>Fill Color</span>
                <input
                  type="color"
                  value={selectedWhiteout.color || '#ffffff'}
                  onChange={(e) => {
                    pushUndo(editorStateRef.current);
                    onChangeEditorState({
                      ...editorStateRef.current,
                      whiteoutBoxes: editorStateRef.current.whiteoutBoxes.map((w) =>
                        w.id === selectedWhiteout.id ? { ...w, color: e.target.value } : w
                      ),
                    });
                  }}
                  className="w-4 h-4 rounded border-0 bg-transparent cursor-pointer p-0"
                />
              </label>
              <button
                type="button"
                onClick={handleDeleteSelected}
                className="ml-auto px-2.5 py-1 rounded-lg bg-rose-600/20 hover:bg-rose-600/40 text-rose-300 border border-rose-500/40 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                <span>Delete Box</span>
              </button>
            </div>
          ) : selectedImage ? (
            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-800 text-xs">
              <span className="text-[11px] font-bold text-slate-300 truncate max-w-[260px]">
                Image Selected: {selectedImage.name} (drag to move, corner handle to resize)
              </span>
              <button
                type="button"
                onClick={handleDeleteSelected}
                className="ml-auto px-2.5 py-1 rounded-lg bg-rose-600/20 hover:bg-rose-600/40 text-rose-300 border border-rose-500/40 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                <span>Delete Image</span>
              </button>
            </div>
          ) : (
            <div className="pt-1.5 border-t border-slate-800/80 text-[11px] text-amber-100/90 flex items-center gap-2">
              <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              {tool === 'addText' ? (
                <span>
                  <strong className="text-sky-300">Add Text Mode:</strong> Click anywhere on a PDF page below to drop a new editable text box.
                </span>
              ) : tool === 'whiteout' ? (
                <span>
                  <strong className="text-rose-300">Whiteout Mode:</strong> Click and drag (or click once) on any PDF page to cover existing content.
                </span>
              ) : hasAnyNativeText ? (
                <span>
                  Click any text on the PDF below to edit it directly in place, or use <strong>+ Add Text</strong>, <strong>Whiteout</strong>, and <strong>+ Image / Sign</strong>. Click <strong>Save Content</strong> when done, then <strong>Download PDF</strong>.
                </span>
              ) : (
                <span>
                  This PDF appears to be scanned/image-based. Use <strong>Whiteout</strong> to cover old text and <strong>+ Add Text</strong> to type new text over it.
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* SCALED MULTI-PAGE PDF CANVAS CONTAINER */}
      <div
        className="pdf-scaled-viewport-wrapper relative flex flex-col items-center"
        style={{
          width: scale !== 1 ? `${scaledWidth}px` : `${maxDisplayWidth}px`,
          height: scale !== 1 ? `${totalScaledHeight}px` : undefined,
          minHeight: scale !== 1 ? `${totalScaledHeight}px` : undefined,
          margin: '0 auto',
          position: 'relative',
        }}
      >
        <div
          id="quotation-print-container"
          className="flex flex-col items-center gap-7 py-4"
          style={{
            width: maxDisplayWidth,
            margin: '0 auto',
            transform: scale !== 1 ? `scale(${scale})` : undefined,
            transformOrigin: 'top left',
            position: scale !== 1 ? 'absolute' : 'relative',
            left: 0,
            top: 0,
            transition: 'transform 0.15s ease-out',
          }}
        >
          {pagesToRender.map((page) => {
            const pageBlocks = editorState.textBlocks.filter((b) => b.page === page.pageNumber);
            const pageWhiteouts = editorState.whiteoutBoxes.filter(
              (w) => w.page === page.pageNumber
            );
            const pageImages = editorState.imageOverlays.filter(
              (im) => im.page === page.pageNumber
            );

            const pageCursorClass =
              isEditing && (tool === 'addText' || tool === 'whiteout')
                ? 'cursor-crosshair'
                : 'cursor-default';

            return (
              <div
                key={page.pageNumber}
                id={`quotation-page-${page.pageNumber}`}
                onPointerDown={(e) => handlePagePointerDown(e, page)}
                className={`proposal-page bg-white shadow-2xl relative select-none ${pageCursorClass} ${
                  isEditing ? 'ring-2 ring-amber-400/50' : ''
                }`}
                style={{
                  width: `${page.displayWidth}px`,
                  height: `${page.displayHeight}px`,
                  minHeight: `${page.displayHeight}px`,
                  maxHeight: `${page.displayHeight}px`,
                  boxSizing: 'border-box',
                  position: 'relative',
                  overflow: 'hidden',
                  margin: '0 auto',
                  borderRadius: isEditing ? '4px' : '8px',
                }}
              >
                {/* 1. Original Uploaded PDF Page Image Layer */}
                <img
                  src={page.imageDataUrl}
                  alt={`Uploaded PDF Page ${page.pageNumber}`}
                  draggable={false}
                  className="w-full h-full object-fill pointer-events-none select-none block"
                />

                {/* 2. Whiteout / Cover Boxes */}
                {pageWhiteouts.map((box) => {
                  const isSel = isEditing && selected?.kind === 'whiteout' && selected.id === box.id;
                  return (
                    <div
                      key={box.id}
                      onPointerDown={(e) => {
                        if (!isEditing) return;
                        e.stopPropagation();
                        setSelected({ kind: 'whiteout', id: box.id });
                        setFocusedTextId(null);
                        startPointerDrag(e, page, 'move', { kind: 'whiteout', id: box.id });
                      }}
                      style={{
                        position: 'absolute',
                        left: `${box.xPercent}%`,
                        top: `${box.yPercent}%`,
                        width: `${box.widthPercent}%`,
                        height: `${box.heightPercent}%`,
                        backgroundColor: box.color || '#ffffff',
                        zIndex: isSel ? 28 : 15,
                      }}
                      className={
                        isEditing
                          ? isSel
                            ? 'ring-2 ring-rose-500 cursor-move'
                            : 'ring-1 ring-dashed ring-rose-400/70 hover:ring-rose-500 cursor-move'
                          : ''
                      }
                    >
                      {isSel && (
                        <div
                          onPointerDown={(e) =>
                            startPointerDrag(e, page, 'resize', { kind: 'whiteout', id: box.id })
                          }
                          className="no-print absolute -right-1.5 -bottom-1.5 w-3.5 h-3.5 bg-rose-500 border-2 border-white rounded-sm cursor-nwse-resize shadow"
                          title="Drag to resize"
                        />
                      )}
                    </div>
                  );
                })}

                {/* Active Whiteout Rubber-band Preview */}
                {isEditing && whiteoutDraft && whiteoutDraft.page === page.pageNumber && (
                  <div
                    className="pointer-events-none absolute border-2 border-dashed border-rose-500 bg-white/80"
                    style={{
                      left: `${Math.min(whiteoutDraft.startX, whiteoutDraft.curX)}%`,
                      top: `${Math.min(whiteoutDraft.startY, whiteoutDraft.curY)}%`,
                      width: `${Math.abs(whiteoutDraft.curX - whiteoutDraft.startX)}%`,
                      height: `${Math.abs(whiteoutDraft.curY - whiteoutDraft.startY)}%`,
                      zIndex: 40,
                    }}
                  />
                )}

                {/* 3. Original-Text Seamless Masks for Modified, Deleted, or Actively-Focused Native Blocks */}
                {pageBlocks.map((block) => {
                  const isFocused = isEditing && focusedTextId === block.id;
                  const needsMask =
                    block.source === 'native' &&
                    (block.isModified || block.isDeleted || isFocused);
                  if (!needsMask) return null;

                  return (
                    <div
                      key={`mask_${block.id}`}
                      onClick={(e) => {
                        if (!isEditing) return;
                        if (block.isDeleted) {
                          e.stopPropagation();
                          setSelected({ kind: 'text', id: block.id });
                          setFocusedTextId(null);
                        }
                      }}
                      title={
                        isEditing && block.isDeleted
                          ? 'Erased text — click to select or restore'
                          : undefined
                      }
                      style={{
                        position: 'absolute',
                        left: `${block.origXPercent}%`,
                        top: `${block.origYPercent}%`,
                        width: `${block.origWidthPercent}%`,
                        height: `${block.origHeightPercent}%`,
                        backgroundColor:
                          block.bgColor && block.bgColor !== 'transparent'
                            ? block.bgColor
                            : '#ffffff',
                        zIndex: 18,
                      }}
                      className={
                        isEditing && block.isDeleted
                          ? selected?.kind === 'text' && selected.id === block.id
                            ? 'ring-2 ring-rose-500 cursor-pointer'
                            : 'outline outline-1 outline-dashed outline-rose-400/70 cursor-pointer'
                          : 'pointer-events-none'
                      }
                    />
                  );
                })}

                {/* 4. Interactive / Rendered Text Blocks */}
                {pageBlocks.map((block) => {
                  if (block.isDeleted) return null;

                  const isSel = isEditing && selected?.kind === 'text' && selected.id === block.id;
                  const isFocused = isEditing && focusedTextId === block.id;
                  const showRenderedText =
                    block.source === 'added' || block.isModified || isFocused;

                  // In View Mode, untouched native blocks render nothing (original crisp PDF shows untouched)
                  if (!isEditing && !showRenderedText) return null;

                  const textStyle: React.CSSProperties = {
                    fontSize: `${block.fontSize}px`,
                    fontFamily: block.fontFamily || 'Arial, Helvetica, sans-serif',
                    fontWeight: block.fontWeight || '400',
                    fontStyle: block.fontStyle,
                    textDecoration: block.textDecoration,
                    textAlign: block.textAlign,
                    color: block.color || '#000000',
                    lineHeight: 1.15,
                    letterSpacing:
                      block.letterSpacing && Math.abs(block.letterSpacing) >= 0.05
                        ? `${block.letterSpacing}px`
                        : 'normal',
                  };

                  const shouldPaintBoxBg =
                    block.source === 'added' &&
                    block.bgColor &&
                    block.bgColor !== 'transparent';

                  return (
                    <div
                      key={block.id}
                      onClick={(e) => {
                        if (!isEditing || tool !== 'select') return;
                        e.stopPropagation();
                        setSelected({ kind: 'text', id: block.id });
                        setFocusedTextId(block.id);
                      }}
                      style={{
                        position: 'absolute',
                        left: `${block.xPercent}%`,
                        top: `${block.yPercent}%`,
                        width: `${block.widthPercent}%`,
                        minHeight: `${block.heightPercent}%`,
                        zIndex: isFocused ? 35 : isSel ? 30 : showRenderedText ? 22 : 20,
                        backgroundColor: shouldPaintBoxBg ? block.bgColor : 'transparent',
                        padding: shouldPaintBoxBg ? '2px 3px' : '0',
                      }}
                      className={
                        isEditing
                          ? isSel || isFocused
                            ? 'ring-2 ring-sky-500 rounded-[2px] cursor-text'
                            : block.isModified || block.source === 'added'
                            ? 'outline outline-1 outline-dashed outline-emerald-500/80 hover:outline-sky-500 hover:bg-sky-500/10 rounded-[2px] cursor-text'
                            : tool === 'select'
                            ? 'hover:outline hover:outline-1 hover:outline-dashed hover:outline-sky-500/90 hover:bg-sky-400/10 rounded-[2px] cursor-text'
                            : 'pointer-events-none'
                          : 'pointer-events-none'
                      }
                    >
                      {/* Drag Handle pill when selected in Edit Mode */}
                      {isSel && (
                        <div
                          onPointerDown={(e) =>
                            startPointerDrag(e, page, 'move', { kind: 'text', id: block.id })
                          }
                          className={`no-print absolute left-0 flex items-center gap-0.5 px-1.5 py-0.5 bg-sky-600 text-white text-[9px] font-bold cursor-move shadow-sm whitespace-nowrap select-none ${
                            block.yPercent < 3.5 ? '-bottom-5 rounded-b' : '-top-5 rounded-t'
                          }`}
                          title="Drag to move text box"
                        >
                          <Move className="w-2.5 h-2.5" />
                          <span>Move</span>
                        </div>
                      )}

                      {/* Inline Editable Textarea when focused, otherwise crisp static text */}
                      {isFocused ? (
                        <textarea
                          autoFocus
                          spellCheck={false}
                          value={block.text}
                          onFocus={(e) => {
                            historyCapturedForFocusRef.current = null;
                            const len = e.currentTarget.value.length;
                            e.currentTarget.setSelectionRange(len, len);
                          }}
                          onBlur={() => {
                            historyCapturedForFocusRef.current = null;
                            if (block.source === 'added' && !block.text.trim()) {
                              // Keep box selectable if user wants to type or delete
                            }
                          }}
                          onChange={(e) => handleTextValueChange(block, e.target.value, page)}
                          rows={Math.max(1, block.text.split('\n').length)}
                          style={{
                            ...textStyle,
                            width: '100%',
                            height: '100%',
                            minHeight: `${Math.max(block.fontSize * 1.25, 16)}px`,
                            background: 'transparent',
                            border: 'none',
                            outline: 'none',
                            padding: 0,
                            margin: 0,
                            resize: 'none',
                            overflow: 'hidden',
                            display: 'block',
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-word',
                          }}
                        />
                      ) : showRenderedText ? (
                        <div
                          style={{
                            ...textStyle,
                            width: '100%',
                            whiteSpace: 'pre-wrap',
                            wordBreak: 'break-word',
                          }}
                        >
                          {block.text}
                        </div>
                      ) : null}

                      {/* Resize Handle (bottom-right) when selected */}
                      {isSel && (
                        <div
                          onPointerDown={(e) =>
                            startPointerDrag(e, page, 'resize', { kind: 'text', id: block.id })
                          }
                          className="no-print absolute -right-1.5 -bottom-1.5 w-3 h-3 bg-sky-500 border-2 border-white rounded-sm cursor-nwse-resize shadow"
                          title="Drag to resize text box width/height"
                        />
                      )}
                    </div>
                  );
                })}

                {/* 5. Placed Images / Signatures / Stamps */}
                {pageImages.map((overlay) => {
                  const isSel =
                    isEditing && selected?.kind === 'image' && selected.id === overlay.id;
                  return (
                    <div
                      key={overlay.id}
                      onPointerDown={(e) => {
                        if (!isEditing) return;
                        e.stopPropagation();
                        setSelected({ kind: 'image', id: overlay.id });
                        setFocusedTextId(null);
                        startPointerDrag(e, page, 'move', { kind: 'image', id: overlay.id });
                      }}
                      style={{
                        position: 'absolute',
                        left: `${overlay.xPercent}%`,
                        top: `${overlay.yPercent}%`,
                        width: `${overlay.widthPercent}%`,
                        height: `${overlay.heightPercent}%`,
                        zIndex: isSel ? 32 : 25,
                      }}
                      className={
                        isEditing
                          ? isSel
                            ? 'ring-2 ring-teal-500 cursor-move'
                            : 'ring-1 ring-dashed ring-teal-400/80 hover:ring-teal-500 cursor-move'
                          : 'pointer-events-none'
                      }
                    >
                      <img
                        src={overlay.dataUrl}
                        alt={overlay.name}
                        draggable={false}
                        className="w-full h-full object-fill block pointer-events-none select-none"
                      />
                      {isSel && (
                        <div
                          onPointerDown={(e) =>
                            startPointerDrag(e, page, 'resize', { kind: 'image', id: overlay.id })
                          }
                          className="no-print absolute -right-1.5 -bottom-1.5 w-3.5 h-3.5 bg-teal-500 border-2 border-white rounded-sm cursor-nwse-resize shadow"
                          title="Drag to resize image"
                        />
                      )}
                    </div>
                  );
                })}

                {/* Subtle Page Number Tag (non-printed) */}
                <div className="no-print absolute bottom-2 right-2.5 px-2 py-0.5 rounded-full bg-slate-900/65 text-white text-[10px] font-mono pointer-events-none">
                  Page {page.pageNumber} / {pages.length}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
