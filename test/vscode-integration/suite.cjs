const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vscode = require('vscode');

function writeResult(payload) {
  const resultPath = process.env.MD_CONTEXT_TRANSLATOR_TEST_RESULT;
  if (resultPath) {
    fs.writeFileSync(resultPath, JSON.stringify(payload, null, 2), 'utf8');
  }
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-translator-gate-'));
  const docAPath = path.join(tmpDir, 'docA.md');
  const docBPath = path.join(tmpDir, 'docB.md');

  const contentA = '# Doc A\n\nThe bank of the river was muddy after the rain.\n';
  const contentB = '# Doc B\n\nThe bank approved our mortgage application yesterday.\n';
  fs.writeFileSync(docAPath, contentA, 'utf8');
  fs.writeFileSync(docBPath, contentB, 'utf8');

  try {
    const ext = vscode.extensions.getExtension('local-dev.markdown-context-translator');
    assert.ok(ext, 'Extension local-dev.markdown-context-translator not found');
    const api = await ext.activate();
    assert.ok(api && typeof api.extendMarkdownIt === 'function', 'extendMarkdownIt export missing');

    const docA = await vscode.workspace.openTextDocument(docAPath);
    const docB = await vscode.workspace.openTextDocument(docBPath);
    await vscode.window.showTextDocument(docA);

    // Open native built-in Markdown Preview for docA
    await vscode.commands.executeCommand('markdown.showPreview', docA.uri);

    // Verify markdown-it plugin injects bridge state element with docA metadata
    const renderedInitial = await vscode.commands.executeCommand('markdown.api.render', docA);
    assert.equal(typeof renderedInitial, 'string');
    assert.ok(
      renderedInitial.includes('id="md-context-translator-state"'),
      'Rendered markdown HTML is missing bridge state element'
    );

    // Trigger translation request for docA via test API
    await api.__testApi.triggerRequest({
      requestId: 'gate-req-1',
      previewId: 'gate-preview-a',
      documentUri: docA.uri.toString(),
      documentVersion: docA.version,
      selectedText: 'bank',
      contextBlocks: ['The bank of the river was muddy after the rain.'],
      anchorLine: 2,
      targetLanguage: 'Simplified Chinese',
    });

    const stateA = api.__testApi.getState(docA.uri.toString());
    const stateB = api.__testApi.getState(docB.uri.toString());
    assert.ok(stateA, 'Expected state for docA');
    assert.equal(stateA.status, 'complete');
    assert.equal(stateA.requestId, 'gate-req-1');
    assert.ok(stateA.translation.includes('bank'), `Unexpected translation: ${stateA.translation}`);
    assert.equal(stateB, undefined, 'docB must not receive docA translation state');

    // Verify markdown.api.render reflects isolated state for docA vs docB
    const renderedA = await vscode.commands.executeCommand('markdown.api.render', docA);
    const renderedB = await vscode.commands.executeCommand('markdown.api.render', docB);
    assert.ok(renderedA.includes('gate-req-1'), 'docA rendered preview must contain active translation state');
    assert.ok(!renderedB.includes('gate-req-1'), 'docB rendered preview must not contain docA state');

    // Verify dismiss clears state
    api.__testApi.dismiss(docA.uri.toString(), 'gate-req-1');
    assert.equal(api.__testApi.getState(docA.uri.toString()), undefined);

    // Verify Markdown source files are byte-for-byte unchanged
    assert.equal(fs.readFileSync(docAPath, 'utf8'), contentA);
    assert.equal(fs.readFileSync(docBPath, 'utf8'), contentB);

    writeResult({
      ok: true,
      extensionId: ext.id,
      uriScheme: vscode.env.uriScheme,
      docAState: stateA,
      renderedContainsBridge: true,
      documentIsolationVerified: true,
      sourceFilesUnchanged: true,
    });
  } catch (error) {
    writeResult({
      ok: false,
      error: error instanceof Error ? `${error.message}\n${error.stack}` : String(error),
    });
    throw error;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

module.exports = { run };
