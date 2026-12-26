const { readFileSync, readdirSync } = require('node:fs');
const { dirname, isAbsolute, join, relative, resolve, sep } = require('node:path');
const ts = require('typescript');

// Манифест перечисляет зависимости, а правила пакетов ограничивают допустимые связи.
const allowedDependencies = new Map([
  ['core', []],
  ['parameters', ['core']],
  ['scenes', ['parameters', 'core']],
  ['profiles', ['core', 'parameters', 'scenes']],
  ['runtime', ['core', 'parameters', 'scenes', 'profiles']],
  ['audio', ['runtime']],
  ['graphics', ['runtime']],
  ['sdk', ['core', 'parameters', 'scenes', 'profiles', 'runtime', 'graphics', 'audio']],
  ['studio', ['sdk']],
]);

const sourceBackedContracts = new Set(['core', 'parameters', 'scenes', 'profiles', 'runtime', 'graphics', 'sdk']);
const packagesDirectory = resolve(__dirname, '../..', 'packages');

function hasReferences(file) {
  return file.referencedFiles.length || file.typeReferenceDirectives.length || file.libReferenceDirectives.length;
}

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
  if (hasReferences(file)) {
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

function checkPackageSource(graph, module, filename, source) {
  const file = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
  const sourceDirectory = join(packagesDirectory, module, 'src');
  const location = `${module}/${relative(sourceDirectory, filename)}`;
  if (hasReferences(file)) throw new Error(`В исходнике ${location} запрещены директивы reference`);

  function checkSpecifier(specifier) {
    if (!specifier || !ts.isStringLiteralLike(specifier)) {
      throw new Error(`В исходнике ${location} импорт должен указывать строковый литерал`);
    }
    const request = specifier.text;
    if (!/^\.\.?\//.test(request) || !request.endsWith('.js') || request.includes('\\')) {
      throw new Error(`В исходнике ${location} запрещён внешний импорт ${request}`);
    }

    const target = resolve(dirname(filename), request);
    const localPath = relative(sourceDirectory, target);
    if (!isAbsolute(localPath) && localPath !== '..' && !localPath.startsWith(`..${sep}`)) return;
    const allowed = graph[module].some((dependency) => target === join(packagesDirectory, dependency, 'src', 'index.js'));
    if (!allowed) throw new Error(`В исходнике ${location} запрещена зависимость ${request}`);
  }

  function visit(node) {
    if (ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier)) {
      checkSpecifier(node.moduleSpecifier);
    } else if (ts.isImportTypeNode(node)) {
      checkSpecifier(ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      checkSpecifier(node.arguments[0]);
    } else if (ts.isImportEqualsDeclaration(node) || node.kind === ts.SyntaxKind.DeclareKeyword
      || (ts.isIdentifier(node) && node.text === 'require') || ts.getJSDocTags(node).some(ts.isJSDocImportTag)) {
      throw new Error(`В исходнике ${location} запрещены CommonJS и внешние объявления`);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
}

function checkPackageDirectory(graph, module, directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`В исходниках пакета ${module} запрещена символическая ссылка ${entry.name}`);
    if (entry.isDirectory()) checkPackageDirectory(graph, module, file);
    if (entry.isFile() && /\.[cm]?jsx?$/.test(entry.name)) {
      throw new Error(`В пакете ${module} исходник ${entry.name} должен быть написан на TypeScript`);
    }
    if (entry.isFile() && /\.[cm]?tsx?$/.test(entry.name)) {
      checkPackageSource(graph, module, file, readFileSync(file, 'utf8'));
    }
  }
}

if (require.main === module) {
  const graph = JSON.parse(readFileSync(join(__dirname, 'dependencies.json'), 'utf8'));
  const order = checkGraph(graph);
  const directory = join(__dirname, 'contracts');
  for (const file of readdirSync(directory)) {
    if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue;
    checkContract(graph, file.slice(0, -3), readFileSync(join(directory, file), 'utf8'));
  }
  for (const module of sourceBackedContracts) {
    checkPackageDirectory(graph, module, join(packagesDirectory, module, 'src'));
  }
  console.log('Порядок зависимостей:', order.join(' → '));
}

module.exports = { checkGraph, checkContract, checkPackageSource };
