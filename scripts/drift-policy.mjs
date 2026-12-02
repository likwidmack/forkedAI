/**
 * Pure drift checks: values copied out of their source of truth (image tags,
 * gateway ports, storage roots) must still match it. No file access here;
 * scripts/validate.mjs reads the files and reports what these return.
 */

// A version tag starts with a digit (optionally `v`) and never ends in
// punctuation, so "…:0.35.1." at the end of a sentence reads as 0.35.1.
const TAG = "v?\\d(?:[A-Za-z0-9._-]*[A-Za-z0-9])?";
const REPO = "[a-z0-9][a-z0-9._-]*(?:/[a-z0-9][a-z0-9._-]*)*";
const REF = new RegExp(`^(${REPO}):(${TAG})$`);
const REGISTRY = /^docker\.io\/(?:library\/)?/;

/** Drop quotes, a `@sha256:` digest and a Docker Hub registry prefix. */
function cleanRef(ref) {
  return String(ref ?? "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/@sha256:[A-Fa-f0-9]+$/, "")
    .replace(REGISTRY, "");
}

/** "repo:tag" -> { repo, tag, version } where version is the tag up to its first "-". */
export function parseImageRef(ref) {
  const match = REF.exec(cleanRef(ref));
  if (!match) return null;
  return { repo: match[1], tag: match[2], version: match[2].split("-")[0] };
}

/** Image references written in a source file, with their line numbers. */
function sourceImageRefs(text) {
  const found = [];
  const patterns = [
    /\$\{[A-Z0-9_]+_IMAGE:-([^}\s]+)\}/g,
    /^\s*image:\s*(["']?[^\s"'#$][^\s"'#]*["']?)\s*(?:#.*)?$/gm,
    /^\s*ARG\s+[A-Z0-9_]+=(["']?[^\s"']+["']?)\s*(?:#.*)?$/gm,
    // A templated base (`FROM ${OLLAMA_IMAGE}`, `FROM node:${VERSION}`) is not a pin.
    /^\s*FROM\s+(?:--platform=\S+\s+)?(?![^\s]*\$)([^\s]+)/gm,
    /^#\s*syntax=(\S+)/gm
  ];
  for (const pattern of patterns) {
    for (const match of String(text).matchAll(pattern)) found.push({ ref: match[1], line: lineOf(text, match.index) });
  }
  return found;
}

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Compose `${VAR_IMAGE:-repo:tag}` defaults, by variable name. */
export function composeImageDefaults(text) {
  const defaults = new Map();
  for (const match of String(text).matchAll(/\$\{([A-Z0-9_]+_IMAGE):-([^}\s]+)\}/g)) {
    if (!defaults.has(match[1])) defaults.set(match[1], match[2]);
  }
  return defaults;
}

/**
 * Canonical image versions per repository, read from the files that actually
 * run: Compose defaults and literal `image:` lines, Dockerfile `ARG *=ref`,
 * literal `FROM ref` and `# syntax=ref`.
 * @param {{file: string, text: string}[]} sources
 * @returns {Map<string, Set<string>>}
 */
export function canonicalImages(sources) {
  const canon = new Map();
  for (const { text } of sources) {
    for (const { ref } of sourceImageRefs(text)) {
      const parsed = parseImageRef(ref);
      if (!parsed) continue;
      if (!canon.has(parsed.repo)) canon.set(parsed.repo, new Set());
      canon.get(parsed.repo).add(parsed.version);
    }
  }
  return canon;
}

/**
 * A source image reference that does not parse would silently switch off the
 * check for its repository, so it is reported. Unversioned local tags such as
 * `gaic/ollama:local` are not pins and are skipped.
 */
export function unparsedImageSources(sources) {
  const problems = [];
  for (const { file, text } of sources) {
    for (const { ref, line } of sourceImageRefs(text)) {
      const cleaned = cleanRef(ref);
      if (parseImageRef(cleaned) || !cleaned.includes(":") || /:[A-Za-z][A-Za-z0-9._-]*$/.test(cleaned)) continue;
      problems.push(`${file}:${line} ${ref} — image reference not understood by scripts/drift-policy.mjs`);
    }
  }
  return problems;
}

/** Dockerfile `ARG *_IMAGE=ref` defaults, by name. */
export function dockerfileArgDefaults(text) {
  const args = new Map();
  for (const match of String(text).matchAll(/^\s*ARG\s+([A-Z0-9_]+_IMAGE)=["']?([^\s"']+)["']?/gm)) {
    if (!args.has(match[1])) args.set(match[1], match[2]);
  }
  return args;
}

/**
 * `NAME = "value"` string literals (scripts) must equal the expected source
 * default exactly, e.g. the CPU LocalAI tag in scripts/docker.mjs.
 */
export function assignmentProblems(file, text, name, expected, sourceName) {
  const problems = [];
  const pattern = new RegExp(`\\b${escapeRegExp(name)}\\s*=\\s*["']([^"']+)["']`, "g");
  for (const match of String(text).matchAll(pattern)) {
    if (match[1] !== expected) {
      problems.push(`${file}:${lineOf(text, match.index)} ${name}=${match[1]} — ${sourceName} default is ${expected}`);
    }
  }
  return problems;
}

/** A variable defaulted in both compose.yaml and an overlay must keep one version. */
export function overlayVersionProblems(baseDefaults, overlayDefaults) {
  const problems = [];
  for (const [name, overlay] of overlayDefaults) {
    if (!baseDefaults.has(name)) continue;
    const base = parseImageRef(baseDefaults.get(name));
    const other = parseImageRef(overlay);
    if (base && other && (base.repo !== other.repo || base.version !== other.version)) {
      problems.push(`${name} — compose.yaml uses ${base.repo}:${base.tag} (${base.version}) but compose.cpu.yaml uses ${other.repo}:${other.tag} (${other.version})`);
    }
  }
  return problems;
}

/**
 * Every `repo:version...` mention of a pinned repository must use a version the
 * sources pin. Variant suffixes (`-gpu-intel`) are free; the version is not.
 */
export function imageCopyProblems(file, text, canon) {
  const problems = [];
  for (const [repo, versions] of canon) {
    const pattern = new RegExp(`(?<![A-Za-z0-9._/-])(?:docker\\.io/(?:library/)?)?${escapeRegExp(repo)}:(${TAG})`, "g");
    for (const match of String(text).matchAll(pattern)) {
      const version = match[1].split("-")[0];
      if (!versions.has(version)) {
        problems.push(
          `${file}:${lineOf(text, match.index)} ${repo}:${match[1]} — pinned version is ${[...versions].join(" or ")} (compose.yaml, compose.cpu.yaml, docker/*.Dockerfile)`
        );
      }
    }
  }
  return problems;
}

/**
 * Active `*_IMAGE=` lines in .env.example must equal the compose.yaml default;
 * commented `# *_IMAGE=` lines (the CPU alternative) must equal the overlay's.
 */
export function envImageProblems(envText, defaults, overlayDefaults = new Map()) {
  const problems = [];
  String(envText)
    .split(/\r?\n/)
    .forEach((line, index) => {
      const match = /^(#\s*)?([A-Z0-9_]+_IMAGE)=(["']?[^\s"'#]+["']?)\s*(?:#.*)?$/.exec(line.trim());
      if (!match) return;
      const [, commented, name, rawValue] = match;
      const value = rawValue.replace(/^["']|["']$/g, "");
      const expected = commented ? overlayDefaults.get(name) : defaults.get(name);
      if (expected === undefined || value === expected) return;
      const source = commented ? "compose.cpu.yaml" : "compose.yaml";
      problems.push(`.env.example:${index + 1} ${commented ? "# " : ""}${name}=${value} — ${source} default is ${expected}`);
    });
  return problems;
}

/** `https://localhost:<port>` / `https://127.0.0.1:<port>` must be a gateway port from config/stack.json. */
export function gatewayPortProblems(file, text, ports) {
  const problems = [];
  for (const match of String(text).matchAll(/https:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):(\d+)/gi)) {
    const port = Number(match[1]);
    if (!ports.has(port)) {
      problems.push(`${file}:${lineOf(text, match.index)} ${match[0]} — gateway ports are ${[...ports].join(", ")} (config/stack.json)`);
    }
  }
  return problems;
}

function normalizePath(value) {
  return value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/** Path segments after its anchor (`c:`, `/mnt/c`, `~`). */
function segmentsAfterAnchor(path) {
  const anchored = /^(?:[a-z]:|\/mnt\/[a-z]|~)(\/.*)?$/.exec(path);
  return anchored?.[1] ? anchored[1].split("/").filter(Boolean).length : 0;
}

/**
 * A path in a storage family must be a root, under a root, or an ancestor of a
 * root from config/storage.json. A family is a root's parent folder when that
 * parent sits at least one level below its drive, `/mnt/x` or `~`; otherwise
 * the root itself (so `E:\VIMG` does not claim all of `E:\`).
 * @param {{pathWindows?: string, pathWsl?: string, pathPosix?: string}[]} roots
 */
export function storagePathProblems(file, text, roots) {
  const rootPaths = roots.flatMap((root) => [root.pathWindows, root.pathWsl, root.pathPosix]).filter(Boolean).map(normalizePath);
  const families = new Set(
    rootPaths.map((root) => {
      const parent = root.slice(0, root.lastIndexOf("/"));
      return segmentsAfterAnchor(parent) >= 1 ? parent : root;
    })
  );
  const within = (candidate, base) => candidate === base || candidate.startsWith(`${base}/`);
  const problems = [];
  const tokens = /(?<![A-Za-z0-9])(?:[A-Za-z]:[\\/]|\/mnt\/[a-z]\/|~\/)[^\s`'"<>|,;)\]*]*/g;
  for (const match of String(text).matchAll(tokens)) {
    const raw = match[0].replace(/[.:]+$/, "");
    const candidate = normalizePath(raw);
    if (![...families].some((family) => within(candidate, family))) continue;
    if (rootPaths.some((root) => within(candidate, root) || within(root, candidate))) continue;
    problems.push(`${file}:${lineOf(text, match.index)} ${raw} — not a storage root or under one (config/storage.json)`);
  }
  return problems;
}
