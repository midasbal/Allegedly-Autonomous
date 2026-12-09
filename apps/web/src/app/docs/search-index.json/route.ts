import { buildPages } from '../../../lib/docs/pages';
import { entriesOf } from '../../../lib/docs/search';

// The search index of the docs: one static JSON file, made at build time from every page's title, headings and text. The search
// dialog fetches it the first time it opens. No service, nothing sent anywhere.
export const dynamic = 'force-static';

export function GET(): Response {
  const entries = buildPages().flatMap(entriesOf);
  return Response.json(entries, { headers: { 'Cache-Control': 'public, max-age=300' } });
}
