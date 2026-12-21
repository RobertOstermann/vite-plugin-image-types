---
name: update-packages
description: >-
  Update vite-plugin-image-types' npm dependencies and devDependencies. Finds
  outdated packages, bumps them to their latest versions (keeping each
  package's exact or caret pin, @types/node on the .nvmrc Node, and nothing
  blocked by a peer range), runs npm audit fix, makes the code changes the new
  versions need (breaking APIs, lint autofixes), verifies with ts:check, lint,
  test, and build, and stages the result without committing. Use when asked to
  update, upgrade, bump, or refresh packages or dependencies, fix npm audit
  vulnerabilities, or check what's outdated, even if the user just says "deps"
  or "package updates".
argument-hint: "[optional: specific packages, 'deps'/'dev' for one section, or 'patch'/'minor' to skip majors]"
---

# Update packages

Bring `package.json` up to date, leave the plugin working on the new versions, and stage the result for the user to review and commit.

The user commits. Stage the changes; don't commit, push, publish, or open a PR, and don't bump `version` in `package.json` (that's `npm version`, the user's release step in the README).

`package-lock.json` is in `.gitignore`. Keep it in sync by installing normally, but it's never staged.

This package is a library, so the two sections matter differently:

- **`dependencies`** (`chokidar`, `image-size`, `zod`) ship to everyone who installs the plugin. A change here is a change users get, so it goes in the CHANGELOG (step 7), and a major needs a closer look (step 3).
- **`devDependencies`** only build, lint, and test the plugin. `vite`, `eslint`, and `prettier` here are the versions the tests run against; the ranges users get come from `peerDependencies` (`vite >=5`, `eslint >=9`, `prettier >=3`). Don't change `peerDependencies` in an update unless the code now needs a newer peer (say so in the summary; raising a peer floor is a breaking change for users).

## What never gets updated

Nothing is held right now. To hold a package, add it to `HELD` in `scripts/outdated.mts` and to this section with the reason. If the user asks to move a held package, do it as its own step and treat it as a major.

Peer ranges hold back other packages too. A new version can't be installed when its own peer range excludes something that stays installed (an ESLint plugin that needs a newer eslint, `typescript-eslint` that needs an older `typescript`). It also can't be installed when a package that stays put lists it as a peer with a range the new version falls outside. Leave it on its current version and list it in the summary as blocked, with the peer range and who sets it. Don't use `--force` or `--legacy-peer-deps` to get around a peer conflict, because they install a combination nobody has tested.

`@types/node` follows the Node version in `.nvmrc`, not the newest Node: the newest release on the same major whose minor is no higher than `.nvmrc`'s, so the types never describe APIs the pinned Node lacks. Not every Node minor gets a types release, so it can sit on an older minor. When `.nvmrc` moves back, or `@types/node` was installed ahead of it, the script shows a `downgrade`; install it like any other update.

## 1. Check the starting point

1. `git status --short`. If there are uncommitted changes, note which files they touch so you can leave them out when staging, and tell the user at the end that they weren't staged. Don't stash or discard them. If `package.json` is already dirty (staged or not), ask the user before going on: their change and yours would end up in the same file.
2. `node --version` should match `.nvmrc`. If it doesn't, tell the user and ask whether to go on or switch first (`nvm use`), since the checks would run on a different Node than the project pins.
3. If the user named specific packages, one section, or asked for patch/minor only, narrow everything below to that.

## 2. List what's outdated

Run the bundled script (it finds the repo root from its own location, so any folder works):

```sh
node .claude/skills/update-packages/scripts/outdated.mts
```

It looks up each package's `latest` dist-tag one at a time with `npm view`, so one failed lookup is reported instead of failing the whole list. For each outdated package it prints its section, its pin (`exact`, `^` or `~`, as `package.json` writes it), the current version, the target, the bump (patch/minor/major, counting a `0.x` minor as major), and a note. The note is `held` for held packages, a lookup failure, or the peer conflicts that block the target, checked against what the whole update would leave installed (so packages updated together don't flag each other):

