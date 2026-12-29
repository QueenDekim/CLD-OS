import { unzipSync } from 'fflate';

export function previewArchive(bytes: Uint8Array, name: string) {
  const files: string[] = [];
  let budget = 4 * 1024 * 1024;
  let clipped = false;
  const office = /\.(docx|xlsx|pptx|od[tsp])$/i.test(name);
  const documents = unzipSync(bytes, { filter: item => {
    if (files.length < 500) files.push(item.name);
    else clipped = true;
    if (!office || !/^(word\/document|xl\/(sharedStrings|worksheets\/sheet\d+)|ppt\/slides\/slide\d+|content)\.xml$/.test(item.name)) return false;
    if ((budget -= item.originalSize) < 0) { clipped = true; return false; }
    return true;
  }});
  const lines: string[] = [];
  let shared: string[] = [];
  for (const path of Object.keys(documents).sort((a,b) => a.localeCompare(b, 'en', { numeric: true }))) {
    const xml = new TextDecoder().decode(documents[path]);
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) continue;
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const nodes = (tag: string) => Array.from(doc.getElementsByTagNameNS('*', tag));
    if (path === 'xl/sharedStrings.xml') shared = nodes('si').map(el => el.textContent ?? '');
    else if (path.startsWith('xl/')) {
      for (const row of nodes('row')) {
        const cells = Array.from(row.children, cell => {
          const value = cell.textContent ?? '';
          return cell.getAttribute('t') === 's' ? shared[Number(value)] ?? '' : value;
        });
        lines.push(cells.join('\t'));
        if (lines.length > 2000) { clipped = true; break; }
      }
    } else {
      for (const paragraph of nodes('p')) {
        if (lines.length >= 2000) { clipped = true; break; }
        if (paragraph.textContent) lines.push(paragraph.textContent);
      }
    }
  }
  return { kind: lines.length ? 'text' as const : 'archive' as const, text: (lines.length ? lines : files).join('\n'), clipped };
}
