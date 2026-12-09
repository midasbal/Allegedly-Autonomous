import Link from 'next/link';

const LINKS: readonly { href: string; label: string; accent?: boolean }[] = [
  { href: '/app', label: 'Open the app', accent: true },
  { href: '/', label: 'Home' },
  { href: '/app/verify', label: 'Verify a receipt' },
  { href: '/docs', label: 'Docs' },
];

/**
 * The ways back from a notice. `plain` renders ordinary anchors, for the global error page: it replaces the whole document and
 * may have no router to lean on, and a full page load is what a visitor after an error wants anyway.
 */
export function NoticeLinks({ plain = false }: { plain?: boolean }) {
  return (
    <>
      {LINKS.map((link) => {
        const className = `btn${link.accent ? ' btn--accent' : ''}`;
        const arrow = link.accent ? (
          <span className="btn__arrow" aria-hidden="true">
            →
          </span>
        ) : null;
        return plain ? (
          <a key={link.href} className={className} href={link.href}>
            {link.label}
            {arrow}
          </a>
        ) : (
          <Link key={link.href} className={className} href={link.href}>
            {link.label}
            {arrow}
          </Link>
        );
      })}
    </>
  );
}
