export type WordmarkVariant = 1 | 2 | 3;

type Props = {
  variant?: WordmarkVariant;
  /** font size of the mark, any CSS length; the parts scale from it */
  size?: string;
  className?: string;
};

/**
 * The logo is a wordmark, no symbol.
 *  1. "allegedly" in serif italic, "AUTONOMOUS" in heavy grotesk (the default)
 *  2. both words in grotesk, a thin accent-colour strike through "Allegedly"
 *  3. both words in grotesk, only the first A of "Allegedly" in accent-colour serif italic
 */
export function Wordmark({ variant = 1, size, className }: Props) {
  const style = size ? { fontSize: size } : undefined;
  return (
    <span className={`wm wm--${variant}${className ? ` ${className}` : ''}`} style={style}>
      <span className="visually-hidden">Allegedly Autonomous</span>
      <span aria-hidden="true" className="wm__visual">
        {variant === 1 && (
          <>
            <span className="wm__serif">allegedly</span> <span className="wm__heavy">AUTONOMOUS</span>
          </>
        )}
        {variant === 2 && (
          <>
            <span className="wm__strike">Allegedly</span> <span>Autonomous</span>
          </>
        )}
        {variant === 3 && (
          <span>
            <span className="wm__first">A</span>llegedly Autonomous
          </span>
        )}
      </span>
    </span>
  );
}
