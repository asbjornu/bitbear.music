# AGENTS.md

Guidance for AI agents working in this repository.

## Environment setup

The shell's default PATH excludes Homebrew. Export Homebrew, Ruby 4 and a
UTF-8 locale before any git, gpg, Ruby or Node command:

```sh
BREW_PREFIX="/usr/local"; [ "$(uname -m)" = "arm64" ] && BREW_PREFIX="/opt/homebrew"
export PATH="$BREW_PREFIX/bin:$BREW_PREFIX/opt/ruby/bin:$PATH"
export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8
```

The locale matters: Ruby defaults to US-ASCII under `C`, which makes Jekyll
abort with `invalid byte sequence in US-ASCII` while scanning posts.

Verify: `ruby --version` (`4.x`), `git lfs version` (`3.x`), and
`gpg --list-secret-keys --keyid-format LONG` (key `C3D5E883`).

## Worktree rule

`/Users/bitbear/Dev/bitbear.music` may be in use by other sessions. Before
editing anything, create your own worktree and branch:

```sh
git worktree add ../bitbear.music-<agent-name> -b <agent-name>/work
```

Do all edits, builds and commits inside that worktree. Never modify or commit
in the primary checkout; if you do so by mistake, undo it there and redo the
work in a worktree. Remove your worktree only after the commit in "Before
finishing" is done. Never merge, push or change `main` in the primary checkout
unless the user explicitly approves it.

`.git` (including the LFS cache) is shared across worktrees; `node_modules` is
not — run `npm ci` per worktree or symlink the primary checkout's
`node_modules`.

## Skills

Load the relevant skill before working in its area:

- `jekyll-build-verify` — build/test commands (`rake build`, `spec`,
  `htmlproofer`, `clean`), preview server and stale `_site` troubleshooting.
- `music-post-authoring` — sourcing, front-matter, scener aliases, tags/formats
  and JSON-LD rules for posts under `music/_posts`.
- `music-metadata-verification` — verify ISRC, title and length against
  Tidal/Deezer with the bundled checker.
- `cover-art-workflow` — covers, `@2x` twins, `rake covers:*` and auto-generation.
- `rubocop-plugins-cleanup` — house rules for `bundle exec rubocop -A` fixes in
  `_plugins/**/*.rb`.
- `rewrite-history` — squash a branch's commits into clean logical commits.

## Always-on rules

- Rendered site changes (posts, pages, `_layouts`, `_includes`, `assets/**`,
  `_data`, `_plugins/**`, `_config.yml`) must be checked in a browser via a
  Jekyll server on a free port; share the deepest affected URL. Non-rendered
  changes (`AGENTS.md`, `readme.md`, `spec/**`, `.agents/skills/**`,
  `.github/**`, `Rakefile`, `Gemfile*`, `package*.json`) need no preview — say
  why in one line. See `jekyll-build-verify` for the server workflow.
- Pico CSS is classless: style semantic HTML, not utility classes. Never
  override Pico components; rescope greedy selectors (bare `header`, `footer`,
  `main h1-h6`/`p`). Keep `spec/style_spec.rb` in sync with token/module changes.
- Run `bundle exec rubocop -A` before considering `_plugins/**/*.rb` changes
  done (not covered by specs/build); see `rubocop-plugins-cleanup`.
- Commit conventions: header ≤50 chars, plain text; put the full sentence in
  the body if it doesn't fit. Body wrapped at 72 chars, backtick code refs in
  the body only. Correct an earlier branch commit with
  `git commit --fixup=<sha>` and squash it into the original (see
  `rewrite-history`); make a new commit for new/separate content, even in the
  same file. Always sign with `git commit -S` (key `C3D5E883`).

## Before finishing

Verify inside the worktree (`rake spec`/`rake build`/`rake htmlproofer` etc. as
relevant), commit there once it passes, then run
`git fetch origin main && git rebase origin/main`. Include the preview URL if
the change affects rendered output.
