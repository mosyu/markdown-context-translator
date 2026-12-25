import * as vscode from 'vscode';
import {
  ContextLineRange,
  PreviewTranslationState,
  SelectionRequest,
} from '../shared/contracts';
import { LanguageModelAdapter, formatLanguageModelError } from './vscodeModel';

export interface PreviewStateSink {
  setStateAndRefresh(documentUri: string, state: PreviewTranslationState | undefined): Promise<void>;
  clearState(documentUri: string, requestId?: string): void;
}

export interface DocumentContextReader {
  readParagraphsAtLines(
    documentUri: string,
    lineRanges: readonly ContextLineRange[]
  ): Promise<readonly string[]>;
}

export class VsCodeDocumentContextReader implements DocumentContextReader {
  public async readParagraphsAtLines(
    documentUri: string,
    lineRanges: readonly ContextLineRange[]
  ): Promise<readonly string[]> {
    if (lineRanges.length === 0) {
      return [];
    }
    const uri = vscode.Uri.parse(documentUri);
    const doc = await vscode.workspace.openTextDocument(uri);
    const blocks: string[] = [];
    const seen = new Set<string>();

    for (const range of lineRanges) {
      const start = Math.max(0, Math.min(range.startLine, doc.lineCount - 1));
      let blockStart = start;
      while (blockStart > 0 && doc.lineAt(blockStart - 1).text.trim().length > 0) {
        blockStart -= 1;
      }
      let blockEnd = range.endLine !== undefined ? Math.min(range.endLine, doc.lineCount - 1) : start;
      while (blockEnd + 1 < doc.lineCount && doc.lineAt(blockEnd + 1).text.trim().length > 0) {
        blockEnd += 1;
      }
      const lines: string[] = [];
      for (let line = blockStart; line <= blockEnd; line++) {
        lines.push(doc.lineAt(line).text);
      }
      const text = lines.join('\n').trim();
      if (text && !seen.has(text)) {
        seen.add(text);
        blocks.push(text);
      }
    }
    return blocks;
  }
}

export class TranslationCoordinator implements vscode.Disposable {
  private readonly activeByDocument = new Map<
    string,
    { requestId: string; cts: vscode.CancellationTokenSource }
  >();

  constructor(
    private readonly modelAdapter: LanguageModelAdapter,
    private readonly stateSink: PreviewStateSink,
    private readonly getTargetLanguage: () => string,
    private readonly contextReader: DocumentContextReader = new VsCodeDocumentContextReader()
  ) {}

  public async handleRequest(request: SelectionRequest): Promise<void> {
    const previous = this.activeByDocument.get(request.documentUri);
    if (previous) {
      previous.cts.cancel();
      previous.cts.dispose();
    }

    const cts = new vscode.CancellationTokenSource();
    this.activeByDocument.set(request.documentUri, { requestId: request.requestId, cts });

    const targetLanguage = request.targetLanguage?.trim() || this.getTargetLanguage();

    let contextBlocks = request.contextBlocks;
    if (contextBlocks.length === 0 && request.contextLineRanges?.length) {
      try {
        contextBlocks = await this.contextReader.readParagraphsAtLines(
          request.documentUri,
          request.contextLineRanges
        );
      } catch {
        contextBlocks = [];
      }
    }

    if (contextBlocks.length === 0) {
      contextBlocks = [request.selectedText];
    }

    try {
      const outcome = await this.modelAdapter.translate(
        {
          selectedText: request.selectedText,
          formattedSelectedText: request.formattedSelectedText,
          contextBlocks,
          targetLanguage,
        },
        cts.token
      );

      if (!this.isCurrent(request.documentUri, request.requestId) || cts.token.isCancellationRequested) {
        return;
      }

      await this.stateSink.setStateAndRefresh(request.documentUri, {
        requestId: request.requestId,
        previewId: request.previewId,
        selectedText: request.selectedText,
        anchorLine: request.anchorLine,
        status: 'complete',
        translation: outcome.translation,
        modelName: outcome.modelName,
        updatedAt: Date.now(),
      });
    } catch (error) {
      if (
        error instanceof vscode.CancellationError ||
        !this.isCurrent(request.documentUri, request.requestId) ||
        cts.token.isCancellationRequested
      ) {
        return;
      }

      await this.stateSink.setStateAndRefresh(request.documentUri, {
        requestId: request.requestId,
        previewId: request.previewId,
        selectedText: request.selectedText,
        anchorLine: request.anchorLine,
        status: 'error',
        message: formatLanguageModelError(error),
        updatedAt: Date.now(),
      });
    } finally {
      if (this.isCurrent(request.documentUri, request.requestId)) {
        this.activeByDocument.delete(request.documentUri);
      }
      cts.dispose();
    }
  }

  public handleDismiss(documentUri: string, requestId: string): void {
    const active = this.activeByDocument.get(documentUri);
    if (active && active.requestId === requestId) {
      active.cts.cancel();
      active.cts.dispose();
      this.activeByDocument.delete(documentUri);
    }
    this.stateSink.clearState(documentUri, requestId);
  }

  private isCurrent(documentUri: string, requestId: string): boolean {
    return this.activeByDocument.get(documentUri)?.requestId === requestId;
  }

  public dispose(): void {
    for (const active of this.activeByDocument.values()) {
      active.cts.cancel();
      active.cts.dispose();
    }
    this.activeByDocument.clear();
  }
}
