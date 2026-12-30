import ids from './testIDs.json';

/**
 * Single source of truth for element ids (D6). The Python Appium screen objects load the same JSON file,
 * so renaming an id here breaks a unit test instead of silently breaking device tests overnight.
 * Dynamic ids append a qualifier: `${T.today.row}.wo-123`.
 */
export const T = ids;
export const qualified = (base: string, q: string) => `${base}.${q}`;
