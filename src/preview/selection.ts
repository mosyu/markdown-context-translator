export interface ExtractedSelection {
  readonly selectedText: string;
  readonly formattedSelectedText?: string;
  readonly contextBlocks: readonly string[];
  readonly contextLineRanges: ReadonlyArray<{ readonly startLine: number; readonly endLine?: number }>;
  readonly anchorLine?: number;
  readonly anchorRect: {
    readonly top: number;
    readonly left: number;
    readonly bottom: number;
    readonly right: number;
    readonly width: number;
    readonly height: number;
  };
}

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const PROSE_BLOCK_SELECTOR = 'p, li, blockquote, td, th, h1, h2, h3, h4, h5, h6';
const EXCLUDED_SELECTOR = 'pre, .hljs, #md-context-translator-root, [data-md-translator-ui="true"]';

function isBoldElement(el: Element): boolean {
  const tag = el.tagName.toUpperCase();
  if (tag === 'STRONG' || tag === 'B') {
    return true;
  }
  const style = el.getAttribute('style') ?? '';
  return /font-weight\s*:\s*(bold|[6-9]00)/i.test(style);
}

function isUnderlineElement(el: Element): boolean {
  const tag = el.tagName.toUpperCase();
  if (tag === 'U' || tag === 'INS') {
    return true;
  }
  const style = el.getAttribute('style') ?? '';
  return /text-decoration(?:-line)?\s*:[^;]*underline/i.test(style);
}

function hasAncestorStyle(node: Node | null, predicate: (el: Element) => boolean): boolean {
  let current: Element | null =
    node?.nodeType === ELEMENT_NODE ? (node as Element) : node?.parentElement ?? null;
  while (current) {
    if (predicate(current)) {
      return true;
    }
    current = current.parentElement;
  }
  return false;
}

function serializeFormattedNode(node: Node): string {
  if (node.nodeType === TEXT_NODE) {
    return node.textContent ?? '';
  }
  if (node.nodeType !== ELEMENT_NODE && node.nodeType !== 11) {
    return '';
  }
  let inner = '';
  for (const child of Array.from(node.childNodes)) {
    inner += serializeFormattedNode(child);
  }
  if (node.nodeType === ELEMENT_NODE) {
    const el = node as Element;
    if (!inner.trim()) {
      return inner;
    }
    const leadMatch = inner.match(/^\s*/);
    const trailMatch = inner.match(/\s*$/);
    const lead = leadMatch ? leadMatch[0] : '';
    const trail = trailMatch ? trailMatch[0] : '';
    const core = inner.slice(lead.length, inner.length - trail.length);
    let wrapped = core;
    if (isUnderlineElement(el) && !wrapped.startsWith('<u>')) {
      wrapped = `<u>${wrapped}</u>`;
    }
    if (isBoldElement(el) && !wrapped.startsWith('**')) {
      wrapped = `**${wrapped}**`;
    }
    return `${lead}${wrapped}${trail}`;
  }
  return inner;
}

