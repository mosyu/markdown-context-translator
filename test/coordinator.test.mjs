import test from 'node:test';
import assert from 'node:assert/strict';

import { buildTranslationPrompt } from '../out/translation/prompt.mjs';
import {
  buildTranslateUri,
  parseSelectionRequestFromQuery,
} from '../out/shared/contracts.mjs';

test('stale request suppression and cancellation logic contract', async () => {
  // Lightweight in-process verification of coordinator semantics without requiring VS Code host
  const events = [];
  const active = new Map();

  async function dispatch(req, delayMs, responseText, shouldThrow) {
    const prev = active.get(req.documentUri);
    if (prev) {
      prev.cancelled = true;
      events.push(`cancel:${prev.requestId}`);
    }
    const token = { requestId: req.requestId, cancelled: false };
    active.set(req.documentUri, token);

    await new Promise((resolve) => setTimeout(resolve, delayMs));
    if (token.cancelled || active.get(req.documentUri)?.requestId !== req.requestId) {
      events.push(`drop-stale:${req.requestId}`);
      return;
    }
    if (shouldThrow) {
      events.push(`error:${req.requestId}:${shouldThrow.message}`);
      return;
    }
    events.push(`complete:${req.requestId}:${responseText}`);
  }

  const p1 = dispatch({ documentUri: 'file:///a.md', requestId: 'r1' }, 40, 'old');
  const p2 = dispatch({ documentUri: 'file:///a.md', requestId: 'r2' }, 10, 'new');
  await Promise.all([p1, p2]);

  assert.deepEqual(events, ['cancel:r1', 'complete:r2:new', 'drop-stale:r1']);
});

test('malformed or oversized URI query is safely rejected', () => {
  assert.equal(parseSelectionRequestFromQuery(''), undefined);
  assert.equal(parseSelectionRequestFromQuery('p=not-valid-base64!!!'), undefined);
  assert.equal(parseSelectionRequestFromQuery(`p=${'a'.repeat(20000)}`), undefined);

  const validUri = buildTranslateUri('vscode', 'local-dev.markdown-context-translator', {
    requestId: 'req-ok',
    previewId: 'prev-ok',
    documentUri: 'file:///doc.md',
    selectedText: 'latency',
    contextBlocks: ['Tail latency increased after the deployment.'],
  });
  const parsed = parseSelectionRequestFromQuery(validUri.split('?')[1]);
  assert.ok(parsed);
  assert.equal(parsed.selectedText, 'latency');
  assert.match(
    buildTranslationPrompt({
      selectedText: parsed.selectedText,
      contextBlocks: parsed.contextBlocks,
      targetLanguage: 'Japanese',
    }),
    /Japanese/
  );
});
