/** Absolute macOS / Linux paths in terminal output and chat text (Windows paths have their own patterns). */
export interface PathHit {
  index: number;
  text: string;
}

// Quoted: spaces allowed. Bare: at least two segments, so `/clear`, `/help` and "and/or" stay text.
const QUOTED = /["'`](~?\/[^"'`\r\n<>|*?\t]{2,})["'`]/g;
const BARE = /(?:^|[\s([{=])(~?\/(?:[^\s"'`<>|*?()[\]{}/:]+\/)+[^\s"'`<>|*?()[\]{}/:]*(?::\d+(?::\d+)?)?)/g;

export function findPosixPaths(text: string): PathHit[] {
  const hits: PathHit[] = [];
  const add = (index: number, raw: string) => {
    const clean = raw.replace(/[.,;:]+$/, '');
    if (clean.length < 4 || clean.startsWith('//')) return;
    if (hits.some((h) => index < h.index + h.text.length && index + clean.length > h.index)) return;
    hits.push({ index, text: clean });
  };
  for (const re of [QUOTED, BARE]) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) add(m.index + m[0].indexOf(m[1]), m[1]);
  }
  return hits;
}
