import type { Node, Point } from 'web-tree-sitter';
import { Parser } from 'web-tree-sitter';
import type { RawFile } from '../file/fileTypes.js';
import { loadLanguage } from '../treeSitter/loadLanguage.js';

export interface Definition {
  name: string;
  start: number;
  end: number;
  span?: Span;
  doc?: Span;
}

export interface Span {
  start: Point;
  end: Point;
}

function span(node: Node): Span {
  // TypeScript can attach a trailing comment to the statement block even
  // after its closing brace. Stop at the final non-comment syntax token.
  let last = node;
  while (last.lastChild) {
    let child: Node | null = last.lastChild;
    while (child?.type === 'comment') child = child.previousSibling;
    if (!child) break;
    last = child;
  }
  return { start: node.startPosition, end: last.endPosition };
}

const grammars = new Map<string, Promise<Parser>>();
let init: Promise<void> | undefined;

// Only the WASM parsers are shared. Trees are released before the next
// request, and no repository source is retained in a global result cache.
function parserFor(lang: string) {
  const existing = grammars.get(lang);
  if (existing) return existing;
  const loading = (async () => {
    init ??= Parser.init();
    await init;
    const grammar = await loadLanguage(lang);
    const parser = new Parser();
    parser.setLanguage(grammar);
    return parser;
  })();
  grammars.set(lang, loading);
  loading.catch(() => grammars.delete(lang));
  return loading;
}

export function grammar(path: string) {
  if (/\.tsx$/i.test(path)) return 'tsx';
  if (/\.[cm]?ts$/i.test(path)) return 'typescript';
  if (/\.[cm]?jsx?$/i.test(path)) return 'javascript';
  return undefined;
}

const kinds = [
  'function_declaration',
  'generator_function_declaration',
  'class_declaration',
  'method_definition',
  'variable_declarator',
  'interface_declaration',
  'type_alias_declaration',
  'enum_declaration',
];

export function definition(node: Node, detailed = false): Definition | undefined {
  const name = node.childForFieldName('name');
  if (!name || node.hasError || name.text.length > 100) return;
  const privateMethod = node.type === 'method_definition' && name.type === 'private_property_identifier';
  if (!(privateMethod ? /^#[a-zA-Z_$][\w$]*$/ : /^[\w$]+$/).test(name.text)) return;
  let envelope = node;
  if (node.type === 'variable_declarator' && node.parent) envelope = node.parent;
  if (envelope.parent?.type === 'export_statement') envelope = envelope.parent;
  const result: Definition = {
    name: name.text,
    start: envelope.startPosition.row + 1,
    end: envelope.endPosition.row + 1,
  };
  if (detailed) {
    // Keep the enclosing statement for packing, but isolate sibling declarators
    // and methods sharing a line when checking query words.
    const variable = node.type === 'variable_declarator';
    result.span = span(variable ? node : envelope);
    const prev = envelope.previousSibling;
    if (
      (!variable || !node.previousNamedSibling) &&
      prev?.type === 'comment' &&
      prev.text.startsWith('/**') &&
      envelope.startPosition.row - prev.endPosition.row <= 1
    )
      result.doc = span(prev);
  }
  return result;
}

// Keep all tree access inside a synchronous visitor. A caller can cache its
// plain data for a query, never the underlying WASM nodes.
export async function withSyntaxTree<T>(file: RawFile, visit: (root: Node) => T): Promise<T | undefined> {
  const lang = grammar(file.path);
  if (!lang || file.content.length > 256 * 1024) return;
  const parser = await parserFor(lang);
  const tree = parser.parse(file.content);
  try {
    if (tree && !tree.rootNode.hasError) return visit(tree.rootNode);
  } finally {
    tree?.delete();
    parser.reset();
  }
}

export function parseDefinitions(file: RawFile, detailed = false) {
  return withSyntaxTree(file, (root) => {
    const nodes = root.descendantsOfType(grammar(file.path) === 'javascript' ? kinds.slice(0, 5) : kinds);
    return nodes.flatMap((node) => definition(node, detailed) ?? []);
  });
}

export async function readDefinitions(file: RawFile): Promise<Definition[]> {
  return (await parseDefinitions(file)) ?? [];
}
