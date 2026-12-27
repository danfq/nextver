import { $ } from "bun"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"

import type { ReleaseResult } from "../src"

/**
 * builds nextver from origin/main in a temporary worktree, uses that build to
 * compute the next release and triggers the release workflow to publish it
 *
 * @example bun run release
 * @example bun run release --yes
 */

const WORKFLOW = "release.yml"
const BRANCH = "main"

const { values } = parseArgs({
  options: {
    yes: { type: "boolean", short: "y", default: false },
  },
})

/**
 * asks a yes or no question, skipped with --yes
 *
 * @param question text shown to the user
 *
 * @returns whether the user agreed
 */
const confirm = (question: string): boolean => {
  if (values.yes) return true
  return prompt(`${question} [y/N]`)?.trim().toLowerCase() === "y"
}

/**
 * computes the next release with a fresh build of main, so unreleased features
 * and fixes are used instead of the published version
 *
 * @returns the computed release, or a skip when there is nothing to release
 */
const compute = async (): Promise<ReleaseResult> => {
  // match what the workflow will check out
  await $`git fetch origin ${BRANCH} --tags`.quiet()

  const dir = await mkdtemp(join(tmpdir(), "nextver-"))
  await $`git worktree add --detach ${dir} origin/${BRANCH}`.quiet()

  try {
    await $`bun install --frozen-lockfile`.cwd(dir).quiet()
    await $`bun run build`.cwd(dir).quiet()

    const { release }: typeof import("../src") = await import(join(dir, "dist/index.js"))
    return await release({ cwd: dir, dryRun: true, rollover: true })
  } finally {
    // drops the directory along with the worktree
    await $`git worktree remove --force ${dir}`.quiet().nothrow()
  }
}

try {
  const result = await compute()

  if (result.skipped) {
    console.info(`No commits on ${BRANCH} since ${result.previous ?? "the start"}. Nothing to do.`)
    process.exit(0)
  }

  console.info(`Bump: ${result.bump}`)
  console.info(`Version: ${result.current} -> ${result.version}`)
  console.info(`Tag: ${result.tag}`)
  console.info(`Commits: ${result.commits}`)
  console.info(`\n${result.notes}\n`)

  if (!confirm(`Release ${result.tag} to npm?`)) {
    console.info("Aborted.")
    process.exit(0)
  }

  // the workflow recomputes on main and fails if it lands on a different version
  await $`gh workflow run ${WORKFLOW} --ref ${BRANCH} -f version=${result.version}`

  console.info(`Triggered ${WORKFLOW} for ${result.tag}. Follow it with: gh run watch`)
} catch (error) {
  console.error(error instanceof $.ShellError ? error.stderr.toString().trim() : error)
  process.exit(1)
}
