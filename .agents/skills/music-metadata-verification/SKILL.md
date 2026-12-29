---
name: music-metadata-verification
description: Use when verifying or auditing recorded song metadata on music posts — checking front-matter `media.isrc`, title and length against the Tidal/Deezer catalogues, or when an ISRC looks suspect.
---

# Music metadata verification

An ISRC has no check digit; a 12-character code is correct only if the
registrant assigned it to that recording. The checker validates shape and
cross-checks the streaming catalogue — a wrong ISRC silently emits a bogus
`isrcCode` in JSON-LD and breaks `spec/json_ld_spec.rb`.

## Run the checker

From the repo root with the environment from AGENTS.md:

```sh
ruby .agents/skills/music-metadata-verification/verify_music_metadata.rb
```

It checks every post with `media.isrc`, exits non-zero on hard failures, and
prints a summary (`checked=… failures=… warnings=…`):

- `ok` — ISRC confirmed by Tidal.
- `FAIL` — invalid ISRC shape or mismatch with the catalogue; fix front matter.
- `WARN` — cosmetic title/length difference or no Tidal link to confirm
  against; inspect, don't automatically "fix" the post title.

`verify_music_metadata.rb` is the audit; `streaming_catalog.rb` handles
catalogue access/parsing. Keep both.

## Sources

- **Tidal (primary):** page JSON-LD at `https://tidal.com/track/<id>` carries
  `isrcCode`, `name` and `duration`. Every distributed track links its Tidal
  page. Spot-check:
  `curl -s -A "Mozilla/5.0" https://tidal.com/track/<id> | grep -o '"isrcCode":"[^"]*"'`
- **Deezer (secondary):** `https://api.deezer.com/track/isrc:<ISRC>` — a miss
  (`{"error": …}`) is expected for releases Deezer doesn't carry, not a failure.
- Not useful here: iTunes lookup (no `isrc`), MusicBrainz (no coverage),
  Odesli/song.link (resolves nothing), Apple Music (no public ISRC field).

## Adding or editing a track

1. Source the ISRC from a real release (Deezer track API or Tidal JSON-LD);
   never fabricate one. Add the Tidal track link to `links:` so it can be
   confirmed later.
2. Run the checker; investigate every `FAIL` before committing.
3. For a new post, add it to the `expected` map in `spec/json_ld_spec.rb`,
   then run `rake spec`.

## Pitfalls

- Title WARNs are usually representation differences, e.g.
  `"Modulo One - The Touch (Bitbear Remix)"` vs the catalogue's
  `"The Touch (feat. Bitbear) (Bitbear Remix)"`. Confirm they are the same
  recording; don't rewrite the post title to match.
- Length WARNs are `m:ss` vs ISO-8601 rounding; one second of drift is tolerated.
- Missing Tidal link means no confirmation is possible — add the link.

## Scope

The checker validates ISRC (hard) plus title/duration (soft). Extend
`verify_*` methods for other Tidal JSON-LD fields (`byArtist`, `inAlbum`,
release date on album pages), keeping ISRC mismatches as hard failures.
