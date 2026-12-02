import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertUpdatable } from "./repo-policy.mjs";

describe("assertUpdatable", () => {
  it("allows a clean fork on the upstream default branch", () => {
    assert.doesNotThrow(() =>
      assertUpdatable({ branch: "main", upstreamDefault: "main", dirty: false })
    );
  });

  it("refuses a feature branch and names both branches", () => {
    assert.throws(
      () => assertUpdatable({ branch: "feat/x", upstreamDefault: "main", dirty: false }),
      /feat\/x.*main|main.*feat\/x/
    );
  });

  it("refuses detached HEAD", () => {
    assert.throws(
      () => assertUpdatable({ branch: "(detached)", upstreamDefault: "main", dirty: false }),
      /detached/
    );
  });

  it("refuses a dirty worktree", () => {
    assert.throws(
      () => assertUpdatable({ branch: "main", upstreamDefault: "main", dirty: true }),
      /dirty/
    );
  });

  it("refuses master when upstream default is main", () => {
    assert.throws(
      () => assertUpdatable({ branch: "master", upstreamDefault: "main", dirty: false }),
      /master/
    );
  });
});
