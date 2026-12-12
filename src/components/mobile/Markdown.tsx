import React, { useMemo, useState } from 'react';
import { Check, Copy } from 'lucide-react';

/**
 * Copies text; true when it worked. The async clipboard API only exists on secure pages (https,
 * Tailscale); over plain-http LAN access the old execCommand route still works.
 */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/** Code / diff block: horizontal scroll (never wraps code), copy button, diff colouring. */
export const CodeBlock: React.FC<{ code: string; lang?: string; compact?: boolean }> = ({
  code,
  lang,
  compact,
}) => {
  const [copied, setCopied] = useState<null | 'ok' | 'failed'>(null);
  const lines = useMemo(() => code.replace(/\n$/, '').split('\n'), [code]);
  const isDiff = useMemo(() => {
    if (lang) return /^(diff|patch)$/i.test(lang);
    // no language given: guess (a yaml or markdown list is not a diff when it says so)
    let hits = 0;
    for (const l of lines) if (/^[+-]/.test(l) && !/^(\+\+\+|---)/.test(l)) hits++;
    return hits >= 2 && hits >= lines.length * 0.4;
  }, [lang, lines]);

  return (
    <div className={`mx-code ${compact ? 'compact' : ''}`}>
      {!compact && (
        <div className="mx-code-head">
          <span>{lang || (isDiff ? 'diff' : 'code')}</span>
          <button
            type="button"
            className="mx-code-copy"
            onClick={() => {
              copyText(code).then((ok) => {
                setCopied(ok ? 'ok' : 'failed');
                window.setTimeout(() => setCopied(null), 1400);
              });
            }}
          >
            {copied === 'ok' ? <Check size={13} /> : <Copy size={13} />}
            {copied === 'ok' ? 'Copied' : copied === 'failed' ? 'Copy failed' : 'Copy'}
          </button>
        </div>
      )}
      <pre className="mx-code-pre">
        {isDiff
          ? lines.map((ln, i) => (
              <div
                key={i}
                className={
                  ln.startsWith('@@')
                    ? 'mx-diff-hunk'
                    : ln.startsWith('+') && !ln.startsWith('+++')
                      ? 'mx-diff-add'
                      : ln.startsWith('-') && !ln.startsWith('---')
                        ? 'mx-diff-del'
                        : undefined
                }
              >
                {ln || ' '}
              </div>
            ))
          : code.replace(/\n$/, '')}
      </pre>
    </div>
  );
};

type OpenFile = (path: string) => void;

