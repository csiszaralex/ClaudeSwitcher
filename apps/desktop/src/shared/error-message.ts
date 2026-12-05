/** The text shown or logged for a caught value: an `Error`'s message, anything else as a string. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Why a text is not valid JSON, from the `JSON.parse` error alone. V8's message can quote a part of
 * the text (`Unexpected token 'x', "…" is not valid JSON`), and the text may hold a token or a
 * command, so only the line and column are taken from it (when V8 gives them).
 */
export function jsonProblem(error: unknown): string {
  const at = /\(line (\d+) column (\d+)\)/.exec(errorMessage(error))
  return at?.[1] !== undefined && at[2] !== undefined ? `not valid JSON (line ${at[1]}, column ${at[2]})` : 'not valid JSON'
}
