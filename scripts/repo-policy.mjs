// Pure policy for `repos:update`: a managed fork may only be fast-forwarded
// from upstream while it sits on the upstream default branch.
export function assertUpdatable({ branch, upstreamDefault, dirty }) {
  if (dirty) throw new Error("refusing to merge into a dirty worktree");
  if (branch === "(detached)") throw new Error("refusing to update detached HEAD");
  if (branch !== upstreamDefault) {
    throw new Error(
      `refusing to fast-forward branch "${branch}" from upstream/${upstreamDefault}; check out "${upstreamDefault}" first`
    );
  }
}
