import * as vscode from 'vscode';
import { NativePreviewBridge } from './nativePreviewBridge';
import {
  DEFAULT_PREVIEW_UI_SETTINGS,
  EXTENSION_ID,
  PopupPlacement,
  PreviewUiSettings,
  normalizePreviewUiSettings,
} from './shared/contracts';
import { TranslationCoordinator } from './translation/coordinator';
import {
  DEFAULT_PREFERRED_MODEL_FAMILIES,
  LanguageModelAdapter,
  VsCodeLanguageModelAdapter,
} from './translation/vscodeModel';

const CONFIG_SECTION = 'markdownContextTranslator';

function getTargetLanguage(): string {
  return vscode.workspace
    .getConfiguration(CONFIG_SECTION)
    .get<string>('targetLanguage', 'Simplified Chinese');
}

function getUiSettings(): PreviewUiSettings {
  const cfg = vscode.workspace.getConfiguration(CONFIG_SECTION);
  return normalizePreviewUiSettings({
    closeOnOutsideClick: cfg.get<boolean>(
      'closeOnOutsideClick',
      DEFAULT_PREVIEW_UI_SETTINGS.closeOnOutsideClick
    ),
    triggerDotSize: cfg.get<number>(
      'triggerDotSize',
      DEFAULT_PREVIEW_UI_SETTINGS.triggerDotSize
    ),
    popupPlacement: cfg.get<PopupPlacement>(
      'popupPlacement',
      DEFAULT_PREVIEW_UI_SETTINGS.popupPlacement
    ),
  });
}

function getPreferredModelId(): string {
  return vscode.workspace
    .getConfiguration(CONFIG_SECTION)
    .get<string>('preferredModelId', '');
}

function getPreferredModelFamilies(): readonly string[] {
  const configured = vscode.workspace
    .getConfiguration(CONFIG_SECTION)
    .get<string[]>('preferredModelFamilies');
  if (!Array.isArray(configured)) {
    return DEFAULT_PREFERRED_MODEL_FAMILIES;
  }
  const cleaned = configured
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim());
  return cleaned.length > 0 ? cleaned : DEFAULT_PREFERRED_MODEL_FAMILIES;
}

async function setPreferredModelId(modelId: string): Promise<void> {
  await vscode.workspace
    .getConfiguration(CONFIG_SECTION)
    .update('preferredModelId', modelId, vscode.ConfigurationTarget.Global);
}

function createFakeTestAdapter(): LanguageModelAdapter {
  return {
    async translate(request) {
      return {
        translation: `[MOCK:${request.targetLanguage}] ${request.selectedText} (ctx:${request.contextBlocks.length})`,
        modelName: 'mock-test-model',
      };
    },
    async selectPreferredModel() {
      return 'mock-test-model';
    },
  };
}

export function activate(context: vscode.ExtensionContext) {
  const output = vscode.window.createOutputChannel('Markdown Context Translator');
  const log = (message: string) => {
    output.appendLine(`[${new Date().toISOString()}] ${message}`);
  };

  const extensionId = context.extension.id || EXTENSION_ID;
  const useMockModel = process.env.MD_CONTEXT_TRANSLATOR_TEST_MODE === 'mock';
  log(`Activated extensionId=${extensionId}, uriScheme=${vscode.env.uriScheme}, mock=${useMockModel}`);

  const modelAdapter: LanguageModelAdapter = useMockModel
    ? createFakeTestAdapter()
    : new VsCodeLanguageModelAdapter(
        getPreferredModelId,
        setPreferredModelId,
        getPreferredModelFamilies,
        log
      );

  const coordinatorRef: { current?: TranslationCoordinator } = {};

  const bridge = new NativePreviewBridge(extensionId, {
    onTranslateRequest: async (request) => {
      await coordinatorRef.current?.handleRequest(request);
    },
    onDismissRequest: (documentUri, requestId) => {
      coordinatorRef.current?.handleDismiss(documentUri, requestId);
    },
    getTargetLanguage,
    getUiSettings,
    log,
  });

  const coordinator = new TranslationCoordinator(modelAdapter, bridge, getTargetLanguage);
  coordinatorRef.current = coordinator;

  const selectModelCommand = vscode.commands.registerCommand(
    'markdownContextTranslator.selectModel',
    async () => {
      const selected = await modelAdapter.selectPreferredModel();
      if (selected) {
        vscode.window.showInformationMessage(`Markdown Context Translator model set to: ${selected}`);
      }
    }
  );

  context.subscriptions.push(output, bridge, coordinator, selectModelCommand);

  return {
    extendMarkdownIt(md: Parameters<NativePreviewBridge['extendMarkdownIt']>[0]) {
      return bridge.extendMarkdownIt(md);
    },
    // Exposed for automated integration verification in Extension Development Host
    __testApi: {
      getState: (documentUri: string) => bridge.getState(documentUri),
      triggerRequest: (request: Parameters<TranslationCoordinator['handleRequest']>[0]) =>
        coordinator.handleRequest(request),
      dismiss: (documentUri: string, requestId: string) =>
        coordinator.handleDismiss(documentUri, requestId),
    },
  };
}

export function deactivate(): void {
  // Disposables are cleaned up via context.subscriptions
}
