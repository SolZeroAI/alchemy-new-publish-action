import assert from "node:assert/strict"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { describe, it } from "node:test"
import type { Logger } from "../src/log.ts"
import { publish } from "../src/publish.ts"
import type { OnImmutable } from "../src/upload.ts"
import { workerExportTarget } from "../src/worker-exports.ts"
import { makePackage } from "./helpers.ts"

function recordingLogger(): Logger & { lines: string[] } {
  const lines: string[] = []

  return {
    lines,
    info(message) {
      lines.push(message)
    },
    warn(message) {
      lines.push(message)
    },
  }
}

const publishOptions = {
  include: [],
  exclude: [],
  defaultExcludes: true,
  registryUrl: "https://alchemy.new",
  dryRun: true,
  onImmutable: "fail",
  version: "1.2.3",
} satisfies {
  include: string[]
  exclude: string[]
  defaultExcludes: boolean
  registryUrl: string
  dryRun: boolean
  onImmutable: OnImmutable
  version: string
}

async function writeWorkerStack(root: string, cli: string, bridge: boolean): Promise<void> {
  await mkdir(join(root, "node_modules/@alchemy.run/cloudflare/lib"), { recursive: true })
  await mkdir(join(root, "node_modules/@alchemy.run/cloudflare/src"), { recursive: true })
  await mkdir(join(root, "node_modules/alchemy/lib"), { recursive: true })
  await mkdir(join(root, "node_modules/alchemy/bin"), { recursive: true })
  await mkdir(join(root, "node_modules/effect/lib"), { recursive: true })
  await writeFile(join(root, "alchemy.run.ts"), 'import "./worker.ts"\nexport {}\n')
  await writeFile(
    join(root, "worker.ts"),
    [
      'import * as Cloudflare from "@alchemy.run/cloudflare"',
      'export class Board extends Cloudflare.Worker()("board", { main: import.meta.url }) {}',
      "",
    ].join("\n"),
  )
  await writeFile(
    join(root, "node_modules/@alchemy.run/cloudflare/package.json"),
    JSON.stringify({
      name: "@alchemy.run/cloudflare",
      type: "module",
      exports: {
        ".": { worker: "./src/index.ts", default: "./lib/index.js" },
        "./*": { types: "./lib/*.d.ts", worker: "./src/*.ts", default: "./lib/*.js" },
      },
    }),
  )
  await writeFile(join(root, "node_modules/@alchemy.run/cloudflare/lib/index.js"), "export {}\n")
  await writeFile(join(root, "node_modules/@alchemy.run/cloudflare/src/index.ts"), "export {}\n")

  if (bridge) {
    await writeFile(join(root, "node_modules/@alchemy.run/cloudflare/src/Bridge.ts"), "export {}\n")
    await writeFile(join(root, "node_modules/@alchemy.run/cloudflare/lib/Bridge.js"), "export {}\n")
  }

  await writeFile(
    join(root, "node_modules/alchemy/package.json"),
    JSON.stringify({
      name: "alchemy",
      type: "module",
      exports: { "./Runtime": { worker: "./lib/Runtime.js", default: "./lib/Runtime.js" } },
    }),
  )
  await writeFile(join(root, "node_modules/alchemy/lib/Runtime.js"), "export {}\n")
  await writeFile(join(root, "node_modules/alchemy/bin/cli.js"), cli)
  await writeFile(
    join(root, "node_modules/effect/package.json"),
    JSON.stringify({
      name: "effect",
      type: "module",
      exports: { "./Effect": { worker: "./lib/Effect.js", default: "./lib/Effect.js" } },
    }),
  )
  await writeFile(join(root, "node_modules/effect/lib/Effect.js"), "export {}\n")
}

