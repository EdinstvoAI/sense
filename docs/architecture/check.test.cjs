const assert = require('node:assert/strict');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { checkGraph, checkContract, checkPackageSource } = require('./check.cjs');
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

const sourceFile = (name, nested = 'index.ts') => resolve(__dirname, '../..', 'packages', name, 'src', nested);

test('Реэкспорт типа из scenes в исходнике core отклоняется как обратная зависимость', () => {
  assert.throws(() => checkPackageSource(graph, 'core', sourceFile('core'),
    "export type { SemanticContextV1 } from '../../scenes/src/index.js';"), /запрещена зависимость/);
});

test('Запрещённое ребро в исходниках обнаруживается в типовых и динамических импортах', () => {
  const file = sourceFile('core', 'internal/value.ts');
  for (const source of [
    "export type Context = import /* тип */ ('../../../scenes/src/index.js').SemanticContextV1;",
    "export const load = () => import /* модуль */ (`../../../scenes/src/index.js`);",
  ]) {
    assert.throws(() => checkPackageSource(graph, 'core', file, source), /запрещена зависимость/);
  }
});

test('Импорт внутреннего файла соседнего пакета запрещён даже при разрешённом ребре', () => {
  assert.throws(() => checkPackageSource(graph, 'parameters', sourceFile('parameters'),
    "export * from '../../core/src/internal/value.js';"), /запрещена зависимость/);
});

test('Нейтральные исходники отклоняют внешние импорты и обходы через CommonJS, директивы и объявления', () => {
  for (const [source, diagnostic] of [
    ["import type { Buffer } from 'node:buffer';", /запрещён внешний импорт/],
    ["export * from 'lit';", /запрещён внешний импорт/],
    ["export const load = (path: string) => import(path);", /строковый литерал/],
    ["import fs = require('node:fs');", /запрещены CommonJS/],
    ["export const fs = require('node:fs');", /запрещены CommonJS/],
    ['/// <reference lib="dom" />\nexport {};', /запрещены директивы/],
    ['declare const window: unknown;', /запрещены CommonJS и внешние объявления/],
    ["/** @import { SemanticContextV1 } from '../../scenes/src/index.js' */\nexport type Value = string;", /внешние объявления/],
  ]) {
    assert.throws(() => checkPackageSource(graph, 'core', sourceFile('core'), source), diagnostic, source);
  }
});

test('Разрешённая точка входа пакета принимается в статических, типовых и динамических импортах', () => {
  const source = `
    import { invalidInput } from '../../core/src/index.js';
    export type { Result } from '../../core/src/index.js';
    export type Error = import('../../core/src/index.js').InvalidInput;
    export const load = () => import('../../core/src/index.js');
    export { invalidInput } from './internal/value.js';
  `;
  assert.doesNotThrow(() => checkPackageSource(graph, 'scenes', sourceFile('scenes'), source));
});
