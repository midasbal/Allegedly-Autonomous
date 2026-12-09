import Link from 'next/link';
import { parseInline } from '@/lib/docs/model';

/** Inline text of the docs: `code`, **bold** and [links](href). An address that starts with "/" is this site's own. */
export function Inline({ text }: { text: string }) {
  return (
    <>
      {parseInline(text).map((node, i) => {
        switch (node.k) {
          case 'code':
            return (
              <code key={i} className="dx-code">
                {node.text}
              </code>
            );
          case 'bold':
            return <strong key={i}>{node.text}</strong>;
          case 'link':
            return node.href.startsWith('/') || node.href.startsWith('#') ? (
              <Link key={i} href={node.href} className="dx-link">
                {node.text}
              </Link>
            ) : (
              <a key={i} href={node.href} className="dx-link" target="_blank" rel="noopener noreferrer">
                {node.text}
                <span className="visually-hidden"> (opens in a new tab)</span>
              </a>
            );
          default:
            return <span key={i}>{node.text}</span>;
        }
      })}
    </>
  );
}
