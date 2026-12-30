/** Reading the committed JSON data files that transformers load once per build. */

import fs from "fs/promises"

/** The file's text, or null when it does not exist; other I/O errors propagate. */
export async function readFileIfExists(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf-8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
}

/** Parses `raw` as a JSON object, throwing (naming `source`) for any other JSON value. */
export function parseJsonObject(raw: string, source: string): Readonly<Record<string, unknown>> {
  const parsed: unknown = JSON.parse(raw)
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${source} must contain a JSON object`)
  }
  return parsed as Record<string, unknown>
}
