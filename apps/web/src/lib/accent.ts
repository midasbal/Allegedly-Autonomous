// The accent theme: four candidates, chosen with ?accent=yellow|ochre|ultramarine|verdigris on any page, kept for the
// browser tab (sessionStorage) so it survives client-side navigation, and switchable on /brand. Yellow is the default
// and is the absence of the attribute. The colours themselves are tokens in styles/tokens.css.

export const ACCENTS = ['yellow', 'ochre', 'ultramarine', 'verdigris'] as const;
export type Accent = (typeof ACCENTS)[number];

export const ACCENT_STORAGE_KEY = 'aa-accent';

export function isAccent(value: unknown): value is Accent {
  return typeof value === 'string' && (ACCENTS as readonly string[]).includes(value);
}

/**
 * Runs in <head> before first paint, so the page never flashes the default accent. The list of names is written out in
 * the script because it runs outside the bundle; the test checks it equals ACCENTS.
 */
export const ACCENT_BOOT_SCRIPT = `(function(){try{var ok=${JSON.stringify(ACCENTS)};var q=new URLSearchParams(location.search).get('accent');if(q&&ok.indexOf(q)>-1){sessionStorage.setItem('${ACCENT_STORAGE_KEY}',q)}var a=sessionStorage.getItem('${ACCENT_STORAGE_KEY}');if(a&&ok.indexOf(a)>-1&&a!=='yellow'){document.documentElement.setAttribute('data-accent',a)}}catch(e){}})();`;

/** Used by the switcher on /brand: set the accent on the page now, remember it, and put it in the address. */
export function applyAccent(accent: Accent): void {
  const root = document.documentElement;
  if (accent === 'yellow') root.removeAttribute('data-accent');
  else root.setAttribute('data-accent', accent);
  try {
    sessionStorage.setItem(ACCENT_STORAGE_KEY, accent);
    const url = new URL(window.location.href);
    url.searchParams.set('accent', accent);
    window.history.replaceState(window.history.state, '', url);
  } catch {
    // storage or history may be blocked; the page still changed
  }
}

export function currentAccent(): Accent {
  const value = document.documentElement.getAttribute('data-accent');
  return isAccent(value) ? value : 'yellow';
}
