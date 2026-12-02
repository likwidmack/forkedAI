import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { asidePath, promotePath } from "./promote.mjs";

const scratch = mkdtempSync(path.join(os.tmpdir(), "gaic-promote-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
let counter = 0;
function layout() {
  const dir = path.join(scratch, String(counter++));
  mkdirSync(path.join(dir, "inbox", "vae"), { recursive: true });
  mkdirSync(path.join(dir, "models", "vae"), { recursive: true });
  return dir;
}
const quiet = () => {};

describe("promotePath", () => {
  it("warns and still promotes when deleting the aside copy fails", () => {
    const dir = layout();
    const source = path.join(dir, "inbox", "vae", "a.safetensors");
    const target = path.join(dir, "models", "vae", "a.safetensors");
    writeFileSync(source, "new");
    writeFileSync(target, "old");
    const lines = [];
    const result = promotePath(source, target, {
      force: true,
      now: () => 42,
      log: (line) => lines.push(line),
      remove: () => {
        throw new Error("EBUSY");
      }
    });
    assert.equal(result, "promoted");
    assert.equal(readFileSync(target, "utf8"), "new");
    assert.ok(lines.some((line) => line.includes("WARN") && line.includes(`${target}.replaced-42`)));
  });

  it("moves a new file into the catalog", () => {
    const dir = layout();
    const source = path.join(dir, "inbox", "vae", "a.safetensors");
    const target = path.join(dir, "models", "vae", "a.safetensors");
    writeFileSync(source, "new");
    assert.equal(promotePath(source, target, { log: quiet }), "promoted");
    assert.equal(readFileSync(target, "utf8"), "new");
    assert.equal(existsSync(source), false);
  });

  it("refuses to replace an existing target without force", () => {
    const dir = layout();
    const source = path.join(dir, "inbox", "vae", "a.safetensors");
    const target = path.join(dir, "models", "vae", "a.safetensors");
    writeFileSync(source, "new");
    writeFileSync(target, "old");
    assert.throws(() => promotePath(source, target, { log: quiet }), /--force/);
    assert.equal(readFileSync(target, "utf8"), "old");
  });

  it("replaces with force and leaves no aside copy behind", () => {
    const dir = layout();
    const source = path.join(dir, "inbox", "vae", "a.safetensors");
    const target = path.join(dir, "models", "vae", "a.safetensors");
    writeFileSync(source, "new");
    writeFileSync(target, "old");
    promotePath(source, target, { force: true, log: quiet });
    assert.equal(readFileSync(target, "utf8"), "new");
    assert.deepEqual(readdirSync(path.join(dir, "models", "vae")), ["a.safetensors"]);
  });

  it("restores the old target when the move fails", () => {
    const dir = layout();
    const source = path.join(dir, "inbox", "vae", "pack");
    const target = path.join(dir, "models", "vae", "pack");
    mkdirSync(source);
    mkdirSync(target);
    writeFileSync(path.join(target, "keep.txt"), "old");
    // Remove the source after the existence check so the move itself fails.
    let checks = 0;
    const now = () => {
      if (++checks === 1) rmSync(source, { recursive: true, force: true });
      return 1;
    };
    assert.throws(() => promotePath(source, target, { force: true, log: quiet, now }));
    assert.equal(readFileSync(path.join(target, "keep.txt"), "utf8"), "old");
    assert.equal(existsSync(asidePath(target, 1)), false);
  });

  it("changes nothing under dry-run", () => {
    const dir = layout();
    const source = path.join(dir, "inbox", "vae", "a.safetensors");
    const target = path.join(dir, "models", "vae", "a.safetensors");
    writeFileSync(source, "new");
    writeFileSync(target, "old");
    assert.equal(promotePath(source, target, { force: true, dryRun: true, log: quiet }), "dry-run");
    assert.equal(readFileSync(target, "utf8"), "old");
    assert.equal(existsSync(source), true);
  });
});
