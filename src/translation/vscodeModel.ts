import * as vscode from 'vscode';
import { buildTranslationPrompt } from './prompt';

export const RESPONSE_TOKEN_RESERVE = 512;

export interface ModelTranslationRequest {
  readonly selectedText: string;
  readonly formattedSelectedText?: string;
  readonly contextBlocks: readonly string[];
  readonly targetLanguage: string;
}

export interface ModelTranslationOutcome {
  readonly translation: string;
  readonly modelName: string;
}

export interface LanguageModelAdapter {
  translate(
    request: ModelTranslationRequest,
    token: vscode.CancellationToken
  ): Promise<ModelTranslationOutcome>;
  selectPreferredModel(): Promise<string | undefined>;
}

export class TokenBudgetExceededError extends Error {
  constructor(
    public readonly promptTokens: number,
    public readonly maxInputTokens: number
  ) {
    super(
      `The selected text and its full paragraph context (${promptTokens} tokens) exceed the current model's input budget (${maxInputTokens} tokens). Please narrow your selection.`
    );
    this.name = 'TokenBudgetExceededError';
  }
}

export class NoModelAvailableError extends Error {
  constructor() {
    super(
      'No VS Code Language Model is currently available. Make sure GitHub Copilot or another Language Model provider is signed in and enabled.'
    );
    this.name = 'NoModelAvailableError';
  }
}

export function formatLanguageModelError(error: unknown): string {
  if (error instanceof TokenBudgetExceededError || error instanceof NoModelAvailableError) {
    return error.message;
  }
  if (error instanceof vscode.LanguageModelError) {
    if (error.code === vscode.LanguageModelError.NoPermissions().code) {
      return 'Permission to access the VS Code Language Model was denied. Click Translate again and approve access to continue.';
    }
    if (error.code === vscode.LanguageModelError.Blocked().code) {
      return 'The translation request was blocked by the model provider policy.';
    }
    if (error.code === vscode.LanguageModelError.NotFound().code) {
      return 'The configured language model was not found. Use "Markdown Context Translator: Select AI Model" to pick an available model.';
    }
    return `Language model error: ${error.message}`;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return 'An unexpected error occurred during translation.';
}

export const DEFAULT_PREFERRED_MODEL_FAMILIES: readonly string[] = [
  'gpt-4.1',
  'gpt-4o',
  'gpt-4o-mini',
];
const REQUEST_TIMEOUT_MS = 30_000;

export class VsCodeLanguageModelAdapter implements LanguageModelAdapter {
  constructor(
    private readonly getPreferredModelId: () => string,
    private readonly setPreferredModelId: (modelId: string) => Promise<void>,
    private readonly getPreferredModelFamilies: () => readonly string[] = () =>
      DEFAULT_PREFERRED_MODEL_FAMILIES,
    private readonly log?: (message: string) => void
  ) {}

  public async selectPreferredModel(): Promise<string | undefined> {
    const models = await vscode.lm.selectChatModels({});
    if (models.length === 0) {
      vscode.window.showWarningMessage(new NoModelAvailableError().message);
      return undefined;
    }

    const picked = await vscode.window.showQuickPick(
      models.map((model) => ({
        label: model.name,
        description: `${model.vendor} / ${model.family}`,
        detail: `ID: ${model.id} • Max input tokens: ${model.maxInputTokens}`,
        modelId: model.id,
      })),
      {
        title: 'Select AI Model for Markdown Context Translator',
        placeHolder: 'Choose a VS Code Language Model',
      }
    );

    if (!picked) {
      return undefined;
    }

    await this.setPreferredModelId(picked.modelId);
    return picked.modelId;
  }

  private async resolveModel(): Promise<vscode.LanguageModelChat> {
    const preferredId = this.getPreferredModelId().trim();
    if (preferredId) {
      const exact = await vscode.lm.selectChatModels({ id: preferredId });
      if (exact.length > 0) {
        return exact[0];
      }
    }

    const copilotModels = await vscode.lm.selectChatModels({ vendor: 'copilot' });
    if (copilotModels.length > 0) {
      const configuredFamilies = this.getPreferredModelFamilies()
        .map((f) => f.trim().toLowerCase())
        .filter(Boolean);
      const families =
        configuredFamilies.length > 0 ? configuredFamilies : DEFAULT_PREFERRED_MODEL_FAMILIES;

      for (const family of families) {
        const exactMatch = copilotModels.find((m) => m.family.toLowerCase() === family);
        if (exactMatch) {
          this.log?.(`Resolved copilot model: ${exactMatch.id} (${exactMatch.family})`);
          return exactMatch;
        }
        const prefixMatch = copilotModels.find((m) => {
          const lower = m.family.toLowerCase();
          if (family === 'gpt-4o' && lower.includes('mini')) {
            return false;
          }
          return lower.startsWith(family);
        });
        if (prefixMatch) {
          this.log?.(`Resolved copilot model: ${prefixMatch.id} (${prefixMatch.family})`);
          return prefixMatch;
        }
      }
      this.log?.(`Resolved fallback copilot model: ${copilotModels[0].id} (${copilotModels[0].family})`);
      return copilotModels[0];
    }

    const anyModels = await vscode.lm.selectChatModels({});
    if (anyModels.length > 0) {
      this.log?.(`Resolved model: ${anyModels[0].id} (${anyModels[0].vendor}/${anyModels[0].family})`);
      return anyModels[0];
    }

    throw new NoModelAvailableError();
  }

  public async translate(
    request: ModelTranslationRequest,
    token: vscode.CancellationToken
  ): Promise<ModelTranslationOutcome> {
    const model = await this.resolveModel();
    const promptText = buildTranslationPrompt(request);
    const messages = [vscode.LanguageModelChatMessage.User(promptText)];

    const promptTokens = await model.countTokens(messages[0], token);
    const effectiveLimit = Math.max(256, model.maxInputTokens - RESPONSE_TOKEN_RESERVE);
    this.log?.(`Token count: ${promptTokens}/${effectiveLimit} using ${model.id}`);
    if (promptTokens > effectiveLimit) {
      throw new TokenBudgetExceededError(promptTokens, effectiveLimit);
    }

    const timeoutCts = new vscode.CancellationTokenSource();
    const forwardSub = token.onCancellationRequested(() => timeoutCts.cancel());
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      timeoutCts.cancel();
    }, REQUEST_TIMEOUT_MS);

    try {
      const response = await model.sendRequest(
        messages,
        {
          justification: 'Translate selected text in Markdown Preview using its surrounding paragraph context.',
        },
        timeoutCts.token
      );

      let output = '';
      for await (const chunk of response.text) {
        if (timeoutCts.token.isCancellationRequested) {
          if (timedOut) {
            throw new Error('Translation timed out after 30 seconds. Try selecting a shorter passage or switching models.');
          }
          throw new vscode.CancellationError();
        }
        output += chunk;
      }

      const trimmed = output.trim();
      if (!trimmed) {
        throw new Error('The language model returned an empty translation.');
      }

      return {
        translation: trimmed,
        modelName: model.name || model.family || model.id,
      };
    } catch (error) {
      if (timedOut) {
        throw new Error('Translation timed out after 30 seconds. Try selecting a shorter passage or switching models.');
      }
      throw error;
    } finally {
      clearTimeout(timer);
      forwardSub.dispose();
      timeoutCts.dispose();
    }
  }
}
