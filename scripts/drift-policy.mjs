/**
 * Pure drift checks: values copied out of their source of truth (image tags,
 * gateway ports, storage roots) must still match it. No file access here;
 * scripts/validate.mjs reads the files and reports what these return.
 */

const TAG = "v?\\d[A-Za-z0-9._-]*";
const REF = new RegExp(`^([a-z0-9][a-z0-9._-]*(?:/[a-z0-9][a-z0-9._-]*)*):(${TAG})$`);

/** "repo:tag" -> { repo, tag, version } where version is the tag up to its first "-". */
export function parseImageRef(ref) {
  const match = REF.exec(String(ref ?? "").trim());
  if (!match) return null;
  return { repo: match[1], tag: match[2], version: match[2].split("-")[0] };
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
  const add = (ref) => {
    const parsed = parseImageRef(ref);
    if (!parsed) return;
    if (!canon.has(parsed.repo)) canon.set(parsed.repo, new Set());
    canon.get(parsed.repo).add(parsed.version);
  };
  for (const { text } of sources) {
    for (const ref of composeImageDefaults(text).values()) add(ref);
    for (const match of String(text).matchAll(/^\s*image:\s*([^\s$#]+)\s*$/gm)) add(match[1]);
    for (const match of String(text).matchAll(/^\s*ARG\s+[A-Z0-9_]+=(\S+)\s*$/gm)) add(match[1]);
    for (const match of String(text).matchAll(/^\s*FROM\s+([^\s$]+)/gm)) add(match[1]);
    for (const match of String(text).matchAll(/^#\s*syntax=(\S+)/gm)) add(match[1]);
  }
  return canon;
}

/**
 * Every `repo:version...` mention of a pinned repository must use a version the
 * sources pin. Variant suffixes (`-gpu-intel`) are free; the version is not.
 */
export function imageCopyProblems(file, text, canon) {
  const problems = [];
  for (const [repo, versions] of canon) {
    const pattern = new RegExp(`(?<![A-Za-z0-9._/-])${escapeRegExp(repo)}:(${TAG})`, "g");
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

/** Active `*_IMAGE=` lines in .env.example must equal the Compose default. */
export function envImageProblems(envText, defaults) {
  const problems = [];
  String(envText)
    .split(/\r?\n/)
    .forEach((line, index) => {
      const match = /^([A-Z0-9_]+_IMAGE)=(\S+)\s*$/.exec(line.trim());
      if (!match || !defaults.has(match[1])) return;
      if (match[2] !== defaults.get(match[1])) {
        problems.push(`.env.example:${index + 1} ${match[1]}=${match[2]} — compose.yaml default is ${defaults.get(match[1])}`);
      }
    });
  return problems;
}

/** `https://localhost:<port>` / `https://127.0.0.1:<port>` must be a gateway port from config/stack.json. */
export function gatewayPortProblems(file, text, ports) {
  const problems = [];
  for (const match of String(text).matchAll(/https:\/\/(?:localhost|127\.0\.0\.1):(\d+)/g)) {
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
