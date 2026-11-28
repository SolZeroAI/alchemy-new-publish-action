# Publish to alchemy.new

GitHub Action that packs a ready-to-deploy archive and publishes an immutable version to the alchemy.new package registry.

alchemy.new deploys that archive into a visitor's cloud account. It does not install dependencies or build the app. The archive root is the package root. It must contain the deployment entrypoint and `node_modules/alchemy/bin/cli.js`. `alchemy.new.jsonc` is uploaded beside the archive, not inside it.

The action uses [OIDC trusted publishing](#trusted-publisher) unless you pass an `anr_` API token. It does not print credentials.

## Example

Build on `linux/amd64` (the deploy sandbox's platform), then publish. The version defaults to the git tag, with one leading `v` removed. `package` can be omitted when `alchemy.new.jsonc` already names `source.org` and `source.project`.

```yaml
name: Publish to alchemy.new

on:
  release:
    types: [published]
  push:
    tags:
      - "v[0-9]+.[0-9]+.[0-9]+"
      - "v[0-9]+.[0-9]+.[0-9]+-*"

permissions:
  contents: read
  id-token: write

jobs:
  publish:
    name: Build and publish (linux/amd64)
    runs-on: ubuntu-24.04
    steps:
      - name: Checkout
        uses: actions/checkout@v7

      - name: Setup Node
        uses: actions/setup-node@v7
        with:
          node-version: 24

      - name: Install and build
        env:
          NPM_CONFIG_ENABLE_GLOBAL_VIRTUAL_STORE: "false"
        run: |
          nub install --frozen-lockfile
          nub run build
          nub prune --prod

      - name: Publish to alchemy.new
        uses: SolZeroAI/alchemy-new-publish-action@v1
        with:
          package: example-org/example-stack
          path: .
```

Install with the package manager the project actually uses, on `linux/amd64`. Prune dev dependencies if you like, but first move every deploy-time import into `dependencies` (see below). The Alchemy publisher guide uses `nub install --frozen-lockfile`. nub can put its store in a global virtual store outside the project. Links into that store leave the package root. The pack fails on those links and reports each link path and its target. Set `NPM_CONFIG_ENABLE_GLOBAL_VIRTUAL_STORE=false` on the install step so the store stays inside the project. If the package manager keeps its store inside the project (pnpm and Yarn Berry do this when the global virtual store is off), that store has to be inside `path` so links still resolve after extract. A `node_modules/alchemy` symlink into that store is expanded while packing.

> **Deploy-time imports must be `dependencies`.** alchemy.new runs `alchemy deploy` from the archive and installs nothing. Release CI removes dev dependencies before packing (`nub prune --prod`, `npm prune --omit=dev`, `pnpm install --prod`, `bun install --production`). So every package imported at deploy time must be in `dependencies` of the `package.json` nearest to the file that imports it. That covers the entrypoint, every module it imports (including each workspace package's `infra/`), each Worker `main` that Alchemy bundles, and the `vite.config.*` plus app source that `Website.Vite` builds during the deploy. A package listed only in `devDependencies`, or only in root `overrides`, is removed, and the deploy fails with `Cannot find package '<name>'`. `import type` is erased and does not count. This action checks it before upload (`runtime-import-check`).

A prebuilt archive works too. `org` and `project` are separate inputs so the registry's example works unchanged:

```yaml
- uses: SolZeroAI/alchemy-new-publish-action@v1
  with:
    org: example-org
    project: example-stack
    version: 1.2.3
    archive: alchemy.new.tar.gz
```

## Trusted publisher

No long-lived registry secret is required.

1. Sign in at [alchemy.new](https://alchemy.new).
2. Open the [packages page](https://alchemy.new/packages) and create the org and the package.
3. Add a trusted publisher for this repository (`owner/name`). You can also restrict the workflow file name (for example `publish.yml`), the GitHub Environment, and the git ref.
4. Give the job `permissions: id-token: write`.

The action requests an OIDC token for `https://alchemy.new/registry/publish` and exchanges it at `POST /v1/oidc/github/exchange`. The registry returns a package-scoped `anu_` grant that expires in 15 minutes. That grant is not a long-lived secret, and this action does not store it.

## Token fallback

Use an `anr_` API token when the job cannot request an OIDC token. An admin mints it from the package page. It is shown once, it expires, and it can be revoked. It can publish that package (or every package in the org, if it was minted that way). It cannot mint tokens, change members, or yank versions.

```yaml
permissions:
  contents: read

steps:
  - uses: SolZeroAI/alchemy-new-publish-action@v1
    with:
      package: example-org/example-stack
      path: .
      token: ${{ secrets.ALCHEMY_NEW_TOKEN }}
```

Paste an `anr_` token only. An `anu_` grant cannot be pasted into `token`. The action masks the value with `::add-mask::` before it logs anything.

## Inputs

| Input                  | Default                                 | Description                                                                                                                |
| ---------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `package`              | manifest `source`                       | `org/project`. Must match `alchemy.new.jsonc`.                                                                             |
| `org`                  | manifest `source.org`                   | Registry org. Must match the manifest when both are set.                                                                   |
| `project`              | manifest `source.project`               | Registry project. Must match the manifest when both are set.                                                               |
| `version`              | git tag, then `source.version`          | Exact semver without build metadata. A tag `v1.2.3` becomes `1.2.3`.                                                       |
| `archive`              |                                         | Prebuilt `.tar.gz` whose root is the package root. Mutually exclusive with `path`.                                         |
| `path`                 | workspace, when `archive` is omitted    | Directory to pack.                                                                                                         |
| `manifest`             | `alchemy.new.jsonc` at the package root | Raw manifest file. Uploaded separately. Comments are kept. At most 256 KB.                                                 |
| `include`              | pack the directory                      | Newline-separated gitignore patterns. Only matching paths are considered.                                                  |
| `exclude`              |                                         | Extra gitignore patterns, dropped in addition to the defaults.                                                             |
| `default-excludes`     | `true`                                  | Drop VCS metadata, secrets, tests, caches, agent directories, and dev junk. In node_modules, drop *.d.ts, *.map, and *.md. |
| `registry-url`         | `https://alchemy.new`                   | API origin. The action appends `/v1/...`. Pre is `https://pre.alchemy.new`.                                                |
| `token`                | OIDC exchange                           | `anr_` API token.                                                                                                          |
| `dry-run`              | `false`                                 | Validate and write the summary. Do not call the registry.                                                                  |
| `on-immutable`         | `skip-if-digest-matches`                | Skip when the archive sha256 matches and the manifest sha256 matches if the version record has one. `fail` stops the run.  |
| `runtime-import-check` | `error`                                 | `error` stops the run when a deploy-time import is not in the archive. `warn` logs it. `off` skips the check.              |
| `validate`             | `true`                                  | Extract the archive, check Worker bundle imports, and run `alchemy plan`. `false` skips the check.                         |
| `validate-only`        | `false`                                 | Run the deploy check and do not call the registry. No token and no Cloudflare credentials.                                 |

`include` and `exclude` accept `#` comments on their own lines.

## Outputs

| Output            | Description                                                           |
| ----------------- | --------------------------------------------------------------------- |
| `version`         | Published version, without a leading `v`.                             |
| `sha256`          | Lowercase hex sha256 of the archive.                                  |
| `manifest-sha256` | Lowercase hex sha256 of the raw manifest bytes, including comments.   |
| `size`            | Archive size in bytes. Same value as `size-bytes`.                    |
| `file-count`      | Number of file and symlink members in the archive.                    |
| `size-bytes`      | Gzip archive size in bytes.                                           |
| `url`             | Deploy URL, `https://alchemy.new/?package=org/project&version=1.2.3`. |

The job summary lists the archive size, `size-bytes`, `file-count`, both digests, packed files, and paths the packer excluded. It also says `alchemy.new.jsonc` is not in the archive. A skipped publish says that the publish was skipped. A dry run and a skipped publish both set `file-count` and `size-bytes` from the archive built in that run.

## What gets packed

Pass `archive` when the release job already built a `.tar.gz`. Otherwise the action packs `path`. The package root is the archive root. There is no wrapping directory.

The action does not install or prune dependencies. It refuses to upload an archive that fails the same checks the registry and the runner do:

- `alchemy.new.jsonc` is schema version 1, `source.kind` is `registry`, and `source` names this package. When `source.version` is set, it is the version being published
- the root `alchemy.new.jsonc` is not a member of the archive. Nested copies may stay. A prebuilt archive that contains a root copy fails before upload
- `deployment.entrypoint` present in the archive
- `node_modules/alchemy/bin/cli.js` present as a file, or as a relative symlink to a path inside the package. A directory symlink at `node_modules/alchemy` does not count
- every package imported at deploy time is in the archive (`runtime-import-check`, default `error`). The entrypoint, the modules it reaches (including workspace `infra/`), each Worker `main`, and a package's `vite.config.*` plus `src/` must resolve. A package only in `devDependencies` or root `overrides` fails. `import type` does not count. A dynamic import outside a Vite config is a warning. `warn` logs the missing packages and continues. `off` skips the check
- the deploy check (`validate`, default `true`). It extracts that archive, resolves Worker bundle imports, and runs `alchemy plan`. See [Deploy validation](#deploy-validation)
- no `.git` or `.alchemy`
- no secret env file (`.env.example` and `.env.sample` may stay)
- no `.npmrc`
- no private key
- gzip. 80 MiB is a soft warning. 256 MiB gzip is the hard cap
- manifest at most 256 KB

A checkout's `.git` directory and a local `.env` are dropped while packing. A prebuilt archive that still contains them fails before upload. Setting `default-excludes: false`, or naming a secret in `include`, fails instead of uploading that file.

### Default excludes

These paths are left out of a packed archive when `default-excludes` is `true`. `include` does not pull a hard-rejected path back in. To pack a test fixture or other soft-excluded path, set `default-excludes: false` and pass the files in `include`. Hard-rejected files still fail the run, so also `exclude` anything you do not want to fail on, such as `.git`. The action applies a user `exclude` pattern before `include` and before these defaults. That pattern can drop markdown outside `node_modules`. It drops a path even when `include` names that path.

**Hard-rejected.** A packed tree drops them. A prebuilt archive that contains them fails. An `include` that selects them fails.

- `.git`, `.alchemy`, `.hg`, `.svn`
- `.env`, `.env.*` other than `.env.example` and `.env.sample`, `.envrc`, and files ending in `.env`
- `.npmrc`, `.netrc`
- `id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519`, including inside `node_modules` (`.pub` files are not keys)
- `*.pem` outside `node_modules` (`node_modules/**/*.pem` may stay)
- `*.key`, `*.p12`, `*.pfx`, `*.p8` anywhere

**Also excluded by default.** A prebuilt archive may still contain these. Packing drops them.

- tests: `__tests__`, `__mocks__`, `test`, `tests`, `coverage`, `.nyc_output`, `.pytest_cache`, `*.test.*`, `*.spec.*`
- caches: `.cache`, `.turbo`, `.parcel-cache`, `.next/cache`
- editor and CI metadata: `.github`, `.circleci`, `.gitlab`, `.buildkite`, `.husky`, `.vscode`, `.idea`, `.aws`
- agent and release directories, at any depth: `.agents`, `.cursor`, `.claude`, `.tegami`, `.changeset`
- dependency metadata, only when a `node_modules` directory is on the path: `*.d.ts`, `*.map`, `*.md`
- junk: `.DS_Store`, `Thumbs.db`, `.eslintcache`, `.stylelintcache`, `*.log`, `*.tsbuildinfo`, `*.tar.gz`, `*.tgz`, `.gitmodules`

`*.d.ts`, `*.map`, and `*.md` stay outside `node_modules`. A build or a runtime may import that markdown. The same three names under `node_modules` are soft excludes. `include` does not put them back while `default-excludes` is `true`.

Symlinks are stored as symlinks. That is what pnpm and nub need inside `node_modules`. When the action packs a directory, an absolute symlink whose target stays inside the package root is written into the archive as the equivalent relative symlink. The link on disk is not changed. A symlink that leaves the package root fails the run, and nothing is uploaded. The error names each link path and its target. It lists up to 20 links, then a count of the rest. The link is not followed. nub's global virtual store is a common cause. Set `NPM_CONFIG_ENABLE_GLOBAL_VIRTUAL_STORE=false` on install, as described above. A symlink that points at a forbidden path, such as `.env` or `.git`, fails the same way. A prebuilt archive that contains an absolute symlink also fails. The store the links point at has to be inside `path`.

After selection, the action reads each packed `package.json` at the package root and under `node_modules`. When `exports`, `main`, `module`, or `bin` names a file that exclude patterns or the default excludes removed, the action emits one warning. The warning names the package, the field, and the dropped path. It lists up to 20 targets, then a count of the rest. Packing continues.

nub and pnpm often make `node_modules/alchemy` a directory symlink into that store, for example `node_modules/.store/...`. The registry requires `node_modules/alchemy/bin/cli.js` as its own archive member and does not walk the directory symlink. When that link points at a directory inside the package root, the action packs each file under it as a relative symlink to the store copy, and packs the store copy as well. An absolute directory symlink is expanded the same way when its target stays inside the package root. The link on disk is not changed. The directory symlink itself is not a member. Other directory symlinks stay as one symlink entry.

Packing writes a temporary `.tar.gz` on disk. File bytes are read and compressed into that file; the archive is not buffered in memory. The sha256 and the multipart upload then read the file back. 80 MiB is a soft warning: the job continues, and the log and the job summary record it. 256 MiB gzip is the hard cap. Packing stops once the gzip passes 256 MiB, and the action does not upload an archive over that cap.

## Immutable versions

The action looks up the version before it uploads. `on-immutable` defaults to `skip-if-digest-matches`.

- The archive sha256 differs, or the version record includes a manifest sha256 that differs: the run fails and prints the digests. Publish a new version.
- The digests match: the run succeeds, sets outputs from that version, and does not upload. The job summary says the publish was skipped. A version record with no `manifestSha256` is compared on the archive digest only.
- Set `on-immutable` to `fail` when a matching digest must stop the run. The message says the bytes are already published.
- A yanked version stays immutable. The message says it cannot be replaced and will not deploy.

```yaml
with:
  on-immutable: fail
```

## Dry run

`dry-run: true` packs, runs the deploy check, hashes, prints the file list, and writes the job summary. It does not exchange a token or call the registry. `id-token: write` is not required.

## Deploy validation

The check runs before upload. It is on by default. `validate: false` skips it.

alchemy.new does not install guest dependencies. The sandbox image is Node 24.15.0. nub 0.10.0 is installed on that image and is not on the deploy `PATH`. The runner streams the archive, checks the digest, extracts it with `tar -xzf` into `/workspace/project`, copies `alchemy.new.jsonc` into that directory, and runs:

```text
node node_modules/alchemy/bin/cli.js deploy <entrypoint> --stage <stage> --yes
```

This action builds that same archive, extracts it to an empty temporary directory, and does not install. It then runs two steps. A failure names the step and the module.

1. **Bundle.** For each Effect worker in the deploy graph, resolve the imports Alchemy's generated worker entry writes (`@alchemy.run/cloudflare/Bridge`, `alchemy/Runtime`, `effect/Effect`) and that file's own package imports. Resolution uses the worker bundler's export conditions (`workerd`, `worker`, `module`, `browser`, `production`, `import`). Keys are read in the order the package writes them. The first match wins. A missing `src/Bridge.ts` fails when the `worker` condition names it, even if `lib/Bridge.js` is in the archive.
2. **Plan.** Run `node node_modules/alchemy/bin/cli.js plan <entrypoint> --stage alchemy-new-validate`. `alchemy plan` is deploy with dry-run set. It does not apply changes. The command's environment has the Cloudflare credential variables removed, and `HOME` is the temporary directory, so `~/.alchemy` on the runner is not read.

solzero/agent-board 0.1.1 published, then the deploy failed with a BundleError: `@alchemy.run/cloudflare/Bridge` could not be resolved. The publish workflow excluded `node_modules/**/*.ts` and kept only a few Bootstrap paths. The worker condition for that subpath is `src/Bridge.ts`, which the archive no longer had. The runtime-import check treats an installed package as a leaf, so it did not open that file. The bundle step does.

`alchemy plan` can stop because a provider asks for Cloudflare credentials before rolldown finishes. When the output names missing credentials and does not name a bundle error, the action warns and continues. The bundle step has already run. That path does not cover a Vite production build, a live provider call, or an import the bundle step did not open. Run the job on `linux/amd64`. The sandbox is that platform, and native addons in the archive are built for it. The check uses the job's Node. Use Node 24 so it matches the sandbox.

There is no separate `validate` action path. The JavaScript entry has to sit next to `action.yml`, and this bundle already accepts `validate-only`.

### Validate only

`validate-only: true` runs the same check and does not call the registry. It does not need `token` or `permissions: id-token: write`. Pass `version`, or set `source.version` in `alchemy.new.jsonc`. That version is not uploaded. It has to match `source.version` when the manifest sets one.

```yaml
name: Validate alchemy.new deploy

on:
  pull_request:

permissions:
  contents: read

jobs:
  validate:
    name: Pack and validate
    runs-on: ubuntu-24.04
    steps:
      - name: Checkout
        uses: actions/checkout@v7

      - name: Setup Node
        uses: actions/setup-node@v7
        with:
          node-version: 24

      - name: Install and build
        env:
          NPM_CONFIG_ENABLE_GLOBAL_VIRTUAL_STORE: "false"
        run: |
          nub install --frozen-lockfile
          nub run build
          nub prune --prod

      - name: Validate the archive
        uses: SolZeroAI/alchemy-new-publish-action@v1
        with:
          validate-only: true
          path: .
          version: 1.2.3
```

Replace `1.2.3` with the version the release will publish. The step does not publish it.

## Registry calls

| Step                           | Request                                                                                            |
| ------------------------------ | -------------------------------------------------------------------------------------------------- |
| Exchange a GitHub OIDC token   | `POST /v1/oidc/github/exchange` with `{ token, org, project }` and no `Authorization` header       |
| See whether the version exists | `GET /v1/packages/{org}/{project}/versions/{version}`                                              |
| Start a multipart upload       | `POST /v1/packages/{org}/{project}/versions/{version}/uploads`                                     |
| Upload the manifest            | `PUT .../uploads/{uploadId}/manifest` with the raw file bytes and `Content-Type: application/json` |
| Upload each part               | `PUT .../uploads/{uploadId}/parts/{partNumber}` with `Content-Type: application/octet-stream`      |
| Finish                         | `POST .../complete` with `{ sha256, manifestSha256, parts: [{ partNumber, etag }] }`               |
| Give up after a failed upload  | `POST .../abort`                                                                                   |

The manifest goes up after the upload starts and before the parts. A second PUT before complete would replace it. Complete without a manifest returns `manifest_required`. Parts use the `partSize` from the start response. A small archive is one part. Every part is at most 8 MiB, and every part except the last is at least 5 MiB. Transient HTTP 408, 429, 500, 502, 503, and 504 responses, and network failures, retry up to four times with backoff. A `Retry-After` header is honored. Both digests are computed locally and sent on complete. The registry hashes the objects again.

This action does not yank, deprecate, mint tokens, or submit a listing. `POST /v1/registry/submissions` is a separate review step and does not use this credential.

## Contract notes

Production is `https://alchemy.new`. That origin is the default `registry-url`. The API Worker has no hostname of its own. The web host routes `/v1/*` to it, so `GET /v1/packages/...` is served on `https://alchemy.new`. Pre is `https://pre.alchemy.new`. Set `registry-url` to publish there. The deploy URL stays on `https://alchemy.new`.

The OpenAPI document fetched while this action was written does not list `/v1/oidc/github/exchange` or `/v1/packages/...` yet. Those routes are the unpublished registry contract this action implements. `GET /v1/packages/example-org/example-stack` returned an empty 404. Nothing here was uploaded to a live registry.

Other readings, where the contract was loose:

- The version lookup response body is not specified. The action treats a 200 as the same version record that complete returns, including `sha256`, `manifestSha256`, and `yanked`. A record without a sha256 cannot be skipped. A record without `manifestSha256` can be skipped when the archive sha256 matches, because that digest is not there to compare. A record that includes a different manifest sha256 cannot be skipped.
- Schema version is 1. There is no schema v2. The attached project schema's `source` list names GitHub releases and npm only, while the registry API requires `source.kind` of `registry` for this publish. The publisher skill's compatibility note still says to use schema version 2 and that version 1 is retired. This action follows the registry API: schema version 1 and a registry source. It does not require a particular `$schema` URL. The skill uses `https://alchemy.new/schema/project.json`. The schema document's id is `https://alchemy.new/schema/v1/project.json`.
- `immutable_version` is specified as the result of publishing an existing version, not which call returns it. The action handles it on the version lookup, on start, and on complete.
- There is no list-parts call. A dropped connection retries the current part, then aborts the upload. A later job starts a new upload.
- The exchange example sends the GitHub JWT in the JSON body. The action does not also send it as `Authorization`, because that header is an `anr_` or `anu_` credential.
- Part bodies are slices of the gzip file, so the part `Content-Type` is `application/octet-stream`. The contract allows that or `application/gzip`. The stored object is `application/gzip`.
- "Private key names" is not an exhaustive list. The action rejects `id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519`, `*.key`, `*.p12`, `*.pfx`, and `*.p8` everywhere, plus `*.pem` outside `node_modules`. It also rejects `.netrc`, `.envrc`, and `*.env`. `.env.example` and `.env.sample` are the only env-file exceptions.
- `source.version` is optional. When it is set, it must be the version being published. A mismatch fails before upload, because a published version cannot be replaced.
- One-click parameter checks belong to listing review, not to this upload.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md). The action is JavaScript for the `node24` runner, bundled to `dist/index.cjs`. Development uses Node 24.15.0 and nub 0.11.1. CI typechecks, lints with oxlint, checks formatting with oxfmt, tests, and fails if the bundle is stale. It also dry-runs the bundle against `fixtures/ready-package`, checks that a prebuilt archive containing `.git` is rejected, and checks that a prebuilt archive with `alchemy.new.jsonc` at its root is rejected. Releases are cut by Tegami after Validate succeeds on `master`. The floating `v1` tag moves only for a stable 1.x release.

[Security reports](SECURITY.md) go through GitHub private vulnerability reporting.
