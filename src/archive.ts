import { createHash } from "node:crypto"
import { createReadStream, createWriteStream, type Stats } from "node:fs"
import { lstat, mkdir, mkdtemp, open, readlink, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { pipeline } from "node:stream/promises"
import { create, list, WriteEntry, type ReadEntry } from "tar"
import { formatBytes } from "./bytes.ts"
import { MAX_ARCHIVE_BYTES } from "./constants.ts"
import { ActionError, nodeErrorCode } from "./errors.ts"
import {
  formatOutsideSymlinkFailure,
  symlinkArchiveTarget,
  symlinkProblem,
  type OutsideSymlink,
} from "./links.ts"
import { normalizeRelPath, resolvedSymlink } from "./paths.ts"
import { hardRejectReason } from "./rules.ts"

export interface ArchiveEntry {
  path: string
  type: "file" | "symlink" | "directory" | "other"
  size: number
  linkTarget?: string
}

function entryType(type: ReadEntry["type"]): ArchiveEntry["type"] {
  if (type === "File" || type === "OldFile" || type === "ContiguousFile" || type === "Link") {
    return "file"
  }

  if (type === "SymbolicLink") return "symlink"

  if (type === "Directory") return "directory"

  return "other"
}

export async function assertGzip(filePath: string): Promise<void> {
  const handle = await open(filePath, "r")

  try {
    const buf = Buffer.alloc(2)
    const { bytesRead } = await handle.read(buf, 0, 2, 0)

    if (bytesRead < 2 || buf[0] !== 0x1f || buf[1] !== 0x8b) {
      throw new ActionError(
        "Archive is not gzip. alchemy.new stores a .tar.gz archive with content type application/gzip.",
      )
    }
  } finally {
    await handle.close()
  }
}

export async function fileSize(filePath: string): Promise<number> {
  const info = await stat(filePath)

  if (!info.isFile()) throw new ActionError(`Archive path is not a file: ${filePath}`)

  return info.size
}

export async function sha256File(filePath: string): Promise<string> {
  const hash = createHash("sha256")
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(filePath)
    stream.on("data", (chunk: Buffer | string) => {
      hash.update(chunk)
    })
    stream.on("error", reject)
    stream.on("end", () => resolve())
  })

  return hash.digest("hex")
}

export async function listArchive(archivePath: string): Promise<ArchiveEntry[]> {
  const entries: ArchiveEntry[] = []
  await list({
    file: archivePath,
    strict: true,
    onEntry(entry) {
      const path = normalizeRelPath(entry.path)

      const packed: ArchiveEntry = {
        path: path ?? entry.path,
        type: entryType(entry.type),
        size: entry.size,
      }

      if (entry.linkpath) packed.linkTarget = entry.linkpath
      entries.push(packed)
    },
  })

  return entries
}

/** One file is read at a time, in chunks, so a large tree does not sit in memory. */
const PACK_READ_BYTES = 256 * 1024

/** The mode of a symlink that the pack writes from `links`, as `lstat` gives it. */
const LINK_MODE = 0o777

interface PackOptions {
  /** Compressed size limit. Packing stops once the gzip exceeds this. */
  maxBytes?: number
  /**
   * Paths stored as these relative symlinks instead of the filesystem node.
   * Used when `node_modules/alchemy` is a directory symlink and each child
   * must be its own archive member.
   */
  links?: ReadonlyMap<string, string>
}

/**
 * A path that the pack reads from the package root, or a symlink entry that
 * it writes from memory. `archiveLink` replaces the link text on disk.
 */
type PlannedEntry =
  | { kind: "path"; relativePath: string; archiveLink?: string }
  | { kind: "link"; relativePath: string; archiveLink: string }

/**
 * Read each symlink's text and reject every target that leaves the package
 * root in one failure. The target path is not resolved and the link is not
 * followed. Planning finishes before any archive byte is written.
 */
async function planPackEntries(
  root: string,
  files: readonly string[],
  links: ReadonlyMap<string, string> | undefined,
): Promise<PlannedEntry[]> {
  const outside: OutsideSymlink[] = []
  let forbidden: string | undefined
  let missing: string | undefined
  const planned: PlannedEntry[] = []

  for (const relativePath of files) {
    const preset = links?.get(relativePath)

    if (preset !== undefined) {
      if (symlinkArchiveTarget(root, relativePath, preset) === null) {
        outside.push({ path: relativePath, target: preset })
        continue
      }

      const problem = symlinkProblem(relativePath, preset)

      if (problem) {
        if (!forbidden) forbidden = problem
        continue
      }

      planned.push({ kind: "link", relativePath, archiveLink: preset })
      continue
    }

    const inspected = await inspectPackedPath(root, relativePath)

    if (inspected.kind === "outside") {
      outside.push(inspected.link)
      continue
    }

    if (inspected.kind === "forbidden") {
      if (!forbidden) forbidden = inspected.message
      continue
    }

    if (inspected.kind === "missing") {
      if (!missing) missing = inspected.message
      continue
    }

    planned.push(inspected.entry)
  }

  if (outside.length > 0) throw new ActionError(formatOutsideSymlinkFailure(outside))

  if (forbidden) throw new ActionError(forbidden)

  if (missing) throw new ActionError(missing)

  if (planned.length === 0) {
    throw new ActionError("Nothing to pack. The include and exclude rules removed every file.")
  }

  return planned
}

