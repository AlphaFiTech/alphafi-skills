// @ts-check
// Confirmation gate for `--execute` (SPEC-ASK-003 §D3, Q-SPEC-ASK-L;
// SPEC-ASK-002 §D5.3 step 2; REQ-ASK-053). Runs after simulate #1 and the
// rendered summary. Accepts exactly one of: `--yes` (recorded as
// `method: "flag"`), or an interactive prompt — only when stdin AND stdout
// are TTYs — answered with the exact word `yes` (`method: "prompt"`, with
// the wait recorded). Anything else ⇒ exit 7 `E_CONFIRM_REQUIRED`, and the
// non-TTY message carries the exact `--execute --yes` re-invocation an
// operator could run. The prompt goes to stderr: stdout carries only the
// envelope (SPEC-ASK-002 §D6).
import "./root.mjs";
import { createInterface } from "node:readline";

import { ScriptError, redact } from "./output.mjs";

/**
 * @typedef {{ method: "flag" | "prompt", at: string, waitedMs?: number, resimulated: boolean }} ConfirmationRecord
 * @typedef {import("./output.mjs").ScriptContext} ScriptContext
 */

export const PROMPT_TEXT = 'Type "yes" to sign and execute: ';

/**
 * @param {{
 *   yes: boolean,                 // `--yes`
 *   ctx: ScriptContext,           // stdin/stdout TTY flags, stderr sink, clock
 *   actionLine: string,           // printed above the prompt
 *   executeCommand: string,       // the exact `--execute` re-invocation (without --yes)
 * }} input
 * @returns {Promise<ConfirmationRecord>}
 */
export async function confirmExecute(input) {
  const { yes, ctx } = input;
  if (yes) return { method: "flag", at: ctx.now().toISOString(), resimulated: false };
  const interactive = Boolean(ctx.stdin?.isTTY) && Boolean(ctx.stdoutIsTTY);
  if (!interactive) {
    throw new ScriptError(
      "E_CONFIRM_REQUIRED",
      `E_CONFIRM_REQUIRED: confirmation required — no interactive terminal and no --yes; nothing was signed. An operator can run: ${input.executeCommand} --yes`,
    );
  }
  const started = Date.now();
  ctx.stderr.write(redact(`${input.actionLine}\n${PROMPT_TEXT}`));
  const answer = await readLine(/** @type {NodeJS.ReadableStream} */ (ctx.stdin));
  const waitedMs = Date.now() - started;
  if (answer === null || answer.trim() !== "yes") {
    throw new ScriptError(
      "E_CONFIRM_REQUIRED",
      `E_CONFIRM_REQUIRED: confirmation declined (${answer === null ? "no answer" : 'answer was not "yes"'}); nothing was signed`,
    );
  }
  // A prompt wait is an intervening wait: the execute path must re-simulate.
  return { method: "prompt", at: ctx.now().toISOString(), waitedMs, resimulated: true };
}

/**
 * First line from the stream, or null on end-of-input.
 * @param {NodeJS.ReadableStream} input
 * @returns {Promise<string | null>}
 */
function readLine(input) {
  return new Promise((resolve) => {
    const rl = createInterface({ input, terminal: false });
    let done = false;
    rl.once("line", (line) => {
      done = true;
      rl.close();
      resolve(line);
    });
    rl.once("close", () => {
      if (!done) resolve(null);
    });
  });
}
