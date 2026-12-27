import type { Node } from 'web-tree-sitter';
import type { RawFile } from '../file/fileTypes.js';
import { type Definition, definition, withSyntaxTree } from './definitions.js';

interface Binding {
  name: string;
  source?: string;
}
interface Reference {
  name: string;
  line: number;
  kind: 'call' | 'argument';
}
export interface Callable extends Definition {
  references: Reference[];
}

const isIdentifier = (n: Node | null): n is Node => n?.type === 'identifier';
const typeOnly = (n: Node) => n.children.some((c) => c?.type === 'type');
const functions = [
  'function_declaration',
  'generator_function_declaration',
  'arrow_function',
  'function_expression',
  'generator_function',
];

// A local binding with the same name makes resolution uncertain. Drop that
// name for this function rather than guessing at nested lexical scopes.
function references(fn: Node): Reference[] {
  const local = new Set<string>();
  const bind = (n: Node | null) => {
    if (!n) return;
    if (n.type === 'identifier') local.add(n.text);
    else
      for (const id of n.descendantsOfType(['identifier', 'shorthand_property_identifier_pattern'])) local.add(id.text);
  };
  const bindParams = (n: Node) => {
    bind(n.childForFieldName('parameters'));
    bind(n.childForFieldName('parameter'));
  };
  bindParams(fn);
  const body = fn.childForFieldName('body');
  if (!body) return [];
  for (const node of body.descendantsOfType([
    ...functions,
    'variable_declarator',
    'class_declaration',
    'catch_clause',
    'method_definition',
    'for_in_statement',
  ])) {
    bind(node.childForFieldName('name'));
    bind(node.childForFieldName('left'));
    bindParams(node);
  }
  const result: Reference[] = [];
  const seen = new Set<string>();
  function add(n: Node | null, kind: Reference['kind']) {
    if (!n) return;
    const object = n.type === 'member_expression' ? n.childForFieldName('object') : n;
    const property = n.childForFieldName('property');
    if (!isIdentifier(object) || local.has(object.text)) return;
    if (object !== n && property?.type !== 'property_identifier') return;
    const name = property ? `${object.text}.${property.text}` : object.text;
    if (seen.has(name)) return;
    seen.add(name);
    result.push({ name, kind, line: n.startPosition.row + 1 });
  }
  for (const call of body.descendantsOfType('call_expression')) {
    add(call.childForFieldName('function'), 'call');
    for (const arg of call.childForFieldName('arguments')?.namedChildren ?? []) add(arg, 'argument');
  }
  return result;
}

function callable(node: Node, detailed: boolean): Callable | undefined {
  const def = definition(node, detailed);
  if (!def) return;
  const value = node.type === 'variable_declarator' ? node.childForFieldName('value') : node;
  if (!value) return;
  // Curried libraries often export a function wrapped as curry(function() {}).
  const fn =
    value.type === 'call_expression'
      ? value.childForFieldName('arguments')?.namedChildren.find((n) => n && functions.includes(n.type))
      : value;
  if (fn && functions.includes(fn.type)) return { ...def, references: references(fn) };
}

function parse(root: Node, detailed: boolean) {
  const imports = new Map<string, Binding>(),
    exports = new Map<string, Binding>(),
    locals = new Map<string, Callable>();
  for (const node of root.namedChildren) {
    if (!node) continue;
    const source = node.childForFieldName('source')?.text.slice(1, -1);
    if (node.type === 'import_statement') {
      if (!source || typeOnly(node)) continue;
      const clause = node.namedChildren.find((n) => n?.type === 'import_clause');
      if (!clause) continue;
      const primary = clause.namedChildren.find((n) => n?.type === 'identifier');
      if (primary) imports.set(primary.text, { source, name: 'default' });
      const namespace = clause.namedChildren.find((n) => n?.type === 'namespace_import')?.firstNamedChild;
      if (namespace) imports.set(namespace.text, { source, name: '*' });
      for (const spec of clause.descendantsOfType('import_specifier')) {
        const name = spec.childForFieldName('name')?.text;
        if (name && !typeOnly(spec)) imports.set(spec.childForFieldName('alias')?.text ?? name, { name, source });
      }
      continue;
    }
    const exported = node.type === 'export_statement';
    const decl = exported ? node.childForFieldName('declaration') : node;
    if (exported && !decl) {
      if (typeOnly(node)) continue;
      const value = node.childForFieldName('value');
      if (isIdentifier(value)) exports.set('default', { name: value.text });
      for (const spec of node.descendantsOfType('export_specifier')) {
        const name = spec.childForFieldName('name')?.text;
        if (name && !typeOnly(spec)) exports.set(spec.childForFieldName('alias')?.text ?? name, { name, source });
      }
      continue;
    }
    if (!decl) continue;
    const items =
      decl.type === 'lexical_declaration' || decl.type === 'variable_declaration'
        ? decl.namedChildren.filter((child) => child?.type === 'variable_declarator')
        : [decl];
    for (const item of items) {
      if (!item) continue;
      const fn = callable(item, detailed);
      if (!fn) continue;
      locals.set(fn.name, fn);
      if (exported)
        exports.set(node.children.some((n) => n?.type === 'default') ? 'default' : fn.name, { name: fn.name });
    }
  }
  return { imports, exports, locals };
}

export const readCallModule = (file: RawFile, detailed = false) =>
  withSyntaxTree(file, (root) => parse(root, detailed));