type PackedInspection =
  | { kind: "outside"; link: OutsideSymlink }
  | { kind: "forbidden"; message: string }
  | { kind: "missing"; message: string }
  | { kind: "file"; entry: PlannedEntry }

async function inspectPackedPath(root: string, relativePath: string): Promise<PackedInspection> {
  const absolute = join(root, relativePath)
  let info: Stats

  try {
    info = await lstat(absolute)
  } catch (error) {
    const code = nodeErrorCode(error)

    if (code === "ENOENT") {
      return {
        kind: "missing",
        message: `Cannot pack ${relativePath}: the file is missing.`,
      }
    }

    throw error
  }

  if (!info.isSymbolicLink()) {
    return { kind: "file", entry: { kind: "path", relativePath } }
  }

  const target = await readlink(absolute)
  const archiveTarget = symlinkArchiveTarget(root, relativePath, target)

  if (archiveTarget === null) {
    return { kind: "outside", link: { path: relativePath, target } }
  }

  const resolved = resolvedSymlink(relativePath, archiveTarget)

  if (resolved) {
    const reason = hardRejectReason(resolved)

    if (reason) {
      return {
        kind: "forbidden",
        message: `symlink ${relativePath} points at a forbidden path (${resolved})`,
      }
    }
  }

  return {
    kind: "file",
    entry: { kind: "path", relativePath, archiveLink: archiveTarget },
  }
}

/**
 * Pack selected files so the package root is the archive root.
 *
 * Writes a temporary `.tar.gz`. Entries are read one at a time and compressed
 * into that file. The archive is not buffered in memory. Symlinks are stored
 * as symlinks. An absolute symlink whose target stays inside the package root
 * is stored as the equivalent relative symlink. The link on disk is not
 * changed. A path in `options.links` is stored as that relative symlink even
 * when the filesystem path is a file reached through a directory symlink. A
 * symlink that points outside the package root, or at a forbidden path, fails
 * the pack. Outside-root links are listed together. Their targets are not
 * followed.
 */
export async function packFiles(
  root: string,
  files: readonly string[],
  destination: string,
  options: PackOptions = {},
): Promise<void> {
  if (files.length === 0) {
    throw new ActionError("Nothing to pack. The include and exclude rules removed every file.")
  }

  const planned = await planPackEntries(root, files, options.links)
  const maxBytes = options.maxBytes ?? MAX_ARCHIVE_BYTES
  await mkdir(dirname(destination), { recursive: true })
  const archiveLinks = new Map<string, string>()
  const inputs: Array<string | WriteEntry> = []

  for (const item of planned) {
    if (item.kind === "link") {
      inputs.push(
        new WriteEntry({
          path: item.relativePath,
          type: "SymbolicLink",
          linkpath: item.archiveLink,
          mode: LINK_MODE,
          mtime: new Date(),
        }),
      )
      continue
    }

    if (item.archiveLink !== undefined) archiveLinks.set(item.relativePath, item.archiveLink)
    inputs.push(item.relativePath)
  }

  // tar reads one path at a time, on demand, and writes a file of more than
  // PACK_READ_BYTES in chunks. Hardlinks to a file already in the archive are
  // written as Link entries.
  const archive = create(
    {
      cwd: root,
      gzip: true,
      portable: true,
      strict: true,
      noDirRecurse: true,
      jobs: 1,
      maxReadSize: PACK_READ_BYTES,
      onWriteEntry(entry) {
        if (entry.type !== "SymbolicLink") return
        const link = archiveLinks.get(entry.path)

        if (link !== undefined) entry.linkpath = link
      },
    },
    inputs,
  )

  let written = 0

  try {
    await pipeline(
      archive,
      async function* capSize(chunks: AsyncIterable<Uint8Array>) {
        for await (const chunk of chunks) {
          written += chunk.length

          if (written > maxBytes) {
            throw new ActionError(
              `Archive exceeded the ${formatBytes(maxBytes)} size cap while packing (${written} bytes written).`,
            )
          }

          yield chunk
        }
      },
      createWriteStream(destination),
    )
  } catch (error) {
    await rm(destination, { force: true })
    throw error
  }
}

export async function tempArchivePath(): Promise<string> {
  const base = process.env.RUNNER_TEMP || tmpdir()
  const dir = await mkdtemp(join(base, "alchemy-new-"))

  return join(dir, "alchemy.new.tar.gz")
}

export function memberMap(entries: readonly ArchiveEntry[]): Map<string, ArchiveEntry> {
  const files = new Map<string, ArchiveEntry>()

  for (const entry of entries) {
    if (entry.type === "file" || entry.type === "symlink") files.set(entry.path, entry)
  }

  return files
}

export async function pathExists(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath)

    return info.isFile() || info.isSymbolicLink()
  } catch {
    return false
  }
}
