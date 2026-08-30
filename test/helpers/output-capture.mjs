// @ts-check
// Output capture: collects what a script writes to stdout / stderr and any
// files it emits (e.g. `alphafi-tx-*.json` in --emit-tx mode) into a
// throwaway temp directory that is removed afterwards.
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * @typedef {{ write: (chunk: string) => boolean }} SinkLike
 */
/**
 * @typedef {{
 *   stdout: SinkLike, stderr: SinkLike, dir: string,
 *   writeFile: (name: string, content: string) => Promise<void>,
 * }} CaptureContext
 */
/**
 * @template T
 * @typedef {{
 *   result: T, stdout: string, stderr: string, files: string[],
 *   fileContents: Record<string, string>,
 * }} Captured
 */

/**
 * Run `fn` with capture sinks; the sinks are passed in (dependency
 * injection) rather than monkey-patching `process.stdout`, matching the
 * §D1 rule that scripts obtain stdout/stderr through their context.
 * @template T
 * @param {(ctx: CaptureContext) => Promise<T> | T} fn
 * @returns {Promise<Captured<T>>}
 */
export async function captureOutput(fn) {
  let stdout = "";
  let stderr = "";
  const dir = await mkdtemp(join(tmpdir(), "alphafi-skills-"));
  try {
    /** @type {CaptureContext} */
    const ctx = {
      stdout: {
        write: (chunk) => {
          stdout += chunk;
          return true;
        },
      },
      stderr: {
        write: (chunk) => {
          stderr += chunk;
          return true;
        },
      },
      dir,
      writeFile: (name, content) => writeFile(join(dir, name), content, "utf8"),
    };
    const result = await fn(ctx);
    const files = (await readdir(dir)).sort();
    /** @type {Record<string, string>} */
    const fileContents = {};
    for (const name of files) fileContents[name] = await readFile(join(dir, name), "utf8");
    return { result, stdout, stderr, files, fileContents };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
