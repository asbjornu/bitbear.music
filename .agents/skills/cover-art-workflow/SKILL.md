---
name: cover-art-workflow
description: Use when adding, generating or troubleshooting cover art for a music post — covers-master/ sources, rake covers:2x, the @2x pairing enforced by spec/cover_spec.rb, or auto-generation in lib/cover_art_generator.rb.
---

# Cover art workflow

## Rules

- Final covers live in `assets/images/covers/<slug>.jpg` (1080×1080) with an
  `@2x` twin `<slug>@2x.jpg` (2160×2160). `spec/cover_spec.rb` enforces the
  pairing and that front-matter `cover:` references exist.
- A track with `album.slug` has no cover of its own; it inherits the album's
  `media.cover` at render time. Do not add a redundant `media.cover`.

## Generate the @2x twin from a master

Git-ignored masters live in `covers-master/` (basename matching the cover slug,
any common extension):

```sh
rake covers:2x
```

Scans `assets/images/covers/*.jpg` (skipping existing `@2x.jpg`), finds the
matching master in `covers-master/`, and generates the 2160×2160 twin with
`sips`. Skips covers with no master and twins already newer than their master.

## Auto-generation fallback

If a post needs its own cover (standalone track or album; tracks with
`album.slug` are skipped) and has no `media.cover`/files, the build
auto-generates 1080² + `@2x` via `lib/cover_art_generator.rb` (same as
`rake covers:generate`). Idempotent; requires `rsvg-convert` and `magick` on
PATH. If either is missing it logs a warning and skips generation rather than
failing the build — check the binaries before assuming a bug.

## Add a cover manually

1. Put the source image in `covers-master/` (basename = post slug).
2. Create the 1080² base JPEG at `assets/images/covers/<slug>.jpg`.
3. Run `rake covers:2x`.
4. Run `bundle exec rspec spec/cover_spec.rb`.
5. Preview the post on a free port (see `jekyll-build-verify`).
