const assert = require('node:assert/strict');
const { test } = require('node:test');
const { checkGraph, checkContract } = require('./check.cjs');
const graph = require('./dependencies.json');

test('Новый узел графа не разрешает движку зависеть от UI', () => {
  assert.throws(() => checkGraph({ ...graph, lit: [], core: ['lit'] }), /Запрещённая зависимость|Неизвестный пакет/);
});

test('Движок не может зависеть от Studio через граф импортов', () => {
  assert.throws(() => checkGraph({ ...graph, core: ['studio'] }), /Запрещённая зависимость/);
});

test('Комментарий внутри импорта типа не обходит проверку зависимостей', () => {
  assert.throws(() => checkContract(graph, 'core', "export type TestEdge = import /* type */ ('./runtime.js').SessionStart;"), /допускает только/);
});

test('Запрещённые формы ссылок на модули отклоняются', () => {
  for (const source of [
    "import Backend = require('./runtime.js');",
    "const module = import /* dynamic */ ('./runtime.js');",
    "export type { SessionStart } from './runtime.js';",
    "/// <reference path='./runtime.ts' />\nexport {};",
    "declare module './runtime.js' {}",
    "const module = require('./runtime.js');",
    "/** @import { SessionStart } from './runtime.js' */\nexport type Value = string;",
  ]) {
    assert.throws(() => checkContract(graph, 'core', source), /допускает только|необъявленный импорт/, source);
  }
});

test('Разрешённые локальные импорты и реэкспорты типов проходят проверку', () => {
  assert.doesNotThrow(() => checkContract(graph, 'sdk', `
    import type {
      EngineState,
    } from /* types */ './core.js';
    export type { EngineState } from './core.js';
  `));
});

test('Контракт может брать типы из исходников только своего пакета', () => {
  assert.doesNotThrow(() => checkContract(graph, 'scenes',
    "export type { SemanticContextV1 } from '../../../packages/scenes/src/index.js';"));
  assert.throws(() => checkContract(graph, 'core',
    "export type { SemanticContextV1 } from '../../../packages/scenes/src/index.js';"), /необъявленный импорт/);
});
