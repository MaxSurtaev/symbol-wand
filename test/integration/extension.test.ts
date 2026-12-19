import * as assert from 'node:assert';
import * as vscode from 'vscode';

suite('Symbol Wand extension', () => {
  test('extension activates and registers declared commands', async () => {
    const extension = vscode.extensions.getExtension('symbol-wand.symbol-wand');
    assert.ok(extension, 'extension is installed in the development host');
    await extension.activate();
    const commands = await vscode.commands.getCommands(true);
    for (const id of [
      'symbolWand.toggleInspection',
      'symbolWand.showFindings',
      'symbolWand.previewReplace',
      'symbolWand.replace',
      'symbolWand.allowInFile',
      'symbolWand.allowInWorkspace',
      'symbolWand.openConfig',
    ]) {
      assert.ok(commands.includes(id), `command ${id} is registered`);
    }
  });

  test('inspection does not modify the document', async () => {
    const document = await vscode.workspace.openTextDocument({
      content: 'plain text',
      language: 'plaintext',
    });
    const before = document.getText();
    const editor = await vscode.window.showTextDocument(document);
    await vscode.commands.executeCommand('symbolWand.toggleInspection');
    await vscode.commands.executeCommand('symbolWand.toggleInspection');
    assert.strictEqual(editor.document.getText(), before);
    assert.strictEqual(document.version, 1);
  });

  test('configuration contributes only allowed and replace settings', () => {
    const configuration = vscode.workspace.getConfiguration('symbol-wand');
    const allowed = configuration.get<string[]>('allowed');
    const replace = configuration.get<Array<{ label: string; codepoints: string[]; replaceWith: string }>>('replace');
    assert.ok(Array.isArray(allowed) && allowed.length > 0);
    assert.ok(Array.isArray(replace) && replace.length > 0);
    assert.strictEqual(configuration.get('profile'), undefined);
    assert.strictEqual(configuration.get('enabled'), undefined);
  });
});
