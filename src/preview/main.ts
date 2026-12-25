import {
  BRIDGE_STATE_ELEMENT_ID,
  EXTENSION_ID,
  PopupPlacement,
  PreviewBridgePayload,
  PreviewTranslationState,
  PreviewUiSettings,
  SelectionRequest,
  UI_ROOT_ID,
  buildDismissUri,
  buildTranslateUri,
  normalizePreviewUiSettings,
} from '../shared/contracts';
import { ExtractedSelection, extractSelectionFromWindow } from './selection';

declare global {
  interface Window {
    __mdContextTranslatorCleanup?: () => void;
    __mdContextTranslatorPreviewId?: string;
    __mdContextTranslatorPending?: {
      requestId: string;
      selectedText: string;
      anchorLine?: number;
      rect?: { top: number; left: number; bottom: number; right: number };
    };
  }
}

const PREVIEW_ANCHOR_STORAGE_KEY = 'mdContextTranslator.lastAnchor';

function getPreviewId(): string {
  if (!window.__mdContextTranslatorPreviewId) {
    window.__mdContextTranslatorPreviewId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `preview-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }
  return window.__mdContextTranslatorPreviewId;
}

function readBridgePayload(): PreviewBridgePayload | undefined {
  const el = document.getElementById(BRIDGE_STATE_ELEMENT_ID);
  let raw = el?.getAttribute('data-payload');
  if (!raw) {
    // VS Code's built-in preview stores initial rendered markdown inside this meta attribute
    // before index.js hydrates .markdown-body into document.body.
    const meta = document.getElementById('vscode-markdown-preview-data');
    const initialHtml = meta?.getAttribute('data-initial-md-content');
    if (initialHtml && initialHtml.includes(BRIDGE_STATE_ELEMENT_ID)) {
      try {
        const parsedDoc = new DOMParser().parseFromString(initialHtml, 'text/html');
        raw = parsedDoc.getElementById(BRIDGE_STATE_ELEMENT_ID)?.getAttribute('data-payload') ?? undefined;
      } catch {
        raw = undefined;
      }
    }
  }
  if (!raw) {
    return undefined;
  }
  try {
    return JSON.parse(raw) as PreviewBridgePayload;
  } catch {
    return undefined;
  }
}

function readFallbackDocumentUri(): string {
  const meta = document.getElementById('vscode-markdown-preview-data');
  const raw = meta?.getAttribute('data-settings');
  if (!raw) {
    return '';
  }
  try {
    const parsed = JSON.parse(raw) as { source?: string };
    return typeof parsed.source === 'string' ? parsed.source : '';
  } catch {
    return '';
  }
}

function saveAnchorPosition(
  requestId: string,
  anchorLine: number | undefined,
  rect: { top: number; left: number; bottom: number; right: number }
): void {
  try {
    sessionStorage.setItem(
      PREVIEW_ANCHOR_STORAGE_KEY,
      JSON.stringify({ requestId, anchorLine, rect })
    );
  } catch {
    // sessionStorage may be unavailable in restricted contexts
  }
}

function loadAnchorPosition(
  requestId: string
): { anchorLine?: number; rect?: { top: number; left: number; bottom: number; right: number } } | undefined {
  try {
    const raw = sessionStorage.getItem(PREVIEW_ANCHOR_STORAGE_KEY);
    if (!raw) {
      return undefined;
    }
    const parsed = JSON.parse(raw) as {
      requestId?: string;
      anchorLine?: number;
      rect?: { top: number; left: number; bottom: number; right: number };
    };
    if (parsed.requestId !== requestId) {
      return undefined;
    }
    return { anchorLine: parsed.anchorLine, rect: parsed.rect };
  } catch {
    return undefined;
  }
}

function clearAnchorPosition(): void {
  try {
    sessionStorage.removeItem(PREVIEW_ANCHOR_STORAGE_KEY);
  } catch {
    // ignore
  }
}

function resolveAnchorRect(
  anchorLine: number | undefined,
  savedRect?: { top: number; left: number; bottom: number; right: number }
): { top: number; left: number; bottom: number; right: number } {
  if (savedRect && savedRect.bottom > 0 && savedRect.top < window.innerHeight) {
    return savedRect;
  }
  if (typeof anchorLine === 'number') {
    const target = document.querySelector(`[data-line="${anchorLine}"]`);
    if (target) {
      const rect = target.getBoundingClientRect();
      if (rect.bottom > 0 && rect.top < window.innerHeight) {
        return {
          top: rect.top,
          left: rect.left,
          bottom: rect.bottom,
          right: rect.right,
        };
      }
    }
  }
  return {
    top: 24,
    left: Math.max(16, window.innerWidth - 360),
    bottom: 24,
    right: window.innerWidth - 16,
  };
}

function clampPosition(
  panel: HTMLElement,
  anchor: { top: number; left: number; bottom: number; right: number },
  placement: PopupPlacement
): void {
  const margin = 10;
  const panelRect = panel.getBoundingClientRect();
  const width = panelRect.width || 260;
  const height = panelRect.height || 80;

  let left = anchor.left;
  if (left + width > window.innerWidth - margin) {
    left = Math.max(margin, window.innerWidth - width - margin);
  }
  if (left < margin) {
    left = margin;
  }

  let top: number;
  if (placement === 'below') {
    const below = anchor.bottom + 8;
    if (below + height <= window.innerHeight - margin) {
      top = below;
    } else {
      const above = anchor.top - height - 8;
      top = above >= margin ? above : Math.max(margin, window.innerHeight - height - margin);
    }
  } else {
    const above = anchor.top - height - 8;
    if (above >= margin) {
      top = above;
    } else {
      const below = anchor.bottom + 8;
      top = below + height <= window.innerHeight - margin ? below : margin;
    }
  }

  panel.style.left = `${Math.round(left)}px`;
  panel.style.top = `${Math.round(top)}px`;
}

function renderFormattedTranslation(container: HTMLElement, text: string): void {
  const tokenRegex = /(\*\*([\s\S]+?)\*\*|<u>([\s\S]+?)<\/u>)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      container.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
    }
    if (match[2] !== undefined) {
      const strong = document.createElement('strong');
      renderFormattedTranslation(strong, match[2]);
      container.appendChild(strong);
    } else if (match[3] !== undefined) {
      const underline = document.createElement('u');
      renderFormattedTranslation(underline, match[3]);
      container.appendChild(underline);
    }
    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    container.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
}

function clampActionCirclePosition(
  button: HTMLElement,
  anchor: { top: number; left: number; bottom: number; right: number },
  pointer?: { clientX: number; clientY: number }
): void {
  const margin = 6;
  const rect = button.getBoundingClientRect();
  const width = rect.width || 18;
  const height = rect.height || 18;

  // Place tightly at the top-right corner of the selected text near mouse release
  const preferredRight =
    pointer && pointer.clientX >= anchor.left - 24 && pointer.clientX <= anchor.right + 24
      ? Math.max(pointer.clientX, Math.min(anchor.right, pointer.clientX + 16))
      : anchor.right;

  let left = preferredRight - 2;
  if (left + width > window.innerWidth - margin) {
    left = Math.max(margin, anchor.right - width);
  }
  if (left < margin) {
    left = margin;
  }

  let top = anchor.top - height * 0.6;
  if (top < margin) {
    top = Math.min(window.innerHeight - height - margin, anchor.bottom + 2);
  }
  if (top + height > window.innerHeight - margin) {
    top = Math.max(margin, window.innerHeight - height - margin);
  }

  button.style.left = `${Math.round(left)}px`;
  button.style.top = `${Math.round(top)}px`;
}

function init(): void {
  if (typeof window.__mdContextTranslatorCleanup === 'function') {
    window.__mdContextTranslatorCleanup();
  }

  let root = document.getElementById(UI_ROOT_ID);
  if (!root) {
    root = document.createElement('div');
    root.id = UI_ROOT_ID;
    root.setAttribute('data-md-translator-ui', 'true');
    document.body.appendChild(root);
  } else {
    root.replaceChildren();
  }

  let currentSelection: ExtractedSelection | undefined;
  let dismissedRequestId: string | undefined;
  let activePopupRequestId: string | undefined;

  const getUiSettings = (): PreviewUiSettings =>
    normalizePreviewUiSettings(readBridgePayload()?.settings);

  const ensureRootAttached = (): HTMLElement => {
    if (!root || !document.body.contains(root)) {
      root = document.createElement('div');
      root.id = UI_ROOT_ID;
      root.setAttribute('data-md-translator-ui', 'true');
      document.body.appendChild(root);
    }
    return root;
  };

  const clearActionButton = () => {
    const existing = ensureRootAttached().querySelector('.md-translator-action');
    existing?.remove();
  };

  const clearPopup = () => {
    const existing = ensureRootAttached().querySelector('.md-translator-popup');
    existing?.remove();
    activePopupRequestId = undefined;
  };

  const showPopup = (
    state: PreviewTranslationState,
    explicitRect?: { top: number; left: number; bottom: number; right: number }
  ) => {
    clearActionButton();
    const container = ensureRootAttached();
    container.querySelector('.md-translator-popup')?.remove();
    activePopupRequestId = state.requestId;

    const popup = document.createElement('div');
    popup.className = 'md-translator-popup';
    popup.setAttribute('role', 'dialog');
    popup.setAttribute('aria-label', 'Contextual Translation');
    popup.setAttribute('data-md-translator-ui', 'true');
    popup.setAttribute('data-status', state.status);
    popup.setAttribute('data-request-id', state.requestId);

    const header = document.createElement('div');
    header.className = 'md-translator-popup-header';

    const sourcePreview = document.createElement('span');
    sourcePreview.className = 'md-translator-source';
    sourcePreview.title = state.selectedText;
    sourcePreview.textContent =
      state.selectedText.length > 60
        ? `${state.selectedText.slice(0, 60)}…`
        : state.selectedText;

    const actions = document.createElement('div');
    actions.className = 'md-translator-popup-actions';

    if (state.status === 'complete' && state.translation) {
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'md-translator-icon-btn';
      copyBtn.textContent = 'Copy';
      copyBtn.addEventListener('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        try {
          await navigator.clipboard.writeText(state.translation ?? '');
          copyBtn.textContent = 'Copied';
          setTimeout(() => {
            copyBtn.textContent = 'Copy';
          }, 1200);
        } catch {
          copyBtn.textContent = 'Failed';
          setTimeout(() => {
            copyBtn.textContent = 'Copy';
          }, 1200);
        }
      });
      actions.appendChild(copyBtn);
    }

    const payloadForDismiss = readBridgePayload();
    const dismissDocUri = payloadForDismiss?.documentUri || readFallbackDocumentUri();
    const closeBtn = document.createElement('a');
    closeBtn.className = 'md-translator-icon-btn';
    closeBtn.setAttribute('role', 'button');
    closeBtn.setAttribute('aria-label', 'Close translation');
    closeBtn.textContent = '×';
    closeBtn.href = dismissDocUri
      ? buildDismissUri(
          payloadForDismiss?.uriScheme || 'vscode',
          payloadForDismiss?.extensionId || EXTENSION_ID,
          dismissDocUri,
          state.requestId
        )
      : '#';
    closeBtn.addEventListener('click', (event) => {
      if (!dismissDocUri) {
        event.preventDefault();
      }
      dismissedRequestId = state.requestId;
      window.__mdContextTranslatorPending = undefined;
      clearAnchorPosition();
      window.setTimeout(() => clearPopup(), 0);
    });
    actions.appendChild(closeBtn);

    header.appendChild(sourcePreview);
    header.appendChild(actions);
    popup.appendChild(header);

    const body = document.createElement('div');
    body.className = 'md-translator-body';
    if (state.status === 'loading') {
      body.classList.add('is-loading');
      body.textContent = 'Translating…';
    } else if (state.status === 'error') {
      body.classList.add('is-error');
      body.textContent = state.message || 'Unable to translate selection.';
    } else {
      renderFormattedTranslation(body, state.translation || '');
    }
    popup.appendChild(body);

    container.appendChild(popup);
    const saved = loadAnchorPosition(state.requestId);
    const anchorRect = resolveAnchorRect(state.anchorLine ?? saved?.anchorLine, explicitRect ?? saved?.rect);
    clampPosition(popup, anchorRect, getUiSettings().popupPlacement);
  };

  const showActionButton = (
    extracted: ExtractedSelection,
    pointer?: { clientX: number; clientY: number }
  ) => {
    const container = ensureRootAttached();
    clearActionButton();

    const payload = readBridgePayload();
    const docUri = payload?.documentUri || readFallbackDocumentUri();
    if (!docUri) {
      return;
    }

    const requestId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

    const request: SelectionRequest = {
      requestId,
      previewId: getPreviewId(),
      documentUri: docUri,
      documentVersion: payload?.documentVersion,
      selectedText: extracted.selectedText,
      formattedSelectedText: extracted.formattedSelectedText,
      contextBlocks: extracted.contextBlocks,
      contextLineRanges: extracted.contextLineRanges,
      anchorLine: extracted.anchorLine,
      targetLanguage: payload?.targetLanguage,
    };

    const href = buildTranslateUri(
      payload?.uriScheme || 'vscode',
      payload?.extensionId || EXTENSION_ID,
      request
    );

    const uiSettings = getUiSettings();
    const hitSize = Math.max(18, uiSettings.triggerDotSize + 10);
    const actionLink = document.createElement('a');
    actionLink.className = 'md-translator-action';
    actionLink.href = href;
    actionLink.style.width = `${hitSize}px`;
    actionLink.style.height = `${hitSize}px`;
    actionLink.setAttribute('role', 'button');
    actionLink.setAttribute('aria-label', 'Translate selection');
    actionLink.setAttribute('title', 'Translate selection');
    actionLink.setAttribute('data-md-translator-ui', 'true');

    const dot = document.createElement('span');
    dot.className = 'md-translator-action-dot';
    dot.style.width = `${uiSettings.triggerDotSize}px`;
    dot.style.height = `${uiSettings.triggerDotSize}px`;
    dot.setAttribute('aria-hidden', 'true');
    actionLink.appendChild(dot);

    actionLink.addEventListener('mousedown', (event) => {
      // Keep text selection intact without blocking webview focus
      event.preventDefault();
    });

    actionLink.addEventListener('click', () => {
      dismissedRequestId = undefined;
      saveAnchorPosition(requestId, extracted.anchorLine, extracted.anchorRect);
      window.__mdContextTranslatorPending = {
        requestId,
        selectedText: extracted.selectedText,
        anchorLine: extracted.anchorLine,
        rect: extracted.anchorRect,
      };
      // Defer DOM mutation so the native click on <a> bubbles to VS Code's webview link handler first
      window.setTimeout(() => {
        showPopup(
          {
            requestId,
            previewId: request.previewId,
            selectedText: extracted.selectedText,
            anchorLine: extracted.anchorLine,
            status: 'loading',
            updatedAt: Date.now(),
          },
          extracted.anchorRect
        );
      }, 0);
    });

    container.appendChild(actionLink);
    clampActionCirclePosition(actionLink, extracted.anchorRect, pointer);
  };

  const syncFromBridgeState = () => {
    const payload = readBridgePayload();
    const state = payload?.activeState;
    if (!state) {
      return;
    }
    if (dismissedRequestId === state.requestId) {
      return;
    }
    // Only ignore if a newer pending request exists in this preview
    const pending = window.__mdContextTranslatorPending;
    if (pending && pending.requestId !== state.requestId && state.updatedAt < Date.now() - 60_000) {
      return;
    }
    if (state.status !== 'loading') {
      window.__mdContextTranslatorPending = undefined;
    }
    showPopup(state);
  };

  const handleSelectionEnd = (event: Event) => {
    const target = event.target as Node | null;
    if (target) {
      const element = target.nodeType === Node.ELEMENT_NODE ? (target as Element) : target.parentElement;
      if (element?.closest(`#${UI_ROOT_ID}`)) {
        return;
      }
    }

    const pointer =
      event instanceof MouseEvent
        ? { clientX: event.clientX, clientY: event.clientY }
        : undefined;

    window.setTimeout(() => {
      const extracted = extractSelectionFromWindow(window, pointer);
      currentSelection = extracted;
      if (!extracted) {
        clearActionButton();
        return;
      }
      showActionButton(extracted, pointer);
    }, 10);
  };

  const handleMouseDown = (event: MouseEvent) => {
    const target = event.target as Element | null;
    if (target?.closest(`#${UI_ROOT_ID}`)) {
      return;
    }
    clearActionButton();
    if (activePopupRequestId && getUiSettings().closeOnOutsideClick) {
      dismissedRequestId = activePopupRequestId;
      window.__mdContextTranslatorPending = undefined;
      clearAnchorPosition();
      clearPopup();
    }
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      clearActionButton();
      if (activePopupRequestId) {
        dismissedRequestId = activePopupRequestId;
        clearPopup();
      }
    }
  };

  const handleUpdateContent = () => {
    syncFromBridgeState();
  };

  document.addEventListener('mouseup', handleSelectionEnd);
  document.addEventListener('keyup', handleSelectionEnd);
  document.addEventListener('mousedown', handleMouseDown);
  document.addEventListener('keydown', handleKeyDown);
  window.addEventListener('vscode.markdown.updateContent', handleUpdateContent);

  let hydratedObserver: MutationObserver | undefined;
  if (!document.getElementById(BRIDGE_STATE_ELEMENT_ID)) {
    hydratedObserver = new MutationObserver(() => {
      if (document.getElementById(BRIDGE_STATE_ELEMENT_ID)) {
        hydratedObserver?.disconnect();
        hydratedObserver = undefined;
        syncFromBridgeState();
      }
    });
    hydratedObserver.observe(document.body, { childList: true, subtree: true });
  }

  window.__mdContextTranslatorCleanup = () => {
    hydratedObserver?.disconnect();
    hydratedObserver = undefined;
    document.removeEventListener('mouseup', handleSelectionEnd);
    document.removeEventListener('keyup', handleSelectionEnd);
    document.removeEventListener('mousedown', handleMouseDown);
    document.removeEventListener('keydown', handleKeyDown);
    window.removeEventListener('vscode.markdown.updateContent', handleUpdateContent);
    currentSelection = undefined;
  };

  // Sync immediately on initial script load / refresh
  syncFromBridgeState();
  void currentSelection;
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}
