const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');

for (const [file, description] of [
  ['tsconfig.neutral.json', 'Нейтральные контракты'],
  ['tsconfig.semantic.json', 'Исходники нейтральных пакетов'],
]) {
  test(`${description} компилируются без глобальных типов браузера и Node.js`, (context) => {
    const config = ts.getParsedCommandLineOfConfigFile(join(__dirname, file), {}, {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (diagnostic) => assert.fail(diagnostic.messageText),
    });
    const temp = mkdtempSync(join(tmpdir(), 'sense-platform-'));
    context.after(() => rmSync(temp, { recursive: true, force: true }));
    const fixture = join(temp, 'forbidden-globals.ts');
    writeFileSync(fixture, [
      'export type BrowserElement = HTMLElement;',
      'export type BrowserWindow = typeof window;',
      'export type BrowserCancellation = AbortSignal;',
      'export type NodeBuffer = Buffer;',
      'export type NodeProcess = typeof process;',
    ].join('\n'));

    const options = { ...config.options, rootDir: undefined, outDir: undefined, noEmit: true };
    const program = ts.createProgram([...config.fileNames, fixture], options);
    const diagnostics = ts.getPreEmitDiagnostics(program);
    const unexpected = diagnostics.filter(({ file }) => file?.fileName !== fixture)
      .map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, '\n'));
    assert.deepEqual(unexpected, []);
    const missingGlobals = diagnostics.map(({ file, start, code, messageText }) => {
      assert.ok([2304, 2580, 2591].includes(code), ts.flattenDiagnosticMessageText(messageText, '\n'));
      return file.getLineAndCharacterOfPosition(start).line;
    });
    assert.deepEqual(missingGlobals, [0, 1, 2, 3, 4]);
  });
}