describe("worker export conditions", () => {
  it("selects the worker file for a star export and does not fall through to default", () => {
    const target = workerExportTarget(
      {
        "./*": {
          types: "./lib/*.d.ts",
          bun: "./src/*.ts",
          worker: "./src/*.ts",
          default: "./lib/*.js",
        },
      },
      "./Bridge",
    )

    assert.deepEqual(target, { status: "path", relativePath: "./src/Bridge.ts" })
  })
})

describe("deploy validation", () => {
  it("fails the archive that drops src/Bridge.ts the way agent-board 0.1.1 did", async () => {
    const pkg = await makePackage()

    try {
      await writeWorkerStack(pkg.root, "process.exit(0)\n", true)

      await assert.rejects(
        () =>
          publish({
            ...publishOptions,
            path: pkg.root,
            exclude: ["node_modules/**/*.ts"],
            log: recordingLogger(),
            fetchImpl: async () => {
              throw new Error("validation should fail before the registry")
            },
          }),
        /bundle step[\s\S]*@alchemy\.run\/cloudflare\/Bridge[\s\S]*src\/Bridge\.ts/,
      )
    } finally {
      await pkg.cleanup()
    }
  })

  it("passes a worker stack whose Bridge file is in the archive", async () => {
    const pkg = await makePackage()
    const log = recordingLogger()

    try {
      await writeWorkerStack(pkg.root, "process.exit(0)\n", true)
      const result = await publish({ ...publishOptions, path: pkg.root, log })
      assert.equal(result.dryRun, true)
      assert.match(log.lines.join("\n"), /Deploy validation passed/)
    } finally {
      await pkg.cleanup()
    }
  })

  it("names the plan step and the module when alchemy plan exits with a bundle error", async () => {
    const pkg = await makePackage()

    const cli = [
      "console.error(",
      "'BundleError: The generated entry for worker.ts imports \"@gone/pkg\", which cannot be resolved from the project.'",
      ")",
      "process.exit(1)",
      "",
    ].join("\n")

    try {
      await writeWorkerStack(pkg.root, cli, true)

      await assert.rejects(
        () => publish({ ...publishOptions, path: pkg.root }),
        /plan step[\s\S]*Module: @gone\/pkg/,
      )
    } finally {
      await pkg.cleanup()
    }
  })

  it("warns and continues when plan stops for missing credentials", async () => {
    const pkg = await makePackage()
    const log = recordingLogger()

    const cli = [
      'console.error("Cloudflare CI credentials not found. Set CLOUDFLARE_API_TOKEN.")',
      "process.exit(1)",
      "",
    ].join("\n")

    try {
      await writeWorkerStack(pkg.root, cli, true)
      const result = await publish({ ...publishOptions, path: pkg.root, log })
      assert.equal(result.dryRun, true)
      assert.match(log.lines.join("\n"), /missing Cloudflare credentials/)
    } finally {
      await pkg.cleanup()
    }
  })

  it("skips the check when validate is false", async () => {
    const pkg = await makePackage()

    try {
      await writeWorkerStack(pkg.root, "process.exit(1)\n", false)

      const result = await publish({
        ...publishOptions,
        path: pkg.root,
        validate: false,
        exclude: ["node_modules/**/*.ts"],
      })

      assert.equal(result.version, "1.2.3")
    } finally {
      await pkg.cleanup()
    }
  })

  it("validate-only does not call the registry", async () => {
    const pkg = await makePackage()
    const summaries: string[] = []

    try {
      await writeWorkerStack(pkg.root, "process.exit(0)\n", true)

      const result = await publish({
        ...publishOptions,
        path: pkg.root,
        dryRun: false,
        validateOnly: true,
        fetchImpl: async () => {
          throw new Error("validate-only called the network")
        },
        getIdToken: async () => {
          throw new Error("validate-only requested OIDC")
        },
        writeSummary: async (markdown) => {
          summaries.push(markdown)
        },
      })

      assert.equal(result.dryRun, true)
      assert.match(summaries[0] ?? "", /Validate only/)
    } finally {
      await pkg.cleanup()
    }
  })
})
