# Library Publishing

## Test

```bash
npm test
npm run e2e
npm run docs2:check
```

```bash
npx nx serve docs2
```

- Check `/` and `/__check__/`.
- Click through the adapter docs.

## Version

Dry run:

```bash
npm run release:version -- patch --dry-run
```

```bash
npm run release:version -- minor --dry-run
```

```bash
npm run release:version -- major --dry-run
```

Real:

```bash
npm run release:version -- patch
```

```bash
npm run release:version -- minor
```

```bash
npm run release:version -- major
```

The version script verifies that all package versions agree and updates exact internal peer-dependency pins.

```bash
git diff
```

## Build

```bash
npm run release:build
```

If the build reports a `../dist` reference, make sure every library used by an exported source type or value is represented by an exported import. An otherwise-unused import may be needed as a build hint.

## Pack

```bash
npm run release:pack
```

## Test from a local registry

If the version was already published locally, stop the registry and reset it:

```bash
npm run release:registry:reset
```

Open two terminal tabs, both at the StateAdapt repository root.
Terminal 1 runs the local registry. Leave it running while testing:

```bash
npm run release:registry
```

Terminal 2 creates credentials for that running registry and publishes the packages to it:

```bash
npm run release:registry:login
npm run release:publish:local
```

Example test applications (clone into a temporary directory or use a local checkout):

- Angular: `https://github.com/mfp22/2023-fidelity-workshop` — start `npm run backend`, then run `npm test` (Cypress e2e).

Add to the test application's `.npmrc`:

```ini
@state-adapt:registry=http://127.0.0.1:4873
```

Install all `@state-adapt/*` packages used by the test application in a single command (Verdaccio does not proxy `@state-adapt/*` upstream, so splitting runtime and dev installs can fail if older versions remain pinned):

Angular:

```bash
VERSION=$(npm view @state-adapt/core version --registry http://127.0.0.1:4873 --prefer-online) &&
npm install --save-exact --prefer-online \
  "@state-adapt/core@$VERSION" \
  "@state-adapt/rxjs@$VERSION" \
  "@state-adapt/angular@$VERSION" \
  "@state-adapt/angular-router@$VERSION" \
  "@state-adapt/spaghetti-core@$VERSION" \
  "@state-adapt/eslint-plugin-spaghetti@$VERSION"
```

React:

```bash
VERSION=$(npm view @state-adapt/core version --registry http://127.0.0.1:4873 --prefer-online) &&
npm install --save-exact --prefer-online \
  "@state-adapt/core@$VERSION" \
  "@state-adapt/rxjs@$VERSION" \
  "@state-adapt/react@$VERSION" \
  "@state-adapt/spaghetti-core@$VERSION" \
  "@state-adapt/eslint-plugin-spaghetti@$VERSION"
```

- Test the application (for `2023-fidelity-workshop`: run `npm run backend` in one terminal and `npm test` in another).
- Remove the `@state-adapt:registry` line from `.npmrc` (or delete the temporary clone) and stop the local registry when finished.

## Commit and tag

```bash
npm run release:commit
```

## Publish

Dry run:

```bash
npm run release:publish -- --dry-run
```

Log in:

```bash
npm login
```

For past major versions:

```bash
npm run release:publish -- --tag legacy
```

New:

```bash
npm run release:publish
```

If publish fails partway through, run the same command again—packages already on the registry are verified byte-for-byte and skipped.
If one was published from a different build, it stops and tells you to bump the version, so don't rebuild between attempts.

```bash
VERSION=$(node -p "require('./libs/core/package.json').version")
git push origin HEAD
git push origin "v$VERSION"
```

## Verify from npm

After publishing to npm, verify the published packages in the example application(s) (such as `https://github.com/mfp22/2023-fidelity-workshop`):

- Ensure `.npmrc` does not point `@state-adapt` at the local registry (`127.0.0.1:4873`).
- Install the newly published version from `https://registry.npmjs.org`:

```bash
VERSION=$(npm view @state-adapt/core version --registry https://registry.npmjs.org --prefer-online) &&
npm install --save-exact --prefer-online --registry https://registry.npmjs.org \
  "@state-adapt/core@$VERSION" \
  "@state-adapt/rxjs@$VERSION" \
  "@state-adapt/angular@$VERSION" \
  "@state-adapt/angular-router@$VERSION" \
  "@state-adapt/spaghetti-core@$VERSION" \
  "@state-adapt/eslint-plugin-spaghetti@$VERSION"
```

- Run the end-to-end tests again (for `2023-fidelity-workshop`: `npm run backend` and `npm test`).

Publish the matching documentation using [docs-publishing.md](./docs-publishing.md).
