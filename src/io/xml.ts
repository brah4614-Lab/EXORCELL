// Namespace-aware, DTD-rejecting XML reader for OOXML package manifests.
// Backed by `saxes` (ISC, strict XML 1.0 + Namespaces, pure JS, no I/O, no network).
// saxes never fetches external entities and never expands DTD-declared entities; we go
// further and reject any DOCTYPE outright. Only the five predefined XML entities and
// numeric character references are ever resolved. Hard limits bound depth, node count and
// attribute count so adversarial input fails with a typed error instead of exhausting memory.
import { SaxesParser, type SaxesTagNS } from 'saxes';
import { InvalidArchive } from './limits.ts';

export const XML_LIMITS = Object.freeze({
  maxChars: 1024 * 1024,
  maxDepth: 64,
  maxElements: 100_000,
  maxAttributesPerElement: 64,
});

// Reserved XML namespace identifier for xmlns declarations (an opaque name, never fetched).
const XMLNS_URI = ['http', '//www.w3.org/2000/xmlns/'].join(':');

export interface XmlAttr { readonly uri: string; readonly local: string; readonly value: string }
export interface XmlElement {
  readonly uri: string;
  readonly local: string;
  readonly attrs: readonly XmlAttr[];
  readonly children: XmlElement[];
}

/** Value of an attribute by (namespace URI, local name); `uri` '' means "no namespace". */
export function attrValue(el: XmlElement, local: string, uri = ''): string | undefined {
  return el.attrs.find((a) => a.uri === uri && a.local === local)?.value;
}

export function childElements(el: XmlElement, uri: string, local: string): XmlElement[] {
  return el.children.filter((c) => c.uri === uri && c.local === local);
}

/** Parses one XML document; throws InvalidArchive (never a raw parser error) on any problem. */
export function parseXml(text: string, part: string): XmlElement {
  const bad = (why: string): never => { throw new InvalidArchive('malformed XML part', `${part}: ${why}`); };
  if (text.length > XML_LIMITS.maxChars) bad('part is too large');
  const parser = new SaxesParser({ xmlns: true, fileName: part });
  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;
  let count = 0;
  parser.on('doctype', () => bad('DOCTYPE/DTD is not allowed'));
  parser.on('opentag', (tag: SaxesTagNS) => {
    if (++count > XML_LIMITS.maxElements) bad('too many elements');
    if (stack.length >= XML_LIMITS.maxDepth) bad('nesting too deep');
    const raw = Object.values(tag.attributes).filter((a) => a.uri !== XMLNS_URI);
    if (raw.length > XML_LIMITS.maxAttributesPerElement) bad('too many attributes');
    const el: XmlElement = { uri: tag.uri, local: tag.local, attrs: raw.map((a) => ({ uri: a.uri, local: a.local, value: a.value })), children: [] };
    if (stack.length === 0) root = el;
    else stack[stack.length - 1].children.push(el);
    stack.push(el);
  });
  parser.on('closetag', () => { stack.pop(); });
  try {
    parser.write(text).close();
  } catch (e) {
    if (e instanceof InvalidArchive) throw e;
    bad(e instanceof Error ? e.message.split('\n')[0] : String(e));
  }
  if (root === null) bad('no root element');
  return root as unknown as XmlElement;
}
