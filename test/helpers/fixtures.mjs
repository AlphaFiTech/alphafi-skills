// @ts-check
// Fixture loader for the JSON snapshots under test/fixtures (set named in
// test/fixtures/README.md).
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures");

/**
 * @param {string} name file name relative to test/fixtures (e.g. "markets-34.json")
 * @returns {Promise<any>} parsed JSON
 */
export async function loadFixture(name) {
  const path = join(fixturesDir, name);
  let raw;
  try {
    raw = await readFile(path, "utf8");
  } catch (err) {
    throw new Error(`fixture ${name} not found at ${path}`, { cause: err });
  }
  return JSON.parse(raw);
}
