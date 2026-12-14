/**
 * Minimal CSS scanner: finds declarations (`property: value`) in a stylesheet
 * or a `style` attribute and lets the caller replace individual values, with
 * everything else (selectors, comments, whitespace, at-rules) kept verbatim.
 */

export interface CssScan {
  /** The rewritten CSS text. */
  css: string;
  /** At-rule preludes seen at any depth, lower-cased (`@media (...)`, `@import ...`). */
  atRules: string[];
}

const DECLARATION = /^((?:\s|\/\*[\s\S]*?\*\/)*)([-\w]+)(\s*:\s*)([\s\S]*?)(\s*)$/;

/**
 * @param css        stylesheet text, or the contents of a `style` attribute
 * @param inBlock    true for `style` attributes (text is a declaration list)
 * @param onDeclaration  returns the replacement value, or null to keep it
 */
export function rewriteCss(
  css: string,
  inBlock: boolean,
  onDeclaration: (property: string, value: string) => string | null,
): CssScan {
  const atRules: string[] = [];
  let out = '';
  let copied = 0;
  let depth = inBlock ? 1 : 0;
  let segStart = 0;

  const declaration = (start: number, end: number) => {
    const m = DECLARATION.exec(css.slice(start, end));
    if (!m) return;
    const value = m[4] as string;
    const replacement = onDeclaration((m[2] as string).toLowerCase(), value);
    if (replacement === null || replacement === value) return;
    const valueStart =
      start + (m[1] as string).length + (m[2] as string).length + (m[3] as string).length;
    out += css.slice(copied, valueStart) + replacement;
    copied = valueStart + value.length;
  };
  const prelude = (start: number, end: number) => {
    const text = css
      .slice(start, end)
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .trim();
    if (text.startsWith('@')) atRules.push(text.toLowerCase());
  };

  const n = css.length;
  for (let i = 0; i < n; i++) {
    const c = css.charAt(i);
    if (c === '/' && css.charAt(i + 1) === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 1;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && css.charAt(j) !== c) j += css.charAt(j) === '\\' ? 2 : 1;
      i = j;
    } else if (c === '(') {
      // Skip to the matching parenthesis: url(data:...;base64,...) contains
      // both ";" and ":".
      let level = 1;
      let j = i + 1;
      for (; j < n && level > 0; j++) {
        const d = css.charAt(j);
        if (d === '(') level++;
        else if (d === ')') level--;
      }
      i = j - 1;
    } else if (c === '{') {
      prelude(segStart, i);
      depth++;
      segStart = i + 1;
    } else if (c === '}') {
      if (depth >= 1) declaration(segStart, i);
      depth = Math.max(0, depth - 1);
      segStart = i + 1;
    } else if (c === ';') {
      if (depth >= 1) declaration(segStart, i);
      else prelude(segStart, i);
      segStart = i + 1;
    }
  }
  if (depth >= 1 && segStart < n) declaration(segStart, n);
  out += css.slice(copied);
  return { css: out, atRules };
}
