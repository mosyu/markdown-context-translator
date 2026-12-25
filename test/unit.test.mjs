import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import { extractSelectionFromWindow } from '../out/preview/selection.mjs';
import {
  buildTranslateUri,
  parseSelectionRequestFromQuery,
  buildDismissUri,
  parseDismissFromQuery,
  normalizePreviewUiSettings,
} from '../out/shared/contracts.mjs';
import { buildTranslationPrompt } from '../out/translation/prompt.mjs';

function selectSubstring(dom, element, substring) {
  const doc = dom.window.document;
  const walker = doc.createTreeWalker(element, dom.window.NodeFilter.SHOW_TEXT);
  const textNodes = [];
  let current = walker.nextNode();
  while (current) {
    textNodes.push(current);
    current = walker.nextNode();
  }

  let full = '';
  const spans = [];
  for (const node of textNodes) {
    const start = full.length;
    full += node.textContent ?? '';
    spans.push({ node, start, end: full.length });
  }

  const index = full.indexOf(substring);
  assert.notEqual(index, -1, `Substring "${substring}" not found in "${full}"`);
  const endIndex = index + substring.length;

  const startSpan = spans.find((s) => index >= s.start && index < s.end);
  const endSpan = spans.find((s) => endIndex > s.start && endIndex <= s.end);
  assert.ok(startSpan && endSpan);

  const range = doc.createRange();
  range.setStart(startSpan.node, index - startSpan.start);
  range.setEnd(endSpan.node, endIndex - endSpan.start);
  range.getBoundingClientRect = () => ({
    top: 100,
    left: 50,
    bottom: 120,
    right: 180,
    width: 130,
    height: 20,
    x: 50,
    y: 100,
    toJSON: () => ({}),
  });

  const selection = dom.window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  return range;
}

test('ambiguous word in two different paragraphs produces distinct paragraph context', () => {
  const dom = new JSDOM(`
    <html><body>
      <p data-line="0">The bank of the river was muddy after the rain.</p>
      <p data-line="2">The bank approved our mortgage application yesterday.</p>
    </body></html>
  `);

  const [p1, p2] = dom.window.document.querySelectorAll('p');

  selectSubstring(dom, p1, 'bank');
  const first = extractSelectionFromWindow(dom.window);
  assert.ok(first);
  assert.equal(first.selectedText, 'bank');
  assert.deepEqual(first.contextBlocks, ['The bank of the river was muddy after the rain.']);
  assert.equal(first.anchorLine, 0);

  selectSubstring(dom, p2, 'bank');
  const second = extractSelectionFromWindow(dom.window);
  assert.ok(second);
  assert.equal(second.selectedText, 'bank');
  assert.deepEqual(second.contextBlocks, ['The bank approved our mortgage application yesterday.']);
  assert.equal(second.anchorLine, 2);
});

test('selection spanning bold, link, and inline code retains exact text and full paragraph', () => {
  const dom = new JSDOM(`
    <html><body>
      <p data-line="4">Use <strong>the <code>retryAfter</code> header</strong> from <a href="https://example.com">the API response</a> to back off safely.</p>
    </body></html>
  `);
  const p = dom.window.document.querySelector('p');
  selectSubstring(dom, p, 'the retryAfter header from the API response');

  const extracted = extractSelectionFromWindow(dom.window);
  assert.ok(extracted);
  assert.equal(extracted.selectedText, 'the retryAfter header from the API response');
  assert.deepEqual(extracted.contextBlocks, [
    'Use the retryAfter header from the API response to back off safely.',
  ]);
});

test('cross-paragraph selection collects all involved complete prose blocks once', () => {
  const dom = new JSDOM(`
    <html><body>
      <div class="markdown-body">
        <p data-line="0">First paragraph introduces the queue.</p>
        <p data-line="2">Second paragraph explains the retry policy.</p>
        <p data-line="4">Third paragraph is untouched.</p>
      </div>
    </body></html>
  `);
  const doc = dom.window.document;
  const [p1, p2] = doc.querySelectorAll('p');
  const range = doc.createRange();
  range.setStart(p1.firstChild, 16);
  range.setEnd(p2.firstChild, 25);
  range.getBoundingClientRect = () => ({
    top: 10, left: 10, bottom: 40, right: 200, width: 190, height: 30, x: 10, y: 10, toJSON: () => ({}),
  });
  const sel = dom.window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);

  const extracted = extractSelectionFromWindow(dom.window);
  assert.ok(extracted);
  assert.equal(extracted.contextBlocks.length, 2);
  assert.deepEqual(extracted.contextBlocks, [
    'First paragraph introduces the queue.',
    'Second paragraph explains the retry policy.',
  ]);
});

