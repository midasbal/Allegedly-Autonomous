// Small constructors for the docs' blocks, so a page reads as its content.

import type { Block, Callout, VisualName } from '../model';

export const h2 = (text: string, id?: string): Block => ({ t: 'h2', text, ...(id ? { id } : {}) });
export const h3 = (text: string, id?: string): Block => ({ t: 'h3', text, ...(id ? { id } : {}) });
export const p = (text: string): Block => ({ t: 'p', text });
export const ul = (...items: string[]): Block => ({ t: 'ul', items });
export const ol = (...items: string[]): Block => ({ t: 'ol', items });
export const table = (head: string[], rows: string[][], caption?: string): Block => ({
  t: 'table',
  head,
  rows,
  ...(caption ? { caption } : {}),
});
export const code = (lang: 'bash' | 'json' | 'text' | 'ts', source: string, title?: string): Block => ({
  t: 'code',
  lang,
  code: source,
  ...(title ? { title } : {}),
});
export const callout = (kind: Callout, title: string, text: string): Block => ({
  t: 'callout',
  kind,
  title,
  text,
});
export const cards = (...items: { title: string; text: string; href: string }[]): Block => ({
  t: 'cards',
  items,
});
export const visual = (name: VisualName, label: string, md: string): Block => ({
  t: 'visual',
  name,
  label,
  md,
});
export const source = (...files: string[]): Block => ({ t: 'source', files });
