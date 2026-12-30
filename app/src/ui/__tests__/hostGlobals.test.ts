import fs from 'fs';
import path from 'path';

/** Jest runs on Node, which has globals Hermes lacks. Code that uses them passes here and throws on a phone (D13). */
const NODE_ONLY = /\b(globalThis\.crypto|crypto\.(getRandomValues|randomUUID|subtle)|structuredClone|Buffer\.|process\.nextTick)/;
const ROOT = path.join(__dirname, '..', '..');

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : sources(p);
    return /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

it('app code uses no global that exists in Node but not in Hermes', () => {
  const files = sources(ROOT);
  expect(files.length).toBeGreaterThan(20);
  expect(files.filter((f) => NODE_ONLY.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(ROOT, f))).toEqual([]);
});
