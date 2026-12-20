# Configuring Loupe

Loupe works without any configuration. Options let you name the report, add your own error categories, declare dimensions from tags and annotations, and choose presentation defaults. No option ever requires a change to your tests.

```ts
// loupe.config.ts, next to playwright.config.ts
import { defineConfig } from '@qartisan/playwright-loupe';

export default defineConfig({
  outputFolder: 'loupe-report',
  title: 'My suite',
  environment: 'preview',

  categories: {
    mode: 'extend',
    rules: [
      { name: 'Infra', match: [/ECONNRESET/, /ECONNREFUSED/], color: 'gold' },
      { name: 'Auth', match: /session-token/, on: 'message' },
    ],
    uncategorized: 'Uncategorized',
  },

  dimensions: {
    auto: true,
    definitions: [
      { name: 'Layer', from: 'tag', prefix: 'layer', values: ['api', 'ui', 'e2e'] },
      { name: 'Bug', from: 'annotation', type: 'bug' },
      { name: 'Owner', from: 'annotation', type: 'owner' },
    ],
  },

  screenshots: { defaultView: 'slider' },
  theme: 'system',
  aiPrompt: { includeStack: true },
});
```

```ts
// playwright.config.ts
export default defineConfig({
  reporter: [['list'], ['@qartisan/playwright-loupe']],
});
```

## Where options come from

Four layers, each one overriding the previous:

**defaults < config file < inline reporter options < environment variables**

