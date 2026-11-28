---
packages:
  npm:alchemy-new-publish-action:
    type: minor
---

## What changed

Publish runs a deploy check first. It is on by default. The check extracts the archive that would be uploaded, resolves Worker bundle imports (including `@alchemy.run/cloudflare/Bridge`), and runs `alchemy plan` without Cloudflare credentials and without deploying. `validate: false` skips the check. `validate-only: true` runs the check and does not call the registry, so a pull request can use it without a token.