function extractFormattedSelection(range: Range, plainText: string): string | undefined {
  let formatted = normalizeWhitespace(serializeFormattedNode(range.cloneContents()));
  if (!formatted) {
    return undefined;
  }
  const ancestor = range.commonAncestorContainer;
  if (hasAncestorStyle(ancestor, isUnderlineElement) && !formatted.includes('<u>')) {
    formatted = `<u>${formatted}</u>`;
  }
  if (hasAncestorStyle(ancestor, isBoldElement) && !formatted.includes('**')) {
    formatted = `**${formatted}**`;
  }
  return formatted !== plainText ? formatted : undefined;
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function isInsideExcluded(node: Node | null): boolean {
  if (!node) {
    return false;
  }
  const element = node.nodeType === ELEMENT_NODE ? (node as Element) : node.parentElement;
  return Boolean(element?.closest(EXCLUDED_SELECTOR));
}

function findContainingProseBlock(node: Node | null): HTMLElement | null {
  if (!node) {
    return null;
  }
  const element = node.nodeType === ELEMENT_NODE ? (node as Element) : node.parentElement;
  if (!element || element.closest(EXCLUDED_SELECTOR)) {
    return null;
  }

  const candidate = element.closest(PROSE_BLOCK_SELECTOR) as HTMLElement | null;
  if (!candidate || candidate.closest(EXCLUDED_SELECTOR)) {
    return null;
  }

  // If a blockquote directly wraps <p> elements, prefer the inner <p> when available.
  if (candidate.tagName === 'BLOCKQUOTE') {
    const innerParagraph = element.closest('p, li') as HTMLElement | null;
    if (innerParagraph && candidate.contains(innerParagraph)) {
      return innerParagraph;
    }
  }

  return candidate;
}

function extractBlockText(block: HTMLElement): string {
  // For list items that contain nested sublists, capture only the item's own text without nested lists
  // unless the selection itself spans nested list items (which will be collected separately).
  const clone = block.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('pre, .hljs, #md-context-translator-root, [data-md-translator-ui="true"]').forEach((el) => {
    el.remove();
  });
  if (block.tagName === 'LI') {
    clone.querySelectorAll(':scope > ul, :scope > ol').forEach((el) => el.remove());
  }
  return normalizeWhitespace(clone.textContent ?? '');
}

function getDataLine(element: Element | null): number | undefined {
  let current: Element | null = element;
  while (current) {
    const raw = current.getAttribute('data-line');
    if (raw !== null && /^\d+$/.test(raw)) {
      return Number.parseInt(raw, 10);
    }
    current = current.parentElement;
  }
  return undefined;
}

function collectTouchedProseBlocks(range: Range, doc: Document): HTMLElement[] {
  const blocks: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();

  const addBlock = (block: HTMLElement | null) => {
    if (!block || seen.has(block)) {
      return;
    }
    if (block.closest(EXCLUDED_SELECTOR)) {
      return;
    }
    seen.add(block);
    blocks.push(block);
  };

  const startBlock = findContainingProseBlock(range.startContainer);
  const endBlock = findContainingProseBlock(range.endContainer);

  if (startBlock && startBlock === endBlock) {
    addBlock(startBlock);
    return blocks;
  }

  const root =
    (range.commonAncestorContainer.nodeType === ELEMENT_NODE
      ? (range.commonAncestorContainer as Element)
      : range.commonAncestorContainer.parentElement) ?? doc.body;

  const candidates = Array.from(root.querySelectorAll(PROSE_BLOCK_SELECTOR)) as HTMLElement[];
  for (const candidate of candidates) {
    if (candidate.closest(EXCLUDED_SELECTOR)) {
      continue;
    }
    if (typeof range.intersectsNode === 'function') {
      try {
        if (!range.intersectsNode(candidate)) {
          continue;
        }
      } catch {
        continue;
      }
    }
    // Skip outer container blocks (e.g. blockquote or li) if an inner matched block is already intersected
    const hasIntersectedChildBlock = candidates.some(
      (other) => other !== candidate && candidate.contains(other) && range.intersectsNode(other)
    );
    if (hasIntersectedChildBlock) {
      continue;
    }
    addBlock(candidate);
  }

  if (blocks.length === 0) {
    addBlock(startBlock);
    addBlock(endBlock);
  }

  return blocks;
}

function rangeTouchesExcludedCodeBlock(range: Range): boolean {
  if (isInsideExcluded(range.startContainer) || isInsideExcluded(range.endContainer)) {
    return true;
  }
  const root =
    range.commonAncestorContainer.nodeType === ELEMENT_NODE
      ? (range.commonAncestorContainer as Element)
      : range.commonAncestorContainer.parentElement;
  if (!root) {
    return false;
  }
  const codeBlocks = Array.from(root.querySelectorAll('pre, .hljs'));
  return codeBlocks.some((block) => {
    try {
      return range.intersectsNode(block);
    } catch {
      return false;
    }
  });
}

export function extractSelectionFromWindow(
  win: Window,
  pointer?: { readonly clientX: number; readonly clientY: number }
): ExtractedSelection | undefined {
  const selection = win.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return undefined;
  }

  const range = selection.getRangeAt(0);
  if (rangeTouchesExcludedCodeBlock(range)) {
    return undefined;
  }

  const selectedText = normalizeWhitespace(selection.toString());
  if (!selectedText) {
    return undefined;
  }

  const blocks = collectTouchedProseBlocks(range, win.document);
  if (blocks.length === 0) {
    return undefined;
  }

  const contextBlocks: string[] = [];
  const contextLineRanges: Array<{ startLine: number; endLine?: number }> = [];

  for (const block of blocks) {
    const text = extractBlockText(block);
    if (text) {
      contextBlocks.push(text);
    }
    const line = getDataLine(block);
    if (line !== undefined) {
      contextLineRanges.push({ startLine: line });
    }
  }

  if (contextBlocks.length === 0) {
    return undefined;
  }

  const rects = typeof range.getClientRects === 'function'
    ? Array.from(range.getClientRects()).filter((r) => r.width > 0 || r.height > 0)
    : [];

  let rect = rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect();
  if (pointer && rects.length > 1) {
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const candidate of rects) {
      const clampedX = Math.max(candidate.left, Math.min(pointer.clientX, candidate.right));
      const clampedY = Math.max(candidate.top, Math.min(pointer.clientY, candidate.bottom));
      const dx = pointer.clientX - clampedX;
      const dy = pointer.clientY - clampedY;
      const dist = dx * dx + dy * dy;
      if (dist < bestDistance) {
        bestDistance = dist;
        rect = candidate;
      }
    }
  }

  const anchorLine = getDataLine(blocks[0]);
  const formattedSelectedText = extractFormattedSelection(range, selectedText);

  return {
    selectedText,
    formattedSelectedText,
    contextBlocks,
    contextLineRanges,
    anchorLine,
    anchorRect: {
      top: rect.top,
      left: rect.left,
      bottom: rect.bottom,
      right: rect.right,
      width: rect.width,
      height: rect.height,
    },
  };
}
