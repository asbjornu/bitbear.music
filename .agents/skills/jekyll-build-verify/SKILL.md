---
name: jekyll-build-verify
description: Use when building, testing or troubleshooting this Jekyll site — rake build/spec/htmlproofer/clean, previewing a rendered-output change on a free port, or diagnosing a stale _site page.
---

# Jekyll build & verify

Run commands from the repo worktree with the environment from AGENTS.md.

## Build and test commands

- `bundle exec rake build` — builds `_site/` like CI and runs HTML Tidy
  (`prettify`). Requires `tidy` on PATH (`brew install tidy-html5`).
- `bundle exec rake spec` — RSpec suite; rebuilds `_site` via
  `Jekyll::Commands::Build.process` and **skips** `prettify`.
- `bundle exec rake htmlproofer` — checks built `_site` for broken links,
  images and scripts.
- `bundle exec rake clean` — removes `_site/`.
- `npm run lint:markdown` / `npm run lint:scss` — CI markdown and SCSS checks.
- `bundle exec rubocop -A` for `_plugins/**/*.rb` changes (not covered by specs
  or build); see `rubocop-plugins-cleanup`.

## Preview server

Rendered-output changes must be checked in a browser (see AGENTS.md). Serve
the worktree on an OS-assigned free port:

```sh
PORT=$(ruby -rsocket -e 's = TCPServer.new("127.0.0.1", 0); puts s.addr[1]; s.close')
bundle exec jekyll serve --host 127.0.0.1 --port "$PORT"
```

- Run in the background after verification commands: the server owns `_site`
  and a concurrent build causes stale or mixed output. Jekyll rebuilds on save.
- Report the deepest URL showing the change, e.g.
  `http://127.0.0.1:51234/music/2024/01/05/some-track/`. Leave the server
  running; restart on a fresh port if it dies and share the new URL.
- Always pass `--port`; never use the default `4000`, kill or reuse a server
  you did not start. Find existing servers with `pgrep -fl "jekyll serve"` or
  `lsof -nP -iTCP -sTCP:LISTEN | grep ruby`.

## Stale or wrong `_site`

1. Check for a stray background `jekyll serve` racing your build
   (`pgrep -fl "jekyll serve"`); stop only a server you started.
2. Clear the cache with `rm -rf .jekyll-cache _site` and rebuild.
