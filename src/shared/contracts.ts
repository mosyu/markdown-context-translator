export const EXTENSION_ID = 'local-dev.markdown-context-translator';
export const BRIDGE_STATE_ELEMENT_ID = 'md-context-translator-state';
export const UI_ROOT_ID = 'md-context-translator-root';

export const MAX_URI_PAYLOAD_CHARS = 6000;

export interface ContextLineRange {
  readonly startLine: number;
  readonly endLine?: number;
}

export interface SelectionRequest {
  readonly requestId: string;
  readonly previewId: string;
  readonly documentUri: string;
  readonly documentVersion?: number;
  readonly selectedText: string;
  readonly formattedSelectedText?: string;
  readonly contextBlocks: readonly string[];
  readonly contextLineRanges?: readonly ContextLineRange[];
  readonly anchorLine?: number;
  readonly targetLanguage?: string;
}

export type TranslationResult =
  | {
      readonly requestId: string;
      readonly status: 'complete';
      readonly translation: string;
      readonly modelName?: string;
    }
  | {
      readonly requestId: string;
      readonly status: 'error';
      readonly message: string;
    };

export interface PreviewTranslationState {
  readonly requestId: string;
  readonly previewId: string;
  readonly selectedText: string;
  readonly anchorLine?: number;
  readonly status: 'loading' | 'complete' | 'error';
  readonly translation?: string;
  readonly message?: string;
  readonly modelName?: string;
  readonly updatedAt: number;
}

export type PopupPlacement = 'above' | 'below';

export interface PreviewUiSettings {
  readonly closeOnOutsideClick: boolean;
  readonly triggerDotSize: number;
  readonly popupPlacement: PopupPlacement;
}

export const DEFAULT_PREVIEW_UI_SETTINGS: PreviewUiSettings = {
  closeOnOutsideClick: true,
  triggerDotSize: 7,
  popupPlacement: 'above',
};

export function normalizePreviewUiSettings(raw?: Partial<PreviewUiSettings>): PreviewUiSettings {
  const size =
    typeof raw?.triggerDotSize === 'number' && Number.isFinite(raw.triggerDotSize)
      ? Math.max(4, Math.min(18, Math.round(raw.triggerDotSize)))
      : DEFAULT_PREVIEW_UI_SETTINGS.triggerDotSize;
  const popupPlacement: PopupPlacement =
    raw?.popupPlacement === 'below' ? 'below' : 'above';
  const closeOnOutsideClick =
    typeof raw?.closeOnOutsideClick === 'boolean'
      ? raw.closeOnOutsideClick
      : DEFAULT_PREVIEW_UI_SETTINGS.closeOnOutsideClick;
  return {
    closeOnOutsideClick,
    triggerDotSize: size,
    popupPlacement,
  };
}

export interface PreviewBridgePayload {
  readonly extensionId: string;
  readonly uriScheme: string;
  readonly documentUri: string;
  readonly documentVersion: number;
  readonly targetLanguage: string;
  readonly settings: PreviewUiSettings;
  readonly activeState?: PreviewTranslationState;
}

export function encodeBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function decodeBase64Url(encoded: string): string {
  const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const padding = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + padding);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function buildTranslateUri(
  uriScheme: string,
  extensionId: string,
  request: SelectionRequest
): string {
  const serialized = JSON.stringify(request);
  const encoded = encodeBase64Url(serialized);
  if (encoded.length <= MAX_URI_PAYLOAD_CHARS) {
    return `${uriScheme}://${extensionId}/translate?p=${encoded}`;
  }
  // Fall back to sending selected text + line ranges so the host can read full paragraphs from the document
  const compact: SelectionRequest = {
    requestId: request.requestId,
    previewId: request.previewId,
    documentUri: request.documentUri,
    documentVersion: request.documentVersion,
    selectedText: request.selectedText,
    formattedSelectedText: request.formattedSelectedText,
    contextBlocks: [],
    contextLineRanges: request.contextLineRanges,
    anchorLine: request.anchorLine,
    targetLanguage: request.targetLanguage,
  };
  const compactEncoded = encodeBase64Url(JSON.stringify(compact));
  return `${uriScheme}://${extensionId}/translate?p=${compactEncoded}`;
}

export function buildDismissUri(
  uriScheme: string,
  extensionId: string,
  documentUri: string,
  requestId: string
): string {
  const encoded = encodeBase64Url(JSON.stringify({ documentUri, requestId }));
  return `${uriScheme}://${extensionId}/dismiss?p=${encoded}`;
}

export function parseSelectionRequestFromQuery(query: string): SelectionRequest | undefined {
  const params = new URLSearchParams(query);
  const raw = params.get('p');
  if (!raw || raw.length > MAX_URI_PAYLOAD_CHARS * 2) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(decodeBase64Url(raw)) as Partial<SelectionRequest>;
    if (
      typeof parsed.requestId !== 'string' ||
      !parsed.requestId ||
      typeof parsed.previewId !== 'string' ||
      !parsed.previewId ||
      typeof parsed.documentUri !== 'string' ||
      !parsed.documentUri ||
      typeof parsed.selectedText !== 'string' ||
      !parsed.selectedText.trim() ||
      !Array.isArray(parsed.contextBlocks)
    ) {
      return undefined;
    }
    const contextBlocks = parsed.contextBlocks.filter(
      (item): item is string => typeof item === 'string' && item.trim().length > 0
    );
    const contextLineRanges = Array.isArray(parsed.contextLineRanges)
      ? parsed.contextLineRanges.filter(
          (item): item is ContextLineRange =>
            typeof item === 'object' &&
            item !== null &&
            typeof item.startLine === 'number' &&
            Number.isInteger(item.startLine) &&
            item.startLine >= 0 &&
            (item.endLine === undefined ||
              (typeof item.endLine === 'number' &&
                Number.isInteger(item.endLine) &&
                item.endLine >= item.startLine))
        )
      : undefined;

    const result: SelectionRequest = {
      requestId: parsed.requestId,
      previewId: parsed.previewId,
      documentUri: parsed.documentUri,
      documentVersion: typeof parsed.documentVersion === 'number' ? parsed.documentVersion : undefined,
      selectedText: parsed.selectedText.trim(),
      ...(typeof parsed.formattedSelectedText === 'string' && parsed.formattedSelectedText.trim()
        ? { formattedSelectedText: parsed.formattedSelectedText.trim() }
        : {}),
      contextBlocks,
      contextLineRanges,
      anchorLine: typeof parsed.anchorLine === 'number' ? parsed.anchorLine : undefined,
      targetLanguage: typeof parsed.targetLanguage === 'string' ? parsed.targetLanguage : undefined,
    };
    return result;
  } catch {
    return undefined;
  }
}

export function parseDismissFromQuery(
  query: string
): { documentUri: string; requestId: string } | undefined {
  const params = new URLSearchParams(query);
  const raw = params.get('p');
  if (!raw || raw.length > 2048) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(decodeBase64Url(raw)) as {
      documentUri?: unknown;
      requestId?: unknown;
    };
    if (typeof parsed.documentUri !== 'string' || typeof parsed.requestId !== 'string') {
      return undefined;
    }
    return { documentUri: parsed.documentUri, requestId: parsed.requestId };
  } catch {
    return undefined;
  }
}
