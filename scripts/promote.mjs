/** Move a staged inbox item into the catalog without losing the old copy on failure. */

import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";

/** Sibling path used to park the old target while the new one moves in. */
export function asidePath(target, now = Date.now()) {
  return `${target}.replaced-${now}`;
}

/**
 * Promote `source` to `target`. With `force`, an existing target is renamed
 * aside first and deleted only after the new item is in place; if the move
 * fails, the old target is restored. If deleting the aside copy fails after a
 * successful move, a warning names the leftover path and the call still succeeds.
 * @returns {"dry-run" | "promoted"}
 */
export function promotePath(source, target, { dryRun = false, force = false, log = console.log, now = Date.now, remove = rmSync } = {}) {
  if (!existsSync(source)) throw new Error(`Missing staging path: ${source}`);
  const replacing = existsSync(target);
  if (replacing && !force) throw new Error(`Destination exists (pass --force to replace): ${target}`);
  if (dryRun) {
    log(`DRY-RUN  ${source} -> ${target}${replacing ? " (replaces existing)" : ""}`);
    return "dry-run";
  }
  mkdirSync(path.dirname(target), { recursive: true });
  const aside = replacing ? asidePath(target, now()) : null;
  if (aside) renameSync(target, aside);
  try {
    moveInto(source, target);
  } catch (error) {
    if (aside) {
      rmSync(target, { recursive: true, force: true });
      renameSync(aside, target);
    }
    throw error;
  }
  if (aside) {
    try {
      remove(aside, { recursive: true, force: true });
    } catch (error) {
      log(`WARN  Promoted, but could not delete the replaced copy; remove it manually: ${aside} (${error.message})`);
    }
  }
  log(`Promoted ${source} -> ${target}`);
  return "promoted";
}

function moveInto(source, target) {
  try {
    renameSync(source, target);
  } catch {
    if (statSync(source).isDirectory()) throw new Error(`Cannot promote directory across volumes; move manually: ${source}`);
    copyFileSync(source, target);
    rmSync(source, { force: true });
  }
}
