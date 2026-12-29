---
name: rubocop-plugins-cleanup
description: Use when running or fixing bundle exec rubocop -A violations in _plugins/**/*.rb — house rules for Lint/MissingSuper on in-memory Jekyll::Page subclasses and Metrics/* violations without raising limits in .rubocop.yml.
---

# Rubocop cleanup for `_plugins`

Run `bundle exec rubocop -A` before considering any `_plugins/**/*.rb` change
done — `rake spec` and `rake build` pass even with Rubocop violations.

## Lint/MissingSuper on in-memory pages

In-memory `Jekyll::Page` subclasses with no backing file (e.g. `TagPage`,
`FormatPage`) skip calling `super` in `initialize` because
`Jekyll::Page#initialize` expects to read a real file. Disable the cop locally
with a reason instead of fabricating a file path:

```ruby
class TagPage < Jekyll::Page
  # No backing file to read; this page is generated in memory.
  # rubocop:disable-next Lint/MissingSuper
  def initialize(site, tag)
    ...
  end
end
```

## Metrics/* violations

Fix `Metrics/*` violations (`MethodLength`, `ClassLength`, `ModuleLength`,
`AbcSize`, etc.) by refactoring, not by raising limits in `.rubocop.yml`:

- Extract private helper methods for distinct steps in long methods.
- Replace long `case`/`if` chains with data-driven lookup tables where branches
  are just data.
- Split an oversized module into focused files under its own directory (e.g.
  `lib/foo/bar.rb`, `lib/foo/baz.rb` under `Foo`) rather than raising
  `Metrics/ModuleLength`.

Touch `.rubocop.yml` limits only as an absolute last resort, never first.
