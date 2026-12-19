import { execSync } from "child_process"
import { quote } from "shell-quote"

import { createWinstonLogger } from "../../util/log"

const logger = createWinstonLogger("repoStats")

interface GitCountOptions {
  author?: string
  grep?: string
}

/**
 * Sentinel returned for a cosmetic stat whose underlying command failed. These
 * counts feed decorative badges only, so a missing tool (no `.venv`, no `git`,
 * an unexpected output format) must degrade gracefully rather than abort the
 * whole build.
 */
export const STAT_UNAVAILABLE = 0

/** Runs a cosmetic stat counter, degrading to {@link STAT_UNAVAILABLE} on any failure. */
export function safeStatCount(label: string, counter: () => number): number {
  try {
    return counter()
  } catch (err) {
    logger.warn(
      `Stat counter "${label}" failed; using sentinel ${STAT_UNAVAILABLE}: ${String(err)}`,
    )
    return STAT_UNAVAILABLE
  }
}

/** True if the current git working tree is a shallow clone. */
export function isShallowClone(): boolean {
  return execSync("git rev-parse --is-shallow-repository", { encoding: "utf-8" }).trim() === "true"
}

/** Total commit count across all refs, optionally filtered by author/message; 0 on shallow clones. */
export function countGitCommits(options: GitCountOptions = {}): number {
  if (isShallowClone()) return 0

  const args = ["git", "rev-list", "--all", "--count"]
  if (options.author) args.push(`--author=${options.author}`)
  if (options.grep) args.push(`--grep=${options.grep}`)
  const output = execSync(quote(args), { encoding: "utf-8" })
  return parseInt(output.trim(), 10)
}

/**
 * Approximate count of Jest `it`/`test`/`it.each`/`test.each` declarations
 * across `*.test.{ts,tsx}` files via grep (a stat badge, not an exact AST count).
 */
export function countJsTests(): number {
  const output = execSync(
    "grep -rhoE '\\b(it|test)(\\.each)?\\s*[(`]' --include='*.test.ts' --include='*.test.tsx' --exclude-dir=node_modules . | wc -l",
    { encoding: "utf-8" },
  )
  return parseInt(output.trim(), 10)
}

/** Counts Playwright `test(...)` declarations in `quartz/components/tests/*.spec.ts`. */
export function countPlaywrightTests(): number {
  const output = execSync('grep -rE "^\\s*test\\(" quartz/components/tests/*.spec.ts | wc -l', {
    encoding: "utf-8",
  })
  return parseInt(output.trim(), 10)
}

/** Pytest collect-only invocation; `addopts=""` strips plugins (`--cov`, `-n`) that may not be installed. */
export const PYTEST_COUNT_CMD =
  "bash -lc '.venv/bin/pytest --collect-only -q -o addopts=\"\"' 2>&1 | tail -20"

/** Counts Python tests via `pytest --collect-only`, parsing the "N tests collected" footer. */
export function countPythonTests(): number {
  const output = execSync(PYTEST_COUNT_CMD, { encoding: "utf-8" })

  const match = output.match(/(?<count>\d+)\s+tests?\s+collected/)
  if (!match?.groups) {
    throw new Error(`Failed to parse pytest test count from output: ${JSON.stringify(output)}`)
  }

  return parseInt(match.groups.count, 10)
}

/** Total lines across source files (TS/JS/Python/CSS), excluding build/vendor directories. */
export function countLinesOfCode(): number {
  const output = execSync(
    'find . -type f \\( -name "*.ts" -o -name "*.tsx" -o -name "*.js" -o -name "*.jsx" -o -name "*.py" -o -name "*.css" -o -name "*.scss" \\) ! -path "*/node_modules/*" ! -path "*/.venv/*" ! -path "*/.pytest_cache/*" ! -path "*/.mypy_cache/*" ! -path "*/.ruff_cache/*" ! -path "*/htmlcov/*" ! -path "*/public/*" -exec wc -l {} + | tail -1 | awk \'{print $1}\'',
    { encoding: "utf-8" },
  )
  return parseInt(output.trim(), 10)
}

export interface RepoStats {
  commitCount: number
  aiCommitCount: number
  jsTestCount: number
  playwrightTestCount: number
  pytestCount: number
  linesOfCode: number
}

/**
 * Gathers commit, test, and code-size statistics about this repo in parallel.
 * Each counter is cosmetic, so a single failure degrades to {@link STAT_UNAVAILABLE}
 * rather than aborting the build.
 */
export async function computeRepoStats(): Promise<RepoStats> {
  const [commitCount, aiCommitCount, jsTestCount, playwrightTestCount, pytestCount, linesOfCode] =
    await Promise.all([
      safeStatCount("git-commits", () => countGitCommits({ author: "Alex Turner" })),
      safeStatCount("ai-git-commits", () => countGitCommits({ grep: "claude.ai/code/session" })),
      safeStatCount("js-tests", countJsTests),
      safeStatCount("playwright-tests", countPlaywrightTests),
      safeStatCount("pytest", countPythonTests),
      safeStatCount("lines-of-code", countLinesOfCode),
    ])

  return { commitCount, aiCommitCount, jsTestCount, playwrightTestCount, pytestCount, linesOfCode }
}
