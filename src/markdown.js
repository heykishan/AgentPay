// Tiny Markdown renderer for the subset the articles use:
// ## / ### headings, paragraphs, - and 1. lists, > quotes, pipe tables, **bold**, *italic*, `code`, [links](url).
import { escapeHtml } from './util.js';

export function parseFrontmatter(src) {
  const m = src.replace(/\r/g, '').match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: src.trim() };
  const meta = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return { meta, body: m[2].trim() };
}

export const splitBlocks = (md) => md.replace(/\r/g, '').trim().split(/\n\s*\n/).filter((b) => b.trim());

const isHeading = (b) => /^#{1,6}\s/.test(b);

// The free preview: the first N prose paragraphs, stopping at the first heading.
export function previewBlocks(md, paras) {
  const out = [];
  for (const b of splitBlocks(md)) {
    if (isHeading(b) || out.length >= paras) break;
    out.push(b);
  }
  return out.join('\n\n');
}

function inline(s) {
  return escapeHtml(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+|\/[^)\s]*)\)/g, '<a href="$2">$1</a>');
}

function renderTable(lines) {
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const head = cells(lines[0]);
  const aligns = cells(lines[1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-+:$/.test(c) ? 'right' : ''));
  const numeric = (c) => /^[-+~≈]?[$₹]?[\d.,]+\s?(%|mm|m|km|ha|°C|days)?$/.test(c);
  const td = (tag, c, i) => {
    const align = aligns[i] || (tag === 'td' && numeric(c) ? 'right' : '');
    return `<${tag}${align ? ` style="text-align:${align}"` : ''}>${inline(c)}</${tag}>`;
  };
  const body = lines.slice(2).map((l) => `<tr>${cells(l).map((c, i) => td('td', c, i)).join('')}</tr>`).join('');
  return `<div class="table-wrap"><table><thead><tr>${head.map((c, i) => td('th', c, i)).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function renderBlock(block) {
  const lines = block.split('\n');
  const first = lines[0];
  const h = first.match(/^(#{1,6})\s+(.*)$/);
  if (h) {
    const level = Math.min(Math.max(h[1].length, 2), 4);
    const rest = lines.slice(1).join('\n').trim();
    return `<h${level}>${inline(h[2])}</h${level}>${rest ? renderBlock(rest) : ''}`;
  }
  if (lines.every((l) => /^\s*[-*]\s+/.test(l))) {
    return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*[-*]\s+/, ''))}</li>`).join('')}</ul>`;
  }
  if (lines.every((l) => /^\s*\d+[.)]\s+/.test(l))) {
    return `<ol>${lines.map((l) => `<li>${inline(l.replace(/^\s*\d+[.)]\s+/, ''))}</li>`).join('')}</ol>`;
  }
  if (lines.every((l) => /^>\s?/.test(l))) {
    return `<blockquote>${renderBlock(lines.map((l) => l.replace(/^>\s?/, '')).join('\n'))}</blockquote>`;
  }
  if (lines.length >= 2 && first.trim().startsWith('|') && /^\s*\|?\s*:?-{2,}/.test(lines[1])) {
    return renderTable(lines);
  }
  return `<p>${inline(lines.join(' '))}</p>`;
}

export const renderMarkdown = (md) => splitBlocks(md).map(renderBlock).join('\n');
