import * as vscode from 'vscode';
import {
  BRIDGE_STATE_ELEMENT_ID,
  PreviewBridgePayload,
  PreviewTranslationState,
  PreviewUiSettings,
  SelectionRequest,
  parseDismissFromQuery,
  parseSelectionRequestFromQuery,
} from './shared/contracts';

interface MarkdownItLike {
  renderer: {
    render: (tokens: unknown[], options: unknown, env: unknown) => string;
  };
}

interface MarkdownRenderEnv {
  currentDocument?: vscode.Uri;
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function normalizeDocumentKey(documentUri: string): string {
  try {
    return vscode.Uri.parse(documentUri).toString().toLowerCase();
  } catch {
    return documentUri.toLowerCase();
  }
}

export interface NativePreviewBridgeCallbacks {
  readonly onTranslateRequest: (request: SelectionRequest) => Promise<void> | void;
  readonly onDismissRequest: (documentUri: string, requestId: string) => void;
  readonly getTargetLanguage: () => string;
  readonly getUiSettings: () => PreviewUiSettings;
  readonly log?: (message: string) => void;
}

export class NativePreviewBridge implements vscode.Disposable {
  private readonly stateByDocument = new Map<string, PreviewTranslationState>();
  private readonly disposables: vscode.Disposable[] = [];
  private readonly extensionId: string;

  constructor(
    extensionId: string,
    private readonly callbacks: NativePreviewBridgeCallbacks
  ) {
    this.extensionId = extensionId;

    this.disposables.push(
      vscode.window.registerUriHandler({
        handleUri: async (uri: vscode.Uri) => {
          this.callbacks.log?.(`handleUri received: path=${uri.path}, queryLen=${uri.query.length}`);
          if (uri.path === '/translate') {
            const req = parseSelectionRequestFromQuery(uri.query);
            if (!req) {
              this.callbacks.log?.('handleUri: failed to parse selection request from query');
              return;
            }
            this.callbacks.log?.(
              `handleUri: parsed requestId=${req.requestId}, doc=${req.documentUri}, selectedLen=${req.selectedText.length}, ctxBlocks=${req.contextBlocks.length}`
            );
            await this.callbacks.onTranslateRequest(req);
          } else if (uri.path === '/dismiss') {
            const payload = parseDismissFromQuery(uri.query);
            if (!payload) {
              return;
            }
            this.callbacks.log?.(`handleUri: dismiss requestId=${payload.requestId}`);
            this.callbacks.onDismissRequest(payload.documentUri, payload.requestId);
          }
        },
      })
    );

    this.disposables.push(
      vscode.workspace.onDidCloseTextDocument((doc) => {
        this.stateByDocument.delete(normalizeDocumentKey(doc.uri.toString()));
      })
    );

    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('markdownContextTranslator')) {
          this.callbacks.log?.('Configuration changed; refreshing Markdown preview');
          void vscode.commands.executeCommand('markdown.preview.refresh');
        }
      })
    );
  }

  public getState(documentUri: string): PreviewTranslationState | undefined {
    return this.stateByDocument.get(normalizeDocumentKey(documentUri));
  }

  public async setStateAndRefresh(
    documentUri: string,
    state: PreviewTranslationState | undefined
  ): Promise<void> {
    const key = normalizeDocumentKey(documentUri);
    if (state) {
      this.stateByDocument.set(key, state);
    } else {
      this.stateByDocument.delete(key);
    }
    this.callbacks.log?.(
      `setStateAndRefresh: key=${key}, status=${state?.status ?? 'cleared'}, refreshing preview`
    );
    await vscode.commands.executeCommand('markdown.preview.refresh');
  }

  public clearState(documentUri: string, requestId?: string): void {
    const key = normalizeDocumentKey(documentUri);
    const existing = this.stateByDocument.get(key);
    if (!existing) {
      return;
    }
    if (!requestId || existing.requestId === requestId) {
      this.stateByDocument.delete(key);
    }
  }

  public extendMarkdownIt<T extends MarkdownItLike>(md: T): T {
    const originalRender = md.renderer.render.bind(md.renderer);
    md.renderer.render = (tokens: unknown[], options: unknown, env: unknown): string => {
      const html = originalRender(tokens, options, env);
      const renderEnv = env as MarkdownRenderEnv | undefined;
      const docUri = renderEnv?.currentDocument?.toString() ?? '';
      const docKey = docUri ? normalizeDocumentKey(docUri) : '';
      const doc = docUri
        ? vscode.workspace.textDocuments.find((item) => normalizeDocumentKey(item.uri.toString()) === docKey)
        : undefined;

      const payload: PreviewBridgePayload = {
        extensionId: this.extensionId,
        uriScheme: vscode.env.uriScheme,
        documentUri: docUri,
        documentVersion: doc?.version ?? -1,
        targetLanguage: this.callbacks.getTargetLanguage(),
        settings: this.callbacks.getUiSettings(),
        activeState: docKey ? this.stateByDocument.get(docKey) : undefined,
      };

      const encoded = escapeHtmlAttribute(JSON.stringify(payload));
      return `${html}\n<div id="${BRIDGE_STATE_ELEMENT_ID}" data-payload="${encoded}" hidden></div>`;
    };
    return md;
  }

  public dispose(): void {
    this.stateByDocument.clear();
    for (const item of this.disposables) {
      item.dispose();
    }
  }
}
