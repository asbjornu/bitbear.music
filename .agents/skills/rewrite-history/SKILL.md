---
name: rewrite-history
description: Use when squashing or cleaning up a branch's Git history into minimal logical commits — folding fixups, WIP and debug changes.
---

# Rewrite branch history

Reduce a branch to the fewest commits that still capture its logical changes.

## Rules

- **Only the branch's own commits.** Rewrite only commits after `origin/main`;
  never touch `origin/main` or shared branches.
- **Group by logical feature.** One commit per feature in the final diff; drop
  WIP, refactor and reshuffle commits that leave the final state unchanged.
- **Drop debug-logging commits.** Squash any commit adding or removing
  diagnostics so logging is gone from the final tree.
- **Fold fixups into the original.** Fixes to code added earlier in the branch
  become `git commit --fixup=<sha>`; no standalone "fix" commits remain.
- **Messages describe the final diff only.** Never mention squashed-away code,
  intermediate steps or removed paths.

## Workflow

1. Fetch and rebase onto `origin/main` first:
   `git fetch origin main && git rebase origin/main`.
2. Record the old tip (`old=$(git rev-parse HEAD)`) and plan:
   `base=$(git merge-base origin/main HEAD)`,
   `git log --oneline $base..HEAD`, `git diff $base...HEAD --stat`. Map each
   commit to a feature, drop, or fixup bucket.
3. Rewrite: `git rebase -i --autosquash $base` (reorder, `fixup`/`squash`,
   `reword`, `drop`).
4. Verify every rewritten commit with the checks relevant to its changes (at
   minimum `bundle exec rake spec`; see `jekyll-build-verify`). They must pass
   at each commit, not just the tip.
5. Verify the final tree: `git diff $old HEAD` must be empty.
6. Follow AGENTS.md commit conventions (`git commit -S`; terse header ≤50 chars,
   repeated in the body if truncated; body wrapped at 72).

Never rewrite `origin/main` or shared branches. Only push when asked, using
`git push --force-with-lease`.
