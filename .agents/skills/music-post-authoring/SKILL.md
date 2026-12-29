---
name: music-post-authoring
description: Use when adding, editing or reviewing a music post (track or album) under music/_posts — sourcing claims, Demozoo scener aliases, front matter, tags/formats and JSON-LD conventions.
---

# Music post authoring

## Sourcing

Never fabricate biographical or background prose. Trace every factual claim to
a source (SoundCloud description, Demozoo credit, `FILE_ID.DIZ`, scene.org
release note), paraphrase it and link it. If there is no source, keep the post
minimal and factual.

Fetching tips:

- `demozoo.org` blocks plain `curl` — use `webfetch`. Prefer its
  `/api/v1/productions/<id>/` JSON for structured credits, dates and files.
- `https://soundcloud.com/oembed?url=<track-url>&format=json` confirms a track
  exists without hitting the bot wall. For full descriptions, `webfetch` the
  track page and read `<meta itemprop="description">` in `<noscript>`.
- A release's `FILE_ID.DIZ` is usually inside the scene.org `.zip` linked from
  its Demozoo production page.

## Known scener aliases

Use the same Demozoo scener link for these aliases instead of creating a
duplicate link for another spelling:

| Aliases | Demozoo link |
| --- | --- |
| Miu = MAGNUS = MONOMAGNUS = Mono Magnus | `https://demozoo.org/sceners/4221/` |
| PAcMan = Waldemar Doppelzimmer = Modulo One = Anders (Schau) Knatten | `https://demozoo.org/sceners/4306/` |
| Puma = Fulgore | `https://demozoo.org/sceners/106369/` |

Only link a greeted/credited handle to a Demozoo scener page when confident;
leave ambiguous or generic handles as plain text.

## Front matter

- Layout and `categories` default from the post's directory (`_config.yml`);
  only set `layout:` explicitly when it must differ.
- URLs have no trailing slash (`permalink: /:categories/:title`). Link to
  `/license`, never `/license/`.
- Same-date posts are ordered by filename. When an album and its title track
  share a date, give the album `date: YYYY-MM-DD 01:00:00 +0000` so it sorts
  above the track.
- An album has an `album` key with **no** nested `slug` key (`AlbumEntry.for?`);
  a track's `album` instead points at its parent via `slug` (plus `position`).
  Keep this shape or genre/format/JSON-LD logic misclassifies the post.
- A track with `album.slug` has no `media.cover` of its own; it inherits the
  album's cover at render time.
- `media.isrc` (string) emits `isrcCode`; `media.upc` (quoted string) emits an
  identifier `PropertyValue` with `propertyID: "UPC"` on an album or a
  single-track release with no album page. Only set values sourced from a real
  release; never fabricate one. See `music-metadata-verification` for ISRC
  verification and Tidal/Deezer lookups.
- If you introduce a new non-string front-matter type, update every
  `YAML.safe_load` call site (`grep -rn 'YAML.safe_load' .`) with
  `permitted_classes: [Date, Time, Symbol], aliases: true`.

## Tags, formats and JSON-LD

- Tags must be lowercase-hyphenated (`tags: [house, dance]`) and synthesize
  `/music/genres/<tag>/` pages. `media.format` synthesizes
  `/music/formats/<format>/`, and every template display of `media.format`
  must link to `/music/formats/{{ format | downcase }}/`.
- A physical page at a genre/format URL (e.g. `music/genres/chip/index.md`)
  always wins over the synthesized page.
- Build JSON-LD from a Ruby `Hash` + `to_json`, never by assembling Liquid
  strings. Use `doc.data['slug']`, not `doc.slug`; Liquid Drops support `[]`,
  not `Hash#dig`.

## Verify

Run the relevant specs/build from `jekyll-build-verify`, then preview the post
on a free port and share the rendered URL; a passing spec run is not a
substitute for a link.