const INLINE_RE =
  /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\s][^*\n]*?\*(?![\w*])|\[[^\]\n]+\]\([^)\s]+\)|https?:\/\/[^\s)<>\]]+|[A-Za-z]:[\\/](?:[^\\/:*?"<>|\s`]+[\\/])*[^\\/:*?"<>|\s`]+\.[A-Za-z0-9]{1,8}(?::\d+)?)/g;

/** Inline code that names a file: has a folder separator and an extension, no spaces. */
const FILE_IN_CODE_RE = /^(?:[A-Za-z]:)?[\w.@~-]*[\\/][^\s`*?"<>|]*\.[A-Za-z][A-Za-z0-9]{0,7}(?::\d+)?$/;

function openExternal(url: string) {
  if (/^https?:\/\//i.test(url)) window.termdesk.openExternal(url).catch(() => {});
}

export function renderInline(str: string, key: string, onOpenFile?: OpenFile): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let last = 0;
  let i = 0;
  // Fresh regex per call: bold text recurses into renderInline, and a shared global regex's
  // lastIndex would be clobbered by the inner call.
  const re = new RegExp(INLINE_RE.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(str)) !== null) {
    if (m.index > last) out.push(str.slice(last, m.index));
    const tok = m[0];
    const k = `${key}-${i++}`;
    if (tok.startsWith('`')) {
      const inner = tok.slice(1, -1);
      // `src/net/Socket.ts` or `Assets\Ui\Hud.uxml:42`: a file the user can open
      out.push(
        onOpenFile && FILE_IN_CODE_RE.test(inner) ? (
          <button key={k} type="button" className="mx-icode mx-icode-link" onClick={() => onOpenFile(inner)}>
            {inner}
          </button>
        ) : (
          <code key={k} className="mx-icode">
            {inner}
          </code>
        )
      );
    } else if (tok.startsWith('**')) {
      out.push(<strong key={k}>{renderInline(tok.slice(2, -2), k, onOpenFile)}</strong>);
    } else if (tok.startsWith('*')) {
      out.push(<em key={k}>{tok.slice(1, -1)}</em>);
    } else if (tok.startsWith('[')) {
      const lm = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok);
      out.push(
        lm ? (
          <a
            key={k}
            href={lm[2]}
            className="mx-link"
            onClick={(e) => {
              e.preventDefault();
              // [Socket.ts](src/net/Socket.ts#L42): a file in the project, not a web page
              if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(lm[2]) && onOpenFile) onOpenFile(lm[2].replace(/#L(\d+)(?:-L?\d+)?$/, ':$1'));
              else openExternal(lm[2]);
            }}
          >
            {lm[1]}
          </a>
        ) : (
          tok
        )
      );
    } else if (/^https?:/i.test(tok)) {
      const clean = tok.replace(/[.,;:]+$/, '');
      out.push(
        <a
          key={k}
          href={clean}
          className="mx-link"
          onClick={(e) => {
            e.preventDefault();
            openExternal(clean);
          }}
        >
          {clean}
        </a>
      );
      if (clean.length < tok.length) out.push(tok.slice(clean.length));
    } else {
      // Windows path: tappable when a preview handler exists, shown as its file name.
      const clean = tok.replace(/[.,;]+$/, '');
      const name = clean.split(/[\\/]/).pop() || clean;
      out.push(
        onOpenFile ? (
          <button key={k} type="button" className="mx-pathlink" title={clean} onClick={() => onOpenFile(clean)}>
            {name}
          </button>
        ) : (
          <code key={k} className="mx-icode">
            {name}
          </code>
        )
      );
      if (clean.length < tok.length) out.push(tok.slice(clean.length));
    }
    last = m.index + tok.length;
  }
  if (last < str.length) out.push(str.slice(last));
  return out;
}

const LIST_RE = /^(\s*)([-*+•]|\d{1,3}[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function splitRow(row: string): string[] {
  return row
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

/** Small, dependency-free Markdown for chat messages (GFM subset agents actually use). */
export const Markdown: React.FC<{ text: string; onOpenFile?: OpenFile }> = ({ text, onOpenFile }) => {
  const blocks = useMemo(() => {
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    const out: React.ReactNode[] = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();
      const key = `b${i}`;

      if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
        const fence = trimmed.slice(0, 3);
        const lang = trimmed.slice(3).trim();
        const code: string[] = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith(fence)) code.push(lines[i++]);
        i++;
        out.push(<CodeBlock key={key} code={code.join('\n')} lang={lang} />);
        continue;
      }
      if (!trimmed) {
        i++;
        continue;
      }
      const h = /^(#{1,6})\s+(.*)$/.exec(trimmed);
      if (h) {
        const lvl = Math.min(h[1].length, 4);
        const Tag = `h${lvl + 1}` as 'h2' | 'h3' | 'h4' | 'h5';
        out.push(
          <Tag key={key} className={`mx-h mx-h${lvl}`}>
            {renderInline(h[2].replace(/\s+#+$/, ''), key, onOpenFile)}
          </Tag>
        );
        i++;
        continue;
      }
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
        out.push(<hr key={key} className="mx-hr" />);
        i++;
        continue;
      }
      if (trimmed.startsWith('>')) {
        const q: string[] = [];
        while (i < lines.length && lines[i].trim().startsWith('>')) q.push(lines[i++].trim().replace(/^>\s?/, ''));
        out.push(
          <blockquote key={key} className="mx-quote">
            <Markdown text={q.join('\n')} onOpenFile={onOpenFile} />
          </blockquote>
        );
        continue;
      }
      if (trimmed.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
        const head = splitRow(trimmed);
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(splitRow(lines[i++]));
        out.push(
          <div key={key} className="mx-table-wrap">
            <table className="mx-table">
              <thead>
                <tr>
                  {head.map((c, ci) => (
                    <th key={ci}>{renderInline(c, `${key}h${ci}`, onOpenFile)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, ri) => (
                  <tr key={ri}>
                    {head.map((_, ci) => (
                      <td key={ci}>{renderInline(r[ci] || '', `${key}r${ri}c${ci}`, onOpenFile)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
        continue;
      }
      const lm = LIST_RE.exec(line);
      if (lm) {
        const ordered = /\d/.test(lm[2]);
        const items: Array<{ depth: number; text: string; num?: string; code: Array<{ code: string; lang: string }> }> = [];
        const baseIndent = lm[1].length;
        while (i < lines.length) {
          const m = LIST_RE.exec(lines[i]);
          const indentedFence = items.length > 0 && /^\s{2,}(```|~~~)/.test(lines[i]);
          if (indentedFence) {
            // a code block inside the item (indented fence): its own block, lines kept
            const indent = (/^\s*/.exec(lines[i]) || [''])[0].length;
            const fence = lines[i].trim().slice(0, 3);
            const lang = lines[i].trim().slice(3).trim();
            const code: string[] = [];
            i++;
            while (i < lines.length && !lines[i].trim().startsWith(fence)) {
              const l = lines[i++];
              code.push(l.slice(Math.min(indent, (/^\s*/.exec(l) || [''])[0].length)));
            }
            i++;
            items[items.length - 1].code.push({ code: code.join('\n'), lang });
            // a blank line after the block may be followed by more items of the same list
            while (i < lines.length && !lines[i].trim() && i + 1 < lines.length && LIST_RE.test(lines[i + 1])) i++;
          } else if (m) {
            items.push({
              depth: Math.min(3, Math.max(0, Math.round((m[1].length - baseIndent) / 2))),
              text: m[3],
              num: /\d/.test(m[2]) ? m[2].replace(/[.)]$/, '') : undefined,
              code: [],
            });
            i++;
          } else if (!lines[i].trim() && items.length && i + 1 < lines.length && /^\s{2,}(```|~~~)/.test(lines[i + 1])) {
            i++; // blank line between an item and its code block
          } else if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length) {
            items[items.length - 1].text += ` ${lines[i].trim()}`;
            i++;
          } else break;
        }
        out.push(
          <div key={key} className={`mx-list ${ordered ? 'ordered' : ''}`}>
            {items.map((it, li) => (
              <div key={li} className="mx-li" style={{ paddingLeft: `${it.depth * 16}px` }}>
                <span className="mx-li-mark">{it.num ? `${it.num}.` : it.depth ? '◦' : '•'}</span>
                <span className="mx-li-body">
                  {renderInline(it.text, `${key}-${li}`, onOpenFile)}
                  {it.code.map((c, ci) => (
                    <CodeBlock key={ci} code={c.code} lang={c.lang} />
                  ))}
                </span>
              </div>
            ))}
          </div>
        );
        continue;
      }
      const para: string[] = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(```|~~~|#{1,6}\s|>)/.test(lines[i].trim()) &&
        !LIST_RE.test(lines[i]) &&
        !(lines[i].includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]))
      ) {
        para.push(lines[i++].trim());
      }
      out.push(
        <p key={key} className="mx-p">
          {renderInline(para.join(' '), key, onOpenFile)}
        </p>
      );
    }
    return out;
  }, [text, onOpenFile]);

  return <div className="mx-md">{blocks}</div>;
};
