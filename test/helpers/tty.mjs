// @ts-check
// TTY simulator: an `isTTY` flag plus scripted stdin answers, for the
// confirmation-gate tests (SPEC-ASK-003 §D3) where a script must behave
// differently on an interactive terminal versus a pipe.
import { Readable } from "node:stream";

/**
 * @param {{ isTTY?: boolean, answers?: string[] }} [options]
 * @returns {{ stdin: Readable & { isTTY: boolean }, readLine: () => Promise<string | null>, remaining: () => string[] }}
 */
export function makeTty({ isTTY = false, answers = [] } = {}) {
  const queue = [...answers];
  const stdin = /** @type {Readable & { isTTY: boolean }} */ (
    Readable.from(answers.map((line) => `${line}\n`))
  );
  stdin.isTTY = isTTY;
  return {
    stdin,
    /** Next scripted answer, or null once the script is exhausted (EOF). */
    readLine: async () => (queue.length ? /** @type {string} */ (queue.shift()) : null),
    remaining: () => [...queue],
  };
}