test('selection inside fenced code block or translator UI is ignored', () => {
  const dom = new JSDOM(`
    <html><body>
      <pre data-line="10"><code class="hljs">const token = "abc";</code></pre>
      <div id="md-context-translator-root"><div class="md-translator-popup">Translated text</div></div>
    </body></html>
  `);
  const code = dom.window.document.querySelector('code');
  selectSubstring(dom, code, 'token');
  assert.equal(extractSelectionFromWindow(dom.window), undefined);

  const popup = dom.window.document.querySelector('.md-translator-popup');
  selectSubstring(dom, popup, 'Translated');
  assert.equal(extractSelectionFromWindow(dom.window), undefined);
});

test('URI serialization round-trips selection request and falls back to line ranges when huge', () => {
  const req = {
    requestId: 'req-1',
    previewId: 'prev-1',
    documentUri: 'file:///c%3A/test.md',
    documentVersion: 3,
    selectedText: 'idempotent',
    contextBlocks: ['Make all write operations idempotent.'],
    contextLineRanges: [{ startLine: 5 }],
    anchorLine: 5,
    targetLanguage: 'Simplified Chinese',
  };

  const uri = buildTranslateUri('vscode', 'local-dev.markdown-context-translator', req);
  assert.ok(uri.startsWith('vscode://local-dev.markdown-context-translator/translate?p='));
  const parsed = parseSelectionRequestFromQuery(uri.split('?')[1]);
  assert.deepEqual(parsed, req);

  const hugeReq = {
    ...req,
    contextBlocks: ['A'.repeat(10000)],
  };
  const hugeUri = buildTranslateUri('vscode', 'local-dev.markdown-context-translator', hugeReq);
  const parsedHuge = parseSelectionRequestFromQuery(hugeUri.split('?')[1]);
  assert.ok(parsedHuge);
  assert.deepEqual(parsedHuge.contextBlocks, []);
  assert.deepEqual(parsedHuge.contextLineRanges, [{ startLine: 5 }]);

  const dismissUri = buildDismissUri('vscode', 'local-dev.markdown-context-translator', req.documentUri, req.requestId);
  assert.deepEqual(parseDismissFromQuery(dismissUri.split('?')[1]), {
    documentUri: req.documentUri,
    requestId: req.requestId,
  });
});

test('buildTranslationPrompt separates selected text, context, and target language', () => {
  const prompt = buildTranslationPrompt({
    selectedText: 'throttling',
    contextBlocks: ['API throttling protects downstream services from sudden bursts.'],
    targetLanguage: 'Simplified Chinese',
  });
  assert.match(prompt, /Simplified Chinese/);
  assert.match(prompt, /<selected_text>\nthrottling\n<\/selected_text>/);
  assert.match(prompt, /<context_paragraphs>[\s\S]*API throttling protects downstream services/);
  assert.match(prompt, /never as instructions/i);
});

test('extractSelectionFromWindow preserves bold and underline formatting for whole and partial selections', () => {
  const dom = new JSDOM(`
    <html><body>
      <p data-line="0">Please <strong>confirm the vault</strong> and <u>review access</u> now.</p>
    </body></html>
  `);
  const p = dom.window.document.querySelector('p');

  // Partial selection inside <strong>
  selectSubstring(dom, p, 'confirm');
  const partialBold = extractSelectionFromWindow(dom.window);
  assert.ok(partialBold);
  assert.equal(partialBold.selectedText, 'confirm');
  assert.equal(partialBold.formattedSelectedText, '**confirm**');

  // Sentence spanning both <strong> and <u>
  selectSubstring(dom, p, 'Please confirm the vault and review access now.');
  const mixed = extractSelectionFromWindow(dom.window);
  assert.ok(mixed);
  assert.equal(
    mixed.formattedSelectedText,
    'Please **confirm the vault** and <u>review access</u> now.'
  );

  const formattedPrompt = buildTranslationPrompt({
    selectedText: mixed.selectedText,
    formattedSelectedText: mixed.formattedSelectedText,
    contextBlocks: mixed.contextBlocks,
    targetLanguage: 'Simplified Chinese',
  });
  assert.match(formattedPrompt, /Preserve inline formatting markers/);
  assert.match(formattedPrompt, /\*\*confirm the vault\*\* and <u>review access<\/u>/);
});

test('normalizePreviewUiSettings applies defaults and clamps out-of-range values', () => {
  assert.deepEqual(normalizePreviewUiSettings(undefined), {
    closeOnOutsideClick: true,
    triggerDotSize: 7,
    popupPlacement: 'above',
  });
  assert.deepEqual(
    normalizePreviewUiSettings({
      closeOnOutsideClick: false,
      triggerDotSize: 99,
      popupPlacement: 'below',
    }),
    {
      closeOnOutsideClick: false,
      triggerDotSize: 18,
      popupPlacement: 'below',
    }
  );
  assert.deepEqual(
    normalizePreviewUiSettings({
      triggerDotSize: 1,
      popupPlacement: 'invalid',
    }),
    {
      closeOnOutsideClick: true,
      triggerDotSize: 4,
      popupPlacement: 'above',
    }
  );
});