- `needs <peer> <range>`: the target's own peer range excludes what will be installed.
- `<owner>@<version> wants <range>`: a direct dependency that stays put lists this package as a peer, and the target falls outside its range.

The script reads `<owner>` peers from `package-lock.json` for direct dependencies only, so a transitive package's peer conflict shows up first as an `ERESOLVE` warning from `npm install` (step 4). Pass `--json` for machine-readable output.

## 3. Plan the updates

Sort the list into batches and show the plan to the user before installing anything that takes real work:

- **Patch and minor:** one batch. These rarely break anything.
- **Majors:** one at a time (or one family at a time, below), each with its own install and check, so a failure points at one package.
- **Blocked or held:** not installed. They go in the summary with the reason.

Update **families together**, at matching versions, because their packages are released and tested as a set:

- `typescript`, `typescript-eslint` (check `typescript-eslint`'s `typescript` peer range before moving `typescript` a major or minor)
- `eslint`, `@eslint/js` (released in step, so keep them on the same version), `@ostermann/eslint-config` and the plugins it lists as peers (`eslint-plugin-*`, `eslint-import-resolver-typescript`, `eslint-config-prettier`, `typescript-eslint`); on a new eslint major, check every plugin's `eslint` peer range first, `@ostermann/eslint-config` included
- `prettier`, `@ostermann/prettier-config`, its plugins (`prettier-plugin-ignored`, `prettier-plugin-packagejson`), `eslint-plugin-prettier`, `eslint-config-prettier`
- `vite`, `vitest` (check vitest's `vite` peer range) and `smartbundle` (it has a `vitest` peer)

For each major, read what changed before installing: the package's changelog, GitHub release notes (`gh release list -R <owner>/<repo>`, `gh release view <tag> -R <owner>/<repo>`), or migration guide. Note the breaking changes that touch this repo, then `grep` for the affected APIs in `src/`, `tests/`, `eslint.config.js`, `prettier.config.js`, and `tsconfig.json`. If a major needs a large or risky migration, don't do it silently. Ask the user whether to include it, or leave it out and list it as deferred, with what it would take.

Be most careful with:

- **Majors in `dependencies`.** Check the new version's `engines` (`npm view <name>@<version> engines`) and module format. A dependency that drops a Node version or goes ESM-only narrows what the plugin supports, even if every check here passes; say so in the summary and in the CHANGELOG line.
- **`chokidar`.** The `watchMode: "chokidar"` and `"hybrid"` options run on it; watcher behavior changes (events, globbing, ignore options) don't fail the build.
- **`vite`.** The plugin has to keep working on every Vite in its `vite >=5` peer range, not only the one installed. If the new Vite changes a plugin hook or type the plugin uses, the code must still work on older Vites, or the peer floor has to move (ask the user).

Install only stable versions (npm's `latest` dist-tag). Never move to a prerelease (`-beta`, `-rc`, `-next`) unless the user asks.

## 4. Install

```sh
npm install --save-exact <name>@<version> ...   # packages the script shows as `exact`
npm install <name>@<version> ...                # packages pinned with `^`
```

Keep each package's current pin: npm writes `^` by default, so exact pins need `--save-exact`, and the two kinds go in separate installs (`~` pins: `npm install --save-prefix=~ ...`). npm keeps each package in its current section. After each install, check that `package.json` kept every pin style and section, and that nothing held moved.

If an install fails on a peer conflict, or prints `ERESOLVE overriding peer dependency` / `Could not resolve dependency` warnings, read which package wants what. Warnings that name a package the same install is replacing (the old version's own dependencies) go away with it, so ignore those. For any other conflict, drop the package that caused it (and list it as blocked) or add its family partner to the same install. For a major, `npm install <name>@<version> --dry-run` shows these warnings without touching anything. Don't reach for `--force`.

## 5. Audit

```sh
npm audit fix
npm audit
```

Plain `npm audit fix` only, never `--force`, which can install breaking majors on its own. For each remaining advisory, say in the summary which package it's in, whether it's direct or transitive, whether it ships to users (under a `dependencies` package) or is dev-only, and what would fix it (a major you deferred, an upstream release that doesn't exist yet). Don't add an `overrides` entry unless the user agrees to it, because it forces a version the parent package wasn't tested with.

## 6. Make the code changes

Run the checks and fix what they find:

```sh
npm run ts:check
npm run format     # eslint --fix; new plugin rules and Prettier changes often autofix
npm run lint
npm test
npm run build      # smartbundle into dist/; catches packaging problems tsc can't
```

Fix failures in the code, following the repo's conventions, rather than suppressing them. Don't add `// @ts-expect-error`, `eslint-disable`, or `as any` to get a new version through, and don't pin a package back to dodge a fix you could make. If a failure can't be fixed properly, revert that one package to its old version, record why in the summary, and keep the rest.

Also check for these, depending on what changed:

- **Lint coverage:** `npm run lint` lints the whole repo except `scripts/` (ignored by `@ostermann/eslint-config`), including `package.json`. After an eslint or plugin major, `npm run ts:check` still covers `scripts/`.
- **New lint rules from a plugin update:** if `npm run format` changed many files in one mechanical way, mention it in the summary so the reviewer knows the diff is mostly autofix. If a new rule flags a lot of code the repo's style treats as fine, ask before turning it off in `eslint.config.js`.
- **Build output:** after a `smartbundle`, `typescript`, or `dependencies` update, look at `dist/package.json` and check that `dependencies`, `peerDependencies`, and the exports still look right, since that's what `npm publish` ships.
- **Documented versions:** if the README names a version an update made wrong (a Vite or Node version, an option's behavior), update it.

Before you finish, look for stray `console.*` calls you added while debugging.

## 7. CHANGELOG

If anything in `dependencies` changed, it belongs in `CHANGELOG.md`. Check whether the top entry is already released (`npm view vite-plugin-image-types version`):

- Top entry not published yet: add a line to it, e.g. `- Update chokidar to 6 (requires Node 20.19+)`.
- Top entry already published: don't add a new version heading yourself; put the proposed line in the summary for the user to add with the next version.

devDependency-only updates don't need a CHANGELOG line.

## 8. Stage

Stage only what this update changed: `package.json`, the code and config fixes, and doc or CHANGELOG updates. Use explicit paths (`git add <file> ...`), not `git add -A`, so files that were already dirty before you started stay unstaged. Don't stage `package-lock.json` (ignored) or `dist/`. Then show `git diff --cached --stat`.

Don't commit.

## 9. Report

End with a summary the user can paste into a commit message or PR, in this shape:

```markdown
## Updated

| Package            | Section | From   | To      | Notes                                       |
| ------------------ | ------- | ------ | ------- | ------------------------------------------- |
| zod                | dep     | 4.3.6  | 4.6.7   |                                             |
| eslint (+ plugins) | dev     | 9.32.0 | 10.17.0 | Major: <what broke and which files changed> |

## Not updated

| Package    | Latest | Why                                                       |
| ---------- | ------ | --------------------------------------------------------- |
| typescript | 7.1.2  | Blocked: typescript-eslint 8.77.0 needs typescript <6.1.0 |
| vitest     | 5.1.2  | Deferred: <what it would take>                            |

## Audit

`npm audit fix` resolved N advisories. Remaining: … (or "none").

## Code changes

- What changed for which package, and why.

## Shipped to users

- Changes to `dependencies` or `peerDependencies`, new Node floors from dependency `engines`, and the CHANGELOG line (added, or proposed). "None" if only devDependencies moved.

## Checks

ts:check ✅ lint ✅ test ✅ build ✅ (with output for any failure)
```

Report results faithfully: if a check fails and you couldn't fix it, show the error and say what's left. List the pre-existing changes you left unstaged, if any.
