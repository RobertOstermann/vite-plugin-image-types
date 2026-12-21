# Change Log

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](http://keepachangelog.com/)
and this project adheres to [Semantic Versioning](http://semver.org/).

## [1.6.0] - 2026-12-21

- `eslintFormat` and `prettierFormat` use the project's own `eslint` and
  `prettier` (now optional peer dependencies), so they read its config
  instead of failing on rules a bundled ESLint doesn't know
- Log warnings and errors during `vite build` too, not only on the dev server
- Escape file names in the generated file, so names with quotes no longer
  produce invalid TypeScript (strings are now double-quoted)
- Always write `aspectRatio` as `"width / height"`, matching the fallback
- Sort image paths so the output is the same on every filesystem
- Match `excludeDirs` by exact directory name instead of as a regular expression
- Only write the output file, and reload the dev server, when the types change
- Do nothing when Vite has no public directory (`publicDir: false`), and stop
  treating sibling folders such as `img-old` as part of `imageDir: "img"`
- Log errors while writing the output file instead of crashing the dev server
- Show which option is invalid, and which directory couldn't be read
- Allow newer minor versions of `zod` and `image-size`
- Regenerate types when an image is deleted in `watchMode: "vite"`, which
  only noticed added and changed images before
- Update `image-size` to 2.4.0 and `zod` to 4.6.7, which fix high-severity
  denial-of-service advisories. `image-size` 2.2+ requires Node 22 or later
- Update `chokidar` to 6 (still Node 20.19+), which rewrites its watcher; used
  by `watchMode: "chokidar"` and `"hybrid"`

## [1.5.5] - 2026-03-13

- Include error message

## [1.5.4] - 2026-03-13

- Allow Vite 8

## [1.5.3] - 2026-03-12

- Attempt to fix Windows issues

## [1.5.2] - 2026-03-03

- Fix bugs

## [1.5.1] - 2026-03-03

- Fix bugs

## [1.5.0] - 2026-03-03

- Normalize paths on Windows computer

## [1.4.0] - 2025-08-03

- Update spacing in `aspectRatio`

## [1.3.0] - 2025-08-03

- Fix incorrect package imports

## [1.2.0] - 2025-08-03

- Fix incorrect package imports

## [1.1.0] - 2025-08-03

- Fix incorrect publish setup

## [1.0.0] - 2025-08-03

- Initial Release
