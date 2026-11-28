import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { parseActionInputs, parseList } from "../src/inputs.ts"
import { DEFAULT_REGISTRY_URL } from "../src/constants.ts"

describe("parseActionInputs", () => {
  it("applies defaults", () => {
    const inputs = parseActionInputs({})
    assert.equal(DEFAULT_REGISTRY_URL, "https://alchemy.new")
    assert.equal(inputs.registryUrl, "https://alchemy.new")
    assert.equal(inputs.dryRun, false)
    assert.equal(inputs.defaultExcludes, true)
    assert.equal(inputs.onImmutable, "skip-if-digest-matches")
    assert.equal(inputs.runtimeImportCheck, "error")
    assert.equal(inputs.validate, true)
    assert.equal(inputs.validateOnly, false)
    assert.equal(inputs.token, undefined)
  })

  it("falls back to skip-if-digest-matches when on-immutable is blank", () => {
    const inputs = parseActionInputs({ onImmutable: "  " })
    assert.equal(inputs.onImmutable, "skip-if-digest-matches")
  })

  it("keeps an explicit on-immutable value of fail", () => {
    const inputs = parseActionInputs({ onImmutable: " fail " })
    assert.equal(inputs.onImmutable, "fail")
  })

  it("falls back to production when registry-url is blank", () => {
    const inputs = parseActionInputs({ registryUrl: "  " })
    assert.equal(inputs.registryUrl, "https://alchemy.new")
  })

  it("keeps an explicit registry-url", () => {
    const inputs = parseActionInputs({ registryUrl: " https://pre.alchemy.new " })
    assert.equal(inputs.registryUrl, "https://pre.alchemy.new")
  })

  it("parses lists and booleans", () => {
    assert.deepEqual(parseList("dist\n# comment\n\nnode_modules\n"), ["dist", "node_modules"])

    const inputs = parseActionInputs({
      package: " example-org/example-stack ",
      dryRun: "true",
      onImmutable: "skip-if-digest-matches",
      include: ["alchemy.new.jsonc", "dist"],
    })

    assert.equal(inputs.packageInput, "example-org/example-stack")
    assert.equal(inputs.dryRun, true)
    assert.equal(inputs.onImmutable, "skip-if-digest-matches")
    assert.deepEqual(inputs.include, ["alchemy.new.jsonc", "dist"])
  })

  it("rejects a bad on-immutable value", () => {
    assert.throws(() => parseActionInputs({ onImmutable: "replace" }), /on-immutable/)
  })

  it("parses runtime-import-check and rejects an unknown mode", () => {
    assert.equal(parseActionInputs({ runtimeImportCheck: " warn " }).runtimeImportCheck, "warn")
    assert.equal(parseActionInputs({ runtimeImportCheck: "off" }).runtimeImportCheck, "off")
    assert.equal(parseActionInputs({ runtimeImportCheck: "  " }).runtimeImportCheck, "error")
    assert.throws(() => parseActionInputs({ runtimeImportCheck: "strict" }), /runtime-import-check/)
  })

  it("rejects validate-only when validate is false", () => {
    assert.throws(
      () => parseActionInputs({ validate: "false", validateOnly: "true" }),
      /validate-only/,
    )
  })
})
