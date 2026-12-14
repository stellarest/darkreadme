/**
 * Minimal glob matching for --include / --exclude and path arguments:
 * `*`, `**`, `?`, `[abc]`, `{a,b}`. Paths use forward slashes. A pattern
 * without a slash matches the file name at any depth, like .gitignore.
 */

export function globToRegExp(pattern: string): RegExp {
  let glob = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!glob.includes('/')) glob = `**/${glob}`;
  let re = '';
  let braces = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob.charAt(i);
    if (c === '*') {
      if (glob.charAt(i + 1) === '*') {
        if (glob.charAt(i + 2) === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '[') {
      const close = glob.indexOf(']', i + 2);
      if (close === -1) re += '\\[';
      else {
        const body = glob.slice(i + 1, close).replace(/\\/g, '\\\\');
        re += `[${body.startsWith('!') ? `^${body.slice(1)}` : body}]`;
        i = close;
      }
    } else if (c === '{') {
      braces++;
      re += '(?:';
    } else if (c === '}' && braces > 0) {
      braces--;
      re += ')';
    } else if (c === ',' && braces > 0) re += '|';
    else re += c.replace(/[.+^$()|\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export function matchesAny(path: string, patterns: readonly RegExp[]): boolean {
  const normalized = path.replace(/\\/g, '/').replace(/^\.\//, '');
  return patterns.some((p) => p.test(normalized));
}