- **Config file**: `loupe.config.ts` (see [Lookup](#lookup)).
- **Inline options**: the second element of the reporter entry, `['@qartisan/playwright-loupe', { title: 'Nightly' }]`. They accept every option of the config file, plus `configFile`.
- **Environment variables**: see [Environment variables](#environment-variables).

Merging is done key by key for nested objects (`categories`, `dimensions`, `screenshots`, `aiPrompt`, `redact`, `git`, `history`): inline `{ categories: { mode: 'replace' } }` keeps the rules of the config file. **Arrays replace**: inline `categories.rules` replaces the rules of the config file entirely, it does not add to them. One exception: `LOUPE_REDACT_ENV` **adds** names to `redact.env`, so the environment can extend redaction but never reduce or disable it; only the config file and inline options can. An option set to `undefined` is ignored, so `title: process.env.SUITE_TITLE` falls back to the lower layer when the variable is unset.

## Options

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `outputFolder` | `string` | `'loupe-report'` | Report folder, relative to the Playwright config file's directory. |
| `title` | `string` | `'Loupe report'` | Report title. [Renderer setting](#renderer-settings). |
| `environment` | `string` | none | Written to `run.environment.name`. `LOUPE_ENV` overrides it. |
| `categories.mode` | `'extend' \| 'replace'` | `'extend'` | See [Error categories](#error-categories). |
| `categories.rules` | `CategoryRule[]` | `[]` | Your rules, evaluated in order. |
| `categories.uncategorized` | `string` | `'Uncategorized'` | Name of the bucket for errors no rule matches. |
| `dimensions.auto` | `boolean` | `true` | Keep the automatic dimensions built from prefixed tags. |
| `dimensions.definitions` | `Dimension[]` | `[]` | See [Dimensions](#dimensions). |
| `screenshots.defaultView` | `'side-by-side' \| 'slider' \| 'overlay' \| 'diff'` | `'side-by-side'` | Default view of screenshot comparisons. [Renderer setting](#renderer-settings). |
| `theme` | `'system' \| 'light' \| 'dark'` | `'system'` | Default theme. The viewer can switch it; their choice is remembered in the browser. [Renderer setting](#renderer-settings). |
| `aiPrompt.includeStack` | `boolean` | `true` | Include each error's stack trace in the AI prompt the test detail copies to the clipboard: its frame lines, from the first one, left out when the only frame is the error location. Turn it off when stacks are long. [Renderer setting](#renderer-settings). |
| `redact.patterns` | `(string \| RegExp)[]` | `[]` | Secret-looking names, added to the defaults. See [Secret redaction](#secret-redaction). |
| `redact.mode` | `'extend' \| 'replace'` | `'extend'` | `replace`: only `redact.patterns`; `[]` turns name-based redaction off. |
| `redact.env` | `string[]` | `[]` | Names of environment variables whose values are redacted everywhere. `LOUPE_REDACT_ENV` adds to it. |
| `traceViewer` | `'off' \| 'bundled'` | `'off'` | `bundled` copies the Trace Viewer of your Playwright (1.61 or later) into `trace-viewer/` in the report folder, when the run has at least one trace. `LOUPE_TRACE_VIEWER` overrides it. See [Trace viewer](#trace-viewer). |
| `git.local` | `boolean` | `true` | Read commit, branch and remote from the local repository when Playwright's metadata and the CI variables do not give them, and whether the tree had uncommitted changes. `LOUPE_GIT_LOCAL` overrides it. See [Git information](#git-information). |
| `history` | `boolean \| object` | on | Run history. `false` turns it off. See [History](#history). |
| `history.enabled` | `boolean` | `true` | `LOUPE_HISTORY` overrides it. |
| `history.dir` | `string` | `'loupe-history'` | History folder, relative to the Playwright config file's directory. Never inside `outputFolder`, nor containing it. `LOUPE_HISTORY_DIR` overrides it. |
| `history.stream.key` | `('environment' \| 'origin' \| 'branch')[]` | `['environment', 'origin']` | What makes a stream: runs are compared, and `maxRuns` counted, within one. |
| `history.retention.maxRuns` | positive integer | `200` | Runs kept per stream. |
| `history.retention.maxAgeDays` | positive integer | `90` | Age in days after which a run is removed, in every stream. |
| `history.include` | `'full' \| 'all'` | `'full'` | `full`: runs of another test selection, runs never compared, excluded and IDE runs are left out of run-level statistics. `all`: they count. |
| `history.notes` | `string \| false` | `'loupe.notes.json'` | The [notes file](history.md#notes-and-exclusions), relative to the Playwright config file's directory. `false` ignores it. No environment variable. |
| `configFile` | `string` | none | **Inline options only.** Config file to load instead of the default lookup, relative to the Playwright config file's directory. |

### Error categories

Every error (test errors, step errors and [run errors](schema/v2.md#runerror)) gets the category of the first rule that matches it. Errors no rule matches go to the uncategorized bucket, which stays visible so that a missing rule shows up.

```ts
categories: {
  mode: 'extend',
  rules: [
    { name: 'Infra', match: [/ECONNRESET/, /ECONNREFUSED/], color: 'gold' },
    { name: 'Auth', match: /session-token/, on: 'message' },
    { name: 'Checkout', match: /^pay/m, on: 'step' },
  ],
}
```

| Rule field | Type | Default | Description |
| --- | --- | --- | --- |
| `name` | `string` | required | Category name. Several rules may use the same name. |
| `match` | `RegExp \| RegExp[]` | required | The rule matches when any pattern matches. The `g` and `y` flags are ignored (they make `RegExp.test` stateful). |
| `on` | `'message' \| 'stack' \| 'step' \| 'all'` | `'all'` | What the patterns are tested against. |
| `color` | palette name or `#rrggbb` | a free palette color | Color of the category's badges and charts: a [palette](#category-palette) name such as `'teal'`, or any `#rrggbb` color. |

**`on` targets.** Each target is tested separately:

- `message`: the error message, ANSI codes stripped. For run errors, without the `(<tags>) ` prefix `merge-reports` adds for a shard config with a `tag` (the same applies to `stack`), so a rule anchored with `^` matches a merged run error too. See [merge-reports](schema/v2.md#merge-reports).
- `stack`: the stack trace.
- `step`: the titles of the failing steps, outermost first, **one per line**: for an `expect` failing inside `test.step('pay')`, the text is `pay\nExpect "toHaveText"`. Use `m` to anchor a pattern on one title (`/^pay$/m`). Errors outside any step, and run errors, have no step text: a `step` rule never matches them.
- `all`: any of the three.

Targets hold the original text, after [secret redaction](#secret-redaction) but before Loupe [rewrites paths](schema/v2.md#paths-in-text): stack frames hold absolute paths (`/home/ci/shop/tests/cart.spec.ts`) where the report shows relative ones (`cart.spec.ts`). A path copied from the report still matches without an anchor (`/helpers\/api\.ts/`); anchored on the relative form (`/^tests\//`) or written with the `../` of the report, it does not.

**Modes.**

- `extend` (default): your rules run **before** the built-in rules (locator not found, rate limited, server error, network, assertion, timeout; see [schema docs](schema/v2.md#error-categories)), so they win when both match.
- `replace`: the built-in rules are dropped; only your rules apply.

**Colors.** Built-in categories always keep their palette color (see [schema docs](schema/v2.md#error-categories)). A rule without `color` takes a palette color that no other category **of the report** uses: rules without a color are served in config rule order, each taking the first free color in palette order (the order of the table below, gold last). So the same config with the same categories present always gives the same colors; a color only changes when the set of categories in the report changes (a built-in category that does not appear leaves its color free). The palette has eight colors: when a report shows more categories, colors repeat in palette order. Set `color` for a color that never changes. When several rules share a name, the first explicit `color` wins. In `extend` mode, a rule named like a built-in category (for example `Network`) adds patterns to it, and its `color` recolors it.

#### Category palette

| Name | Reference color | Built-in category |
| --- | --- | --- |
| `blue` | `#466cc8` | Assertion |
| `cyan` | `#0a7da1` | Network |
| `teal` | `#04837c` | Rate limited |
| `violet` | `#8656b7` | Ambiguous locator |
| `magenta` | `#ad4681` | Locator not found |
| `orange` | `#ab5803` | Server error |
| `brown` | `#745f43` | Timeout |
| `gold` | `#b9a542` | — (never built in, given last) |

The uncategorized bucket uses a neutral grey (`#6b6b6b`), not available by name. The palette has no red or green, so a category never reads as a failed or passed test. The report stores the reference color; the HTML report shows each palette color with hand-tuned light and dark shades. A `#rrggbb` color gets shades derived from it, lightened or darkened until text and borders meet WCAG contrast (4.5:1 for text, 3:1 for borders) in both themes, so any color stays readable. An unknown palette name is a config error that lists the valid names.

`categories.uncategorized` must not be the name of a rule.

### Dimensions

A dimension is an analysis axis (layer, module, owner, bug...) built from tags and annotations. Each test gets its values in `tests[].dimensions`; definitions are listed in `dimensions`.

```ts
dimensions: {
  auto: true,
  definitions: [
    { name: 'Layer', from: 'tag', prefix: 'layer', values: ['api', 'ui', 'e2e'] },
    { name: 'Bug', from: 'annotation', type: 'bug' },
  ],
}
```

| Definition field | Type | Description |
| --- | --- | --- |
| `name` | `string` | Dimension name, unique. |
| `from` | `'tag' \| 'annotation'` | Source. |
| `prefix` | `string` | `from: 'tag'` only. Tag prefix without `@` and `:`: `layer` reads `@layer:api`. Unique among tag dimensions. |
| `type` | `string` | `from: 'annotation'` only. Annotation type; the annotation `description` is the value. Unique among annotation dimensions. |
| `values` | `string[]` | Optional. Expected values, recorded in the report so the renderer can show unknown values (typos) and tests missing a value. Loupe does not reject other values. |

- **Automatic dimensions.** With `auto: true`, every tag prefix not claimed by a definition gives a dimension named after the prefix (`@area:checkout` → `area`). `auto: false` keeps only your definitions.
- **Override.** A tag definition takes over the automatic dimension of its prefix: with `{ name: 'Layer', from: 'tag', prefix: 'layer' }`, tests get `Layer`, never `layer`. An automatic dimension whose name is used by a definition is dropped too.
- **Annotation values.** Tests with several annotations of the type get several values. Annotations declared on the test and those added at runtime (`testInfo.annotations.push`) count; an annotation without description gives no value.
- **Listing.** Definitions from the config are always listed in the report, in config order, even when no test uses them. Automatic dimensions follow, sorted by name, when at least one test uses them.
- **Tag hygiene.** The Suite health view flags, within a dimension, values outside `values` as unknown and values that differ only by case (`@layer:API` and `@layer:api`) as likely duplicates. Nothing is merged: Playwright tags are case-sensitive, so `API` and `api` are counted apart until the tests are fixed. Without `values`, unknown values cannot be told from expected ones; an automatic dimension needs a definition to declare them (`{ name: 'area', from: 'tag', prefix: 'area', values: [...] }`).

### Secret redaction

Reports are shared (CI artifacts, links), so Loupe removes secrets from `report.json`, and therefore from `index.html`, before writing them. Each secret is replaced with `[redacted]`. Redaction runs before [error signatures](schema/v2.md#error-signature) and [categories](#error-categories) are computed, so they never depend on a secret. Nothing in your tests changes.

```ts
redact: {
  // Added to the default names (mode: 'extend').
  patterns: ['recovery code', /^x-vercel-/i],
  // Variable names only, never values.
  env: ['E2E_PASSWORD', 'API_TOKEN'],
}
```

**Input steps (on by default).** The value typed by `fill`, `type`, `pressSequentially`, `keyboard.type` or `keyboard.insertText` is redacted in the step title when the target has a secret-looking name: `Fill "[redacted]"` with the subtitle `getByLabel('Password')`. Loupe looks at:

- the step subtitle (the locator), from Playwright 1.63; the locator (or the `locator.describe()` text) Playwright 1.53 to 1.62 write after the value, `Fill "[redacted]" getByLabel('Password')`; the locator Playwright 1.52 writes in `type` and `pressSequentially` titles;
- otherwise, **the source line of the call**, read from disk, on every version. It catches `keyboard.*` (which never has a locator), `fill` on 1.52 (no locator in the step), and neutral locators when the code names the value: `await page.locator('#field-3').fill(password)`. A line that mentions a secret-looking name redacts its value even when the field is not secret; over-redaction is the safe side. When the source file cannot be read (`merge-reports` on a machine without the code), this fallback is skipped.

The same value is then redacted where Playwright repeats it in that attempt: the call log of a failing action (`- fill("[redacted]")`), `Expected` / `Received` lines of an assertion on the field, other step titles. A value shorter than 6 characters (a PIN) is only redacted in its quoted form there, so line numbers in stacks stay intact.

**HTTP headers (on by default).** Playwright prints request and response headers in the call log of a failing API call. The value of every header with a secret-looking name is redacted: `- cookie: [redacted]`, `- set-cookie: [redacted]`, `- authorization: [redacted]`, `- proxy-authorization: [redacted]`, `- x-api-key: [redacted]`. A bare `Authorization: Bearer …` line in an error message is redacted the same way.

**URL parameters (on by default).** Wherever a URL appears (navigation titles and subtitles, call logs, error messages, stdout), the value of every query or fragment parameter with a secret-looking name is redacted, keeping the name: `?token=[redacted]`, `&access_token=[redacted]`, `#access_token=[redacted]`, `?resetToken=[redacted]`. Only parameters after `?`, `&` or `#` count, so `token=abc` in prose is left alone. A secret in a parameter whose name does not look secret (`?sig=…`) needs a pattern (`redact.patterns: ['sig']`) or `redact.env`.

**Secret-looking names.** One list serves input steps (locators, source lines), header names and URL parameter names. Defaults: `/pass(?:word|wd|phrase)/i`, `pwd`, `passcode`, `secret`, `token`, `otp`, `totp`, `pin`, `api key`, `apikey`, `private key`, `credential`, `cookie`, `session`, `authorization`, `auth`, `bearer`, `jwt`, `csrf`, `xsrf`.

- A **string** matches whole words, case-insensitively. Words are split on anything but letters and digits and on camelCase boundaries, and a trailing `s` is allowed: `auth` matches `x-auth-token` and `authToken` but not `Author`; `pin` matches `PIN code` but not `spinner`; `credential` matches `credentials`. A string of several words matches consecutive words with any separator: `api key` matches `x-api-key`, `apiKey` and `API_KEY`; `mot de passe` matches `getByLabel('Mot de passe')`.
- A **RegExp** is tested on the text as is (the `g` and `y` flags are ignored).
- `mode: 'extend'` (default) adds `patterns` to the defaults; `mode: 'replace'` uses `patterns` alone, and `patterns: []` turns both mechanisms off.

**Environment values (opt-in).** `env` lists environment variable **names**. Loupe reads their values at startup and replaces every occurrence in every text of the report: step titles and subtitles, error messages and stacks, stdout and stderr, text attachment bodies, annotation descriptions, test titles. A value shorter than 6 characters is not used (too many false matches), and a variable that is unset or empty is ignored; both print a warning naming the variable, never its value. Put names in the config, never values. `LOUPE_REDACT_ENV=E2E_PASSWORD,API_TOKEN` adds names from the environment.

**What is not redacted.**

- **Attachments are not altered.** Traces, screenshots and videos contain typed values and visible secrets (a trace records every action with its value and every network request). A report with traces must be treated as private.
- **Snippets** (`snippet`, the source excerpt around an error) are source code, already in your repository: a secret written literally in a test shows there.
- Test ids and signatures. Attachment file names (`path`) hold no secret: an attachment whose name or source file name holds one, as an environment value or a secret URL parameter, is stored as `attachment.<ext>`.
- What does not match: a secret typed through a neutral locator on a line that does not name it, printed by your code to stdout outside a URL parameter, or passed in a URL parameter with a neutral name, is only caught by `redact.env`.

### Git information

`run.git` (commit, branch, remote) comes from three sources, in this order, each field on its own: Playwright's metadata (`captureGitInfo`), then CI variables, then the local repository, read by Loupe itself. The details, including how `merge-reports` is handled, are in [Git and CI detection](schema/v2.md#git-and-ci-detection).

Loupe's own read runs three read-only git commands once per run, from the directory of the Playwright config, then a `git status` at the start of the run for [`run.git.dirty`](schema/v2.md#uncommitted-changes) (whether the tree had uncommitted changes). It never fetches, writes or takes a lock, and fails silently: outside a repository, without git, or after 2 seconds, the value stays `null`. Only the commit hash, the branch name and the `origin` remote URL, without credentials, are read, and whether `git status` printed anything; never the commit message, the author's name or e-mail, a file name or a change.

```ts
git: { local: false },
```

**`git.local: false` turns off Loupe's own reads only.** Values Playwright already put in its metadata are still used: with [`captureGitInfo`](https://playwright.dev/docs/api/class-testconfig#test-config-capture-git-info) enabled, Playwright reads the commit and the branch itself (by default only on GitHub Actions, GitLab CI and Jenkins). To record no git information on a local run, disable it too in the Playwright config:

```ts
export default defineConfig({
  captureGitInfo: { commit: false },
  // ...
});
```

On CI, the CI variables are read in any case.

### Trace viewer

`traceViewer: 'bundled'` copies the Trace Viewer of your project's Playwright into `trace-viewer/` in the report folder, nothing else: Loupe ships no viewer and loads none from the Internet. It adds about 1.7 MB to the folder (about 0.5 MB compressed), once per report, whatever the size of the suite. A run without a trace copies nothing. Under `merge-reports`, the option of the merge run applies, and the viewer is the one of the Playwright that merges. The button only appears when the report is served from a secure context; how to serve it, and the limits, are in the [README](../README.md#trace-viewer).

`trace-viewer/` is removed at the start of every report, also with `off`, so a viewer never survives from a previous run. Do not keep files of your own in it. The copy is Playwright's static code, not rewritten: the [machine paths and secret guarantees](../README.md#security) cover `report.json` and `index.html`.

The option never fails a run. On any of these, one `Loupe: …` line on stderr, and the report is written without the viewer: Playwright older than 1.61 (see [why](support.md#known-playwright-issues)), the viewer not found, a failed copy. When `merge-reports` runs a Playwright older than the blob reports, the viewer is copied with one warning, as traces from newer versions may not open in it. Only the version Playwright gives the reporter is compared, `config.version`, the one of the last blob.

### History

Loupe records each run in `loupe-history/`, next to the Playwright config, and the report embeds the recent past of its tests. What is recorded, when, and how it is kept is in [`history.md`](history.md).

```ts
history: {
  dir: 'loupe-history',
  stream: { key: ['environment', 'origin'] },
  retention: { maxRuns: 200, maxAgeDays: 90 }, // the first limit reached wins
  include: 'full',
  notes: 'loupe.notes.json', // or false
},
// or
history: false,
```

- `history: false` is the same as `history: { enabled: false }`, and `true` as `{ enabled: true }`, in every layer. A higher layer can turn history back on and keep the options of a lower one: `LOUPE_HISTORY=on` with `history: { enabled: false, dir: '.history' }` in the config file records into `.history`.
- `stream.key` is a non-empty list, each part at most once. Its order does not matter; adding or removing a part starts new streams ([Streams](history.md#streams)). Arrays replace, as for the other options.
- `retention.maxRuns` applies to the run's own stream, `retention.maxAgeDays` to every stream ([Retention](history.md#retention)).
- `include: 'all'` counts runs of other [test selections](history.md#comparable-runs), runs never compared, excluded and `ide` runs in run comparisons (the verdict compares with the newest earlier run, whatever its selection), and excluded runs in each test's history ([Which runs are used](history.md#which-runs-are-used)). It changes nothing in what is recorded.
- `notes` is the file that excludes runs, or attaches notes to them, after the fact ([Notes and exclusions](history.md#notes-and-exclusions)): a non-empty path relative to the Playwright config file's directory, or `false` to ignore it. It is independent of `dir` and `LOUPE_HISTORY_DIR`, since the history may live in a CI cache while the notes file is committed. Several Playwright configs each read their own by default, or share one through this option. Under `merge-reports`, it is the merge config's. The report names the file as this option sets it.

**The history folder and `outputFolder` must not overlap** (neither inside the other): the report folder is published and replaced, the history must survive it.

- When you set the folder (`history.dir` or `LOUPE_HISTORY_DIR`) and it overlaps `outputFolder`, the run stops with a config error, before any test runs. History off skips the check.
- When the overlap comes from the default `loupe-history` (an `outputFolder` of `.` or a parent folder), history is off for that run, with one `Loupe: …` line on stderr, and the run goes on: a config that worked before history existed keeps working. Set `history.dir` to a folder outside `outputFolder`, or `history: false`, to silence it.

History never stops a run once it has started: any problem reading or writing the folder is one `Loupe: history: …` line on stderr, and the report is written without history.

### Renderer settings

`title`, `theme`, `screenshots.defaultView` and `aiPrompt.includeStack` are presentation choices, not data. They are written next to the report data in `index.html`, not in `report.json`, and are not part of the data contract. See [Renderer settings](schema/v2.md#renderer-settings).

## Environment variables

| Variable | Effect | Relative to |
| --- | --- | --- |
| `LOUPE_CONFIG` | Config file to load, instead of the lookup and of the `configFile` option. | Working directory |
| `LOUPE_OUTPUT_FOLDER` | Overrides `outputFolder`. | Working directory, like Playwright's own `PLAYWRIGHT_*_OUTPUT_DIR` variables |
| `LOUPE_TITLE` | Overrides `title`. | |
| `LOUPE_ENV` | Overrides `environment`. | |
| `LOUPE_REDACT_ENV` | Comma-separated variable names **added** to `redact.env` (never replacing the configured ones). Names only. | |
| `LOUPE_RUN_SCOPE` | Forces the run scope: `full` or `partial`. See [Run scope](schema/v2.md#run-scope); it also sets the run's [selection](schema/v2.md#selection). | |
| `LOUPE_GIT_LOCAL` | Overrides `git.local`: `true` or `1` reads the local repository, `false` or `0` does not. | |
| `LOUPE_TRACE_VIEWER` | Overrides `traceViewer`: `off` or `bundled`. | |
| `LOUPE_HISTORY` | Overrides `history.enabled`: `on`, `true` or `1` records, `off`, `false` or `0` does not. The other history options are kept. | |
| `LOUPE_HISTORY_DIR` | Overrides `history.dir`. | Working directory, like `LOUPE_OUTPUT_FOLDER` |
| `LOUPE_EXCLUDE` | Records the run as excluded from run-level statistics, with this text as the reason (trimmed, at most 200 characters). See [Excluding a run at launch](history.md#excluding-a-run-at-launch); after the fact, in the [notes file](history.md#notes-and-exclusions). | |

Empty values are ignored, as if the variable were unset. An invalid `LOUPE_RUN_SCOPE`, `LOUPE_GIT_LOCAL`, `LOUPE_TRACE_VIEWER` or `LOUPE_HISTORY` stops the run, and so does a `LOUPE_HISTORY_DIR` that overlaps `outputFolder` while history is on. `LOUPE_EXCLUDE` takes any text.

## Lookup

Without `LOUPE_CONFIG` or `configFile`, Loupe looks for the first of these files:

1. `loupe.config.ts`
2. `loupe.config.mts`
3. `loupe.config.js`
4. `loupe.config.mjs`

in the **directory of the Playwright config file**. Under `playwright merge-reports`, that is the directory of the merge config passed with `--config`, or the **working directory** when there is none.

No config file is a valid situation: defaults and the other layers apply. An explicit file (`LOUPE_CONFIG`, `configFile`) that does not exist is an error.

The config file must `export default` an object (`module.exports = {...}` works too in CommonJS).

## Validation

The config is validated when Playwright creates the reporter, before any test runs. Each layer is checked on its own so messages name where the problem is:

```
Error: Loupe: invalid configuration.
  - loupe.config.ts: categories.rules[2].match must be a RegExp or an array of RegExp, got "ECONN"
  - loupe.config.ts: titel is not a known option. Did you mean "title"?
  - reporter options: theme must be one of "system", "light", "dark", got "blue"
```

- Every message names the source (`loupe.config.ts`, `reporter options`), the exact path and the expected type.
- **Unknown keys in the config file are errors**, with a "did you mean" suggestion when a known key is close (typos, wrong case), or the list of known keys otherwise.
- All problems are reported at once.
- **An invalid config stops the run**, like an invalid `LOUPE_RUN_SCOPE`: Playwright prints the message and exits with a non-zero code without running tests. A config file that fails to load (syntax error, missing import) stops it the same way.
- **Unknown keys in the inline options never stop the run.** Playwright adds keys of its own to every reporter's options, and a later version may add more, so an unknown inline key, at any level, is ignored with one line on stderr for the whole run, with the closest known option when there is one:

  ```
  Loupe: reporter options: ignoring unknown options futureKey, categories.rulez (did you mean "rules"?).
  ```

  An invalid value of a known inline option (`theme: 'blue'`) is still an error, and so is anything invalid in the config file or the environment variables.
- The keys Playwright adds are ignored silently: `configDir`, internal keys starting with `_`, and `onlyFailures`, which Playwright 1.65 and later set to `false` for every reporter under `--list` ([Playwright internals](support.md#playwright-internals)). `onlyFailures` is an option of Playwright's HTML, JSON and JUnit reporters; Loupe does not support it. Set inline outside `--list`, it is ignored with one line on stderr: the report keeps every test.

## How config files are loaded

The config file is loaded **synchronously, in the reporter constructor**. The constructor is the only point where an error stops the run: Playwright does not wait for `onBegin`, and it swallows errors thrown by later reporter hooks.

Loupe has no TypeScript loader of its own and no dependency for it. It relies on Playwright's: before Playwright builds a reporter that is not built-in, it installs its TypeScript transform (Babel) for the whole process, the same one that loads `playwright.config.ts` and your tests. Loupe then calls `require()` on the config file, which goes through that transform. This works in `playwright test` and in `playwright merge-reports`, with or without `--config`.

It was checked with Playwright 1.52 on Node.js 22 and Playwright 1.64 on Node.js 22 and 24 (latest 22.x and 24.x), in ES module and CommonJS packages, for `.ts`, `.mts`, `.js` and `.mjs` files. Node's own type stripping is not used: it would reject TypeScript-only syntax such as `enum`, which Playwright's transform accepts.

Limits:

- **No top-level `await`** in the config file. ES module output is loaded with Node's `require(esm)`, which does not support it. The error says so.
- `require(esm)` is why Loupe requires **Node.js 22.12 or later** (`engines.node`): earlier 22.x versions cannot load ES module config files.
- **Imports** from the config file follow Playwright's rules: relative `.ts` files can be imported with a `.js` extension, `tsconfig` paths are resolved, and files inside `node_modules` are not transformed (use the compiled package, as with `@qartisan/playwright-loupe` itself).
- **Watch and UI mode** reuse the process: a CommonJS config is reloaded for each run, an ES module config is not (Node caches it). Restart after changing it.
- Outside `playwright test` and `merge-reports` (another tool building Loupe's reporter itself), Playwright's transform is not there: `.js` and `.mjs` files load, and `.ts` files only through Node's own type stripping, when available, which rejects syntax such as `enum`.
