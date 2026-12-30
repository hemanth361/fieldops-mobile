import fs from 'fs';
import path from 'path';
import ids from '../testIDs.json';

/** Guards the contract with the Appium suite: ids are unique, follow the naming rule, and every id is used. */
const flat = Object.entries(ids).flatMap(([screen, m]) => Object.entries(m).map(([k, v]) => ({ screen, k, v })));

it('ids are unique and follow screen.element', () => {
  expect(new Set(flat.map((x) => x.v)).size).toBe(flat.length);
  for (const { screen, v } of flat) expect(v).toMatch(new RegExp(`^${screen}\\.[a-z][A-Za-z]*$`));
});

it('every id is referenced by a screen (no dead locators)', () => {
  const dir = path.join(__dirname, '..', 'screens');
  const src = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  const unused = flat.filter(({ screen, k }) => !src.includes(`T.${screen}.${k}`)).map((x) => `${x.screen}.${x.k}`);
  expect(unused).toEqual([]);
});
