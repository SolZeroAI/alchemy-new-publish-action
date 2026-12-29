# Contributing

This repository is a JavaScript action. The runner starts `dist/index.cjs` with Node 24. Source lives in `src/` and is bundled with esbuild as CommonJS, because `@actions/core` loads Node builtins through `require`. The package itself is ESM so tests can import `src/` directly. The `.cjs` extension keeps the bundle CommonJS.

Local development and CI use Node `24.15.0` (`engines` is `>=24.15.0 <25`). The action runtime stays `node24`. The package manager is nub `0.11.9` (`packageManager` and `devEngines.packageManager`).

```sh
nub install --frozen-lockfile
nub run check
nub run check-dist
nub scripts/ci-dry-run.mjs
nub scripts/pack-large.mjs
```

`.vscode/settings.json` sets `js/ts.experimental.useTsgo` to true and `js/ts.tsdk.path` to `./node_modules/tsrs/tsdk`. That path is the tsrs tsdk launcher shipped with the package. `.vscode/tsrs/` stays gitignored so a leftover local link is not committed. Do not commit a symlink into `node_modules`. A tracked symlink makes GitHub Actions stop while it copies the action.

`nub run check` typechecks with `tsrs --noEmit`, runs oxlint, checks formatting with oxfmt, runs the unit tests, and builds `dist/index.cjs`. Commit `dist/index.cjs` with the source change. CI rejects a pull request whose bundle does not match `nub run build`.

`nub.lock` is the lockfile. Do not add `package-lock.json`; nub stays in npm mode while that file exists. Do not add ESLint, Prettier, Biome, or dprint. Lint and format are oxlint `1.99.0` and oxfmt `0.84.0`. `oxlint.config.ts` extends `recommended` from `oxlint-plugin-solzero`. That config loads anti-slop from the plugin, enables every anti-slop rule as an error, and enables `oxc/no-accumulating-spread`. A plugin update that adds an anti-slop rule enables it here too. The installed `0.1.0` package leaves oxlint correctness rules at warn, so this repository sets `categories.correctness` to `error`. `no-runtime-typeof` allows `typeof` only inside a type predicate (`allowInTypeGuards`). `solzero/no-colocated-tests` keeps `*.test.*` and `*.spec.*` files under `tests/`. This package has no Effect code, so the config does not call `effectRules()`. The shared config still enables the anti-slop Effect rules.

## Why this is a JavaScript action

Publishing is a multipart upload with sha256 checks, retries, JSONC parsing, and archive inspection. Those belong in a tested program. A composite action would shell out to `curl` and `tar`, which is harder to test and easier to leak a token when the shell traces commands. Node 24 is the current GitHub Actions JavaScript runtime. Node 20 was removed from hosted runners on 2026-09-23.

Dependencies are `@actions/core` (inputs, outputs, masking, OIDC, job summary), `tar` (the gzip pack, archive listing, and extraction), `ignore` (gitignore include/exclude patterns), `sucrase` (TypeScript and TSX type elision for the deploy-import check), and `es-module-lexer` (the import specifiers that remain). Tegami (`tegami` 1.7.0) versions and releases the repository. The registry client uses `fetch`.

Packing uses `tar.create` with `gzip`, `portable`, `strict`, `jobs: 1`, and a 256 KiB `maxReadSize`. tar reads one path at a time and writes a hardlink to a packed file as a Link entry. A pipeline step counts the compressed bytes and stops the pack once they pass the size cap. `src/archive.ts` stores the `.tar.gz` in a temp file. `nub scripts/pack-large.mjs` packs a synthetic tree over 256 MiB uncompressed and checks that the gzip, sha256, and symlink entries come back. CI runs it as its own job.

## Releases

Do not publish this action to the Marketplace until a maintainer has reviewed it. Do not cut a tag by hand. Do not bump `package.json` in a feature pull request. Tegami writes that version when it versions the package.

Tegami owns version bumps and GitHub releases. `scripts/tegami.mts` is the config. `nub run tegami` runs it. Add a changelog under `.tegami/` when the published action has an observable change. The explicit style names this package:

```md
---
packages:
  npm:alchemy-new-publish-action:
    type: patch
---

## What changed

One paragraph.
```

`type` is `major`, `minor`, or `patch`. From `0.0.0`, `major` becomes `1.0.0`. The package is private, so Tegami versions it and does not publish it to npm.

When a pull request does not change the published action, add the GitHub label `release:none` and do not add a `.tegami/` entry. The label has to exist on the repository before Tegami will honor it.

`.github/workflows/release.yml` runs after the Validate workflow succeeds on a push to `master`. The job mints a GitHub App installation token with `actions/create-github-app-token@v3`. Secrets `RELEASE_APP_CLIENT_ID` and `RELEASE_APP_PRIVATE_KEY` identify the app, and the workflow passes that client id. The token is limited to this repository and requests contents write and pull requests write. Checkout and `nub run tegami ci` use that token. The floating `v1` tag move uses the same token.

1. A push that adds changelog files versions the package and opens a pull request from `tegami/version-packages` onto `master`. The app opens that pull request, so GitHub starts Validate and Tegami PR Preview.
2. Merging that pull request leaves a publish lock on `master`. The next run creates the GitHub release and the immutable tag `alchemy-new-publish-action@1.2.3`. `scripts/action-release.mts` does that step. Tegami's npm publish does not run for this private package.

After Tegami creates a stable `1.x.y` tag, the same job moves the floating `v1` tag to that commit. Prereleases and other majors do not move `v1`. `v1` is not a GitHub Release. The semver tag is never force-pushed. `scripts/move-v1-tag.mts` pushes only when `GITHUB_ACTIONS` is set, and only `refs/tags/v1`. Validate runs on a push to the `master` branch and on a pull request into `master`. A tag push is outside that trigger, so moving `v1` does not start another release.

Pull requests also run Tegami PR Preview, which uploads a release note artifact. Tegami PR Comment posts that note from a trusted checkout of the default branch. The preview job does not receive a token that can write to the repository.

Users pin `SolZeroAI/alchemy-new-publish-action@v1`.
