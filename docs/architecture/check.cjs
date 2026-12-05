const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const ts = require('typescript');

// Манифест перечисляет зависимости, а правила пакетов ограничивают допустимые связи.
const allowedDependencies = new Map([
  ['core', []],
  ['parameters', ['core']],
  ['scenes', ['parameters', 'core']],
  ['runtime', ['core', 'parameters', 'scenes']],
  ['audio', ['runtime']],
  ['graphics', ['runtime']],
  ['sdk', ['core', 'parameters', 'scenes', 'runtime', 'graphics', 'audio']],
  ['studio', ['sdk']],
]);

const sourceBackedContracts = new Set(['core', 'parameters', 'scenes']);

function checkGraph(graph) {
  for (const [module, dependencies] of Object.entries(graph)) {
    const allowed = allowedDependencies.get(module);
    if (!allowed) throw new Error(`Неизвестный пакет ${module}`);
    if (!Array.isArray(dependencies) || new Set(dependencies).size !== dependencies.length) {
      throw new Error(`Некорректный список зависимостей пакета ${module}`);
    }
    for (const dependency of dependencies) {
      if (!allowed.includes(dependency)) throw new Error(`Запрещённая зависимость ${module} → ${dependency}`);
    }
  }
  for (const module of allowedDependencies.keys()) {
    if (!Object.hasOwn(graph, module)) throw new Error(`В графе отсутствует пакет ${module}`);
  }

  const visited = new Set();
  const visiting = new Set();
  function visit(module) {
    if (visiting.has(module)) throw new Error(`Циклический импорт через пакет ${module}`);
    if (visited.has(module)) return;
    visiting.add(module);
    for (const dependency of graph[module]) visit(dependency);
    visiting.delete(module);
    visited.add(module);
  }
  for (const module of Object.keys(graph)) visit(module);
  return [...visited];
}

function checkContract(graph, module, source) {
  if (!Object.hasOwn(graph, module)) throw new Error(`Неизвестный контракт ${module}`);
  const file = ts.createSourceFile(`${module}.ts`, source, ts.ScriptTarget.Latest, true);
  const importError = `Контракт ${module} допускает только именованные относительные импорты и реэкспорты типов верхнего уровня`;
  if (file.referencedFiles.length || file.typeReferenceDirectives.length || file.libReferenceDirectives.length) {
    throw new Error(importError);
  }
  for (const statement of file.statements) {
    const declaredFunction = ts.isFunctionDeclaration(statement) && !statement.body
      && statement.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.DeclareKeyword);
    if (!ts.isInterfaceDeclaration(statement) && !ts.isTypeAliasDeclaration(statement)
      && !ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement) && !declaredFunction) {
      throw new Error(importError);
    }
  }

  function visit(node) {
    if (ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier;
      const clause = ts.isImportDeclaration(node) ? node.importClause : node;
      const names = ts.isImportDeclaration(node) ? clause?.namedBindings : node.exportClause;
      if (node.parent !== file || !clause?.isTypeOnly || clause.name || node.attributes
        || !names || (!ts.isNamedImports(names) && !ts.isNamedExports(names))
        || !ts.isStringLiteral(specifier)) {
        throw new Error(importError);
      }
      const target = /^\.\/([a-z]+)\.js$/.exec(specifier.text)?.[1];
      const ownPackageEntry = sourceBackedContracts.has(module)
        && specifier.text === `../../../packages/${module}/src/index.js`;
      if (!ownPackageEntry && (!target || !graph[module].includes(target))) {
        throw new Error(`В контракте ${module} обнаружен необъявленный импорт ${specifier.text}`);
      }
    } else if (ts.isImportTypeNode(node) || ts.isImportEqualsDeclaration(node)
      || (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name))
      || (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
        || (ts.isIdentifier(node.expression) && node.expression.text === 'require')))
      || ts.getJSDocTags(node).some(ts.isJSDocImportTag)) {
      throw new Error(importError);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
}

if (require.main === module) {
  const graph = JSON.parse(readFileSync(join(__dirname, 'dependencies.json'), 'utf8'));
  const order = checkGraph(graph);
  const directory = join(__dirname, 'contracts');
  for (const file of readdirSync(directory)) {
    if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue;
    checkContract(graph, file.slice(0, -3), readFileSync(join(directory, file), 'utf8'));
  }
  console.log('Порядок зависимостей:', order.join(' → '));
}

module.exports = { checkGraph, checkContract };
