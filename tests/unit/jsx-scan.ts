/** Reading JSX source as text, for the tests that hold forms to a convention. */

/** The opening tag that starts at `from`, braces and comments passed over. */
export function openingTag(source: string, from: number): string {
  let depth = 0;
  for (let at = from; at < source.length; at += 1) {
    const char = source[at];
    if (depth === 0 && source.startsWith('//', at)) {
      at = source.indexOf('\n', at);
      continue;
    }
    if (char === '{') depth += 1;
    else if (char === '}') depth -= 1;
    else if (char === '>' && depth === 0 && source[at - 1] !== '=') {
      return source.slice(from, at + 1);
    }
  }
  return source.slice(from);
}
