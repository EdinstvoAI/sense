const assert = require('node:assert/strict');
const { test } = require('node:test');
const { checkGraph, checkContract } = require('./check.cjs');
const graph = require('./dependencies.json');

test('Engine cannot gain a UI dependency by declaring a new graph node', () => {
  assert.throws(() => checkGraph({ ...graph, lit: [], core: ['lit'] }), /Forbidden edge|Unknown package/);
});

test('Engine cannot depend on Studio even though Studio is a known graph node', () => {
  assert.throws(() => checkGraph({ ...graph, core: ['studio'] }), /Forbidden edge/);
});

test('type-only references with comments cannot bypass dependency checks', () => {
  assert.throws(() => checkContract(graph, 'core', "export type TestEdge = import /* type */ ('./runtime.js').SessionStart;"), /use only/);
});

test('other module reference forms cannot bypass dependency checks', () => {
  for (const source of [
    "import Backend = require('./runtime.js');",
    "const module = import /* dynamic */ ('./runtime.js');",
    "export type { SessionStart } from './runtime.js';",
    "/// <reference path='./runtime.ts' />\nexport {};",
    "declare module './runtime.js' {}",
    "const module = require('./runtime.js');",
    "/** @import { SessionStart } from './runtime.js' */\nexport type Value = string;",
  ]) {
    assert.throws(() => checkContract(graph, 'core', source), /use only|undeclared import/, source);
  }
});

test('declared local type imports and re-exports are accepted', () => {
  assert.doesNotThrow(() => checkContract(graph, 'sdk', `
    import type {
      EngineState,
    } from /* types */ './core.js';
    export type { EngineState } from './core.js';
  `));
});
