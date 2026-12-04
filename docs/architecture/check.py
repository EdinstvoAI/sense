"""Check the proposed package graph and its TypeScript contract imports."""

import json
from graphlib import TopologicalSorter
from pathlib import Path
import re


ROOT = Path(__file__).resolve().parent
TYPE_EDGE = re.compile(r"^(?:import|export) type\b.*? from '\./([a-z]+)\.js';$", re.MULTILINE)
MODULE_EDGE = re.compile(r"\bfrom\s+['\"]|\b(?:import|require)\s*(?:\(|['\"])")


def main():
    graph = json.loads((ROOT / 'dependencies.json').read_text(encoding='utf-8'))
    for module, dependencies in graph.items():
        unknown = set(dependencies) - graph.keys()
        if unknown:
            raise ValueError(f'{module}: unknown dependencies {sorted(unknown)}')
    order = tuple(TopologicalSorter(graph).static_order())

    for contract in sorted((ROOT / 'contracts').glob('*.ts')):
        if contract.name.endswith('.test.ts'):
            continue
        source = contract.read_text(encoding='utf-8')
        if MODULE_EDGE.search(TYPE_EDGE.sub('', source)):
            raise ValueError(f'{contract.name}: contract imports must use local type-only edges')
        denied = set(TYPE_EDGE.findall(source)) - set(graph[contract.stem])
        if denied:
            raise ValueError(f'{contract.name}: undeclared imports {sorted(denied)}')

    print('Порядок зависимостей:', ' → '.join(order))


if __name__ == '__main__':
    main()
