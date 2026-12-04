import { marked, type MarkedToken, type Token } from 'marked';

export type ArchiveRun = {
  text: string; bold?: boolean; italic?: boolean; strike?: boolean; code?: boolean; url?: string;
};
export type ArchiveBlock =
  | { type: 'text' | 'heading' | 'code'; runs: ArchiveRun[]; depth?: number }
  | { type: 'rule' }
  | { type: 'quote'; blocks: ArchiveBlock[] }
  | { type: 'list'; start: number | null; items: ArchiveBlock[][] }
  | { type: 'table'; rows: ArchiveRun[][][] };

function externalUrl(value: string) {
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* Relative URLs are not links to the home server. */ }
  return undefined;
}

// Only the built-in lexer is used. Its tokens become data, never executable HTML.
function inline(tokens: Token[], style: Omit<ArchiveRun, 'text'> = {}): ArchiveRun[] {
  const runs: ArchiveRun[] = [];
  for (const token of tokens as MarkedToken[]) {
    switch (token.type) {
      case 'strong': runs.push(...inline(token.tokens, { ...style, bold: true })); break;
      case 'em': runs.push(...inline(token.tokens, { ...style, italic: true })); break;
      case 'del': runs.push(...inline(token.tokens, { ...style, strike: true })); break;
      case 'link': runs.push(...inline(token.tokens, { ...style, url: externalUrl(token.href) })); break;
      case 'codespan': runs.push({ ...style, code: true, text: token.text }); break;
      case 'br': runs.push({ ...style, text: '\n' }); break;
      case 'checkbox': runs.push({ ...style, text: token.checked ? '☑ ' : '☐ ' }); break;
      case 'text':
        if (token.tokens) runs.push(...inline(token.tokens, style));
        else runs.push({ ...style, text: token.text });
        break;
      default:
        if ('text' in token) runs.push({ ...style, text: token.text });
    }
  }
  return runs;
}
function blocks(tokens: Token[]): ArchiveBlock[] {
  const result: ArchiveBlock[] = [];
  for (const token of tokens as MarkedToken[]) {
    switch (token.type) {
      case 'space': case 'def': break;
      case 'hr': result.push({ type: 'rule' }); break;
      case 'heading': result.push({ type: 'heading', depth: token.depth, runs: inline(token.tokens) }); break;
      case 'code': result.push({ type: 'code', runs: [{ text: token.text }] }); break;
      case 'blockquote': result.push({ type: 'quote', blocks: blocks(token.tokens) }); break;
      case 'table':
        result.push({ type: 'table', rows: [token.header, ...token.rows].map(row => row.map(cell => inline(cell.tokens))) });
        break;
      case 'list':
        result.push({ type: 'list', start: token.ordered ? Number(token.start) : null,
          items: token.items.map(item => blocks(item.tokens)) });
        break;
      case 'paragraph': result.push({ type: 'text', runs: inline(token.tokens) }); break;
      default: result.push({ type: 'text', runs: inline([token]) });
    }
  }
  return result;
}

export function archiveMarkdown(source: string): ArchiveBlock[] {
  // A malformed historical document must remain readable even if the parser rejects it.
  try { return blocks(marked.lexer(source, { gfm: true })); }
  catch { return [{ type: 'text', runs: [{ text: source }] }]; }
}
