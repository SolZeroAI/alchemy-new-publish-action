---
packages:
  npm:alchemy-new-publish-action:
    type: minor
---

## What changed

The deploy check is removed. The `validate` and `validate-only` inputs are removed. Publish packs the archive, then uploads it. A workflow that still passes `validate` or `validate-only` gets a GitHub "unexpected input" warning.
