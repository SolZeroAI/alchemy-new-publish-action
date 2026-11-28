import { spawn } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { x as extractArchive } from "tar"
import { CLI_PATH, MANIFEST_FILENAME } from "./constants.ts"
import { ActionError } from "./errors.ts"
import { redact, type Logger } from "./log.ts"
import { findUnresolvedWorkerTargets, formatUnresolvedWorkerTargets } from "./runtime-imports.ts"

/** Stage name passed to `alchemy plan`. It matches Alchemy's stage pattern and is not a deploy. */
export const PLAN_STAGE = "alchemy-new-validate"

/** Sandbox image Node. The deploy PATH is `/opt/node/bin` and does not include nub. */
export const SANDBOX_NODE_VERSION = "24.15.0"

const PLAN_TIMEOUT_MS = 10 * 60 * 1000
const OUTPUT_CAP = 24_000
const COLLECT_CAP = 256 * 1024

const CREDENTIAL_KEYS = [
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_API_KEY",
  "CLOUDFLARE_EMAIL",
  "CLOUDFLARE_ACCOUNT_EMAIL",
  "CLOUDFLARE_ACCOUNT_ID",
  "WRANGLER_API_TOKEN",
  "CF_API_TOKEN",
  "CF_ACCOUNT_ID",
]

/**
 * Extract the archive the way alchemy.new does, then fail when the Worker
 * bundle or `alchemy plan` cannot run.
 *
 * The sandbox (`packages/api/src/server/sandbox-release.ts`) checks the
 * digest, runs `tar -xzf` into `/workspace/project`, and copies
 * `alchemy.new.jsonc` into that directory. It does not install dependencies.
 * The deploy command is `node node_modules/alchemy/bin/cli.js deploy`.
 * This check runs `plan`, which is that deploy with dry-run set, and it
 * strips Cloudflare credentials first.
 */
export async function assertDeploy(input: {
  archivePath: string
  entrypoint: string
  manifestBytes: Buffer
  log: Logger
}): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "alchemy-new-deploy-"))

  try {
    await extractArchive({ file: input.archivePath, cwd: dir, preservePaths: false, strict: true })
    await writeFile(join(dir, MANIFEST_FILENAME), input.manifestBytes)
    const missing = await findUnresolvedWorkerTargets(dir, input.entrypoint)

    if (missing.length > 0) {
      throw new ActionError(formatUnresolvedWorkerTargets(missing))
    }

    input.log.info(
      `Deploy validation bundle step passed. Running node ${CLI_PATH} plan --stage ${PLAN_STAGE} ${input.entrypoint}. Node in the alchemy.new sandbox is ${SANDBOX_NODE_VERSION}. This command does not deploy.`,
    )
    const plan = await runPlan(dir, input.entrypoint)

    if (plan.warning) {
      input.log.warn(plan.warning)

      return
    }

    input.log.info(
      "Deploy validation passed. alchemy plan exited 0. No Cloudflare credential was used and nothing was deployed.",
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

interface PlanOutcome {
  readonly warning?: string
}

async function runPlan(cwd: string, entrypoint: string): Promise<PlanOutcome> {
  const output = await spawnPlan(cwd, entrypoint)

  if (output.code === 0) return {}
  const text = redact(output.output)

  if (!output.timedOut && isCredentialFailure(text)) {
    return {
      warning: [
        "Deploy validation ran the bundle step. alchemy plan stopped, and its output names missing Cloudflare credentials.",
        "The plan process did not receive Cloudflare credentials, did not deploy, and did not finish the full bundle graph.",
        "The bundle step still resolves the generated Worker entry (@alchemy.run/cloudflare/Bridge, alchemy/Runtime, and effect/Effect) and each worker file's package imports.",
        "Plan output:",
        tail(text),
      ].join("\n"),
    }
  }

  const moduleName = moduleFromPlan(text)

  const lines = [
    "Deploy validation failed at the plan step.",
    `Command: node ${CLI_PATH} plan --stage ${PLAN_STAGE} ${entrypoint}`,
  ]

  if (output.timedOut) lines.push("The command exceeded 10 minutes.")

  if (moduleName) lines.push(`Module: ${moduleName}`)
  lines.push(
    "Plan output:",
    tail(text),
    "alchemy plan is deploy with dry-run set. It does not apply changes. alchemy.new does not install dependencies before deploy. Set validate: false to skip this check.",
  )
  throw new ActionError(lines.join("\n"))
}

interface PlanOutput {
  readonly code: number | null
  readonly output: string
  readonly timedOut: boolean
}

function spawnPlan(cwd: string, entrypoint: string): Promise<PlanOutput> {
  return new Promise((resolve, reject) => {
    let timedOut = false
    let settled = false

    const child = spawn(process.execPath, [CLI_PATH, "plan", "--stage", PLAN_STAGE, entrypoint], {
      cwd,
      env: planEnv(cwd),
      stdio: ["ignore", "pipe", "pipe"],
    })

    const stdout = child.stdout ? collectLimited(child.stdout) : Promise.resolve("")
    const stderr = child.stderr ? collectLimited(child.stderr) : Promise.resolve("")

    const timer = setTimeout(() => {
      timedOut = true
      child.kill("SIGKILL")
    }, PLAN_TIMEOUT_MS)

    child.on("error", (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const message = error instanceof Error ? error.message : String(error)
      reject(new ActionError(`Could not start alchemy plan (${message}).`))
    })
    child.on("close", (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      void Promise.all([stdout, stderr]).then(([out, err]) => {
        resolve({ code, output: `${out}\n${err}`.trim(), timedOut })
      })
    })
  })
}

function planEnv(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  const blocked = new Set(CREDENTIAL_KEYS)

  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || blocked.has(key)) continue
    env[key] = value
  }

  env.CI = "true"
  env.HOME = home
  env.USERPROFILE = home
  env.XDG_CONFIG_HOME = join(home, ".config")

  return env
}

function collectLimited(stream: NodeJS.ReadableStream): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    stream.on("data", (chunk: Buffer) => {
      if (size >= COLLECT_CAP) return
      chunks.push(chunk)
      size += chunk.length
    })
    stream.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    stream.on("error", reject)
  })
}

function isBundleFailure(output: string): boolean {
  return /BundleError|cannot be resolved|Could not resolve|UNRESOLVED_IMPORT|Cannot find module|Cannot find package/i.test(
    output,
  )
}

function isCredentialFailure(output: string): boolean {
  if (isBundleFailure(output)) return false

  return /CLOUDFLARE_API_TOKEN|CLOUDFLARE_ACCOUNT_ID|CLOUDFLARE_API_KEY|credentials not found|Missing required credential|not authenticated/i.test(
    output,
  )
}

function moduleFromPlan(output: string): string | undefined {
  const patterns = [
    /imports "([^"]+)"/,
    /Could not resolve ["']([^"']+)["']/,
    /Cannot find (?:module|package) ['"]([^'"]+)['"]/,
  ]

  for (const pattern of patterns) {
    const name = output.match(pattern)?.[1]

    if (name) return name
  }

  return undefined
}

function tail(output: string): string {
  if (output.length <= OUTPUT_CAP) return output

  return output.slice(output.length - OUTPUT_CAP)
}
