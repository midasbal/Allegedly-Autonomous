import Link from 'next/link';
import { Eyebrow } from './Eyebrow';

type Props = {
  tag: string;
  title: string;
  body: string;
  links?: readonly { label: string; href: string }[];
};

/** A plain "being built" page for a route that does not exist yet. Not part of the final site. */
export function Placeholder({ tag, title, body, links = [] }: Props) {
  return (
    <section className="section placeholder">
      <div className="wrap">
        <Eyebrow tag="Placeholder" label={tag} />
        <h1 className="placeholder__title display">{title}</h1>
        <p className="lede placeholder__body">{body}</p>
        <div className="placeholder__actions">
          {links.map((link) => (
            <a key={link.href} className="btn" href={link.href} target="_blank" rel="noopener noreferrer">
              {link.label}
              <span className="visually-hidden"> (opens in a new tab)</span>
            </a>
          ))}
          <Link className="btn" href="/">
            Back to the start
          </Link>
        </div>
      </div>
    </section>
  );
}
