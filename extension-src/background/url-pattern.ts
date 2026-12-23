/** Finds a pattern anywhere in an address, in any case; a star stands for any characters. */
export function containsPattern(url: string, pattern: string): boolean {
  const text = url.toLowerCase();
  let from = 0;
  return pattern
    .toLowerCase()
    .split('*')
    .every((part) => {
      const at = text.indexOf(part, from);
      from = at + part.length;
      return at >= 0;
    });
}
