# Loupe run history — history v1

The run files Loupe writes under `<history dir>/runs/`, and the history block it embeds in `index.html`. This is Loupe's second public contract, versioned on its own by `historyVersion`, independent from the report's [`schemaVersion`](v2.md#versioning-policy). What is recorded and when is described in [`docs/history.md`](../history.md).

The TypeScript types are the source of truth: [`src/schema/history-v1.ts`](../../src/schema/history-v1.ts) (`HistoryRunFile`, `EmbeddedHistory`).

## Conventions

- Dates are ISO 8601 strings in UTC (`2026-11-10T14:02:11.408Z`); durations are integers in milliseconds.
- Text taken from the report (titles, extracts, locations) is already [redacted and path-rewritten](v2.md#paths-in-text), as in `report.json`.
- Short keys (`t`, `o`, `a`, `f`, `x`) are used for the fields repeated once per test or failure, to keep files small.

## Versioning policy

- **`historyVersion`** is the format of the run file: `1`. Adding an optional key that older readers can ignore keeps it. Any other change of shape or meaning bumps it, and readers keep a reader for every older version.
- A reader **skips a file with a newer `historyVersion`**, with one warning; it never rewrites it. A file it cannot decompress or parse, or whose required fields are missing or of the wrong type, is corrupt: skipped, with the same single warning.
- Keys a reader does not know are ignored, so an optional key added later is read as before.
- **`signatureVersion`** is the version of the [error signature](v2.md#error-signature) algorithm the file was written with ([below](#signature-version)). Signatures of different versions are never compared; statuses still are.
- The embedded block has its own version, `v` ([below](#embedded-history)).

## Files

```
<history dir>/
  .gitignore                                   # *, written when Loupe creates the folder
  runs/
    <startedAt>-<stream hash>-<run id>.json.gz
```

| Part | Format |
| --- | --- |
| `startedAt` | `run.startedAt` in compact UTC, without `-` and `:`: `20261110T140211.408Z`. Names sort by time. |
| `stream hash` | 8 lowercase hex characters: the first 8 of the SHA-256 of `run.stream` as JSON, its entries sorted by key (`[["environment","staging"],["origin","ci"]]`). The order of `stream.key` does not change it. |
| `run id` | `run.id`: letters, digits, `.`, `_` and `-`, starting with a letter or a digit. Run ids are never redacted: an id must match its file. A path cannot appear in one (`/` and `\` become `_`), but under Jenkins, `BUILD_TAG` holds the job name. |

The full name matches `^(\d{8}T\d{6}(\.\d{3})?Z)-([0-9a-f]{8})-([A-Za-z0-9][A-Za-z0-9._-]*)\.json\.gz$`. Anything else in `runs/` is not a run file: readers ignore it. Loupe's temporary files start with `.` and end with `.tmp`.

The content is **gzipped JSON** (UTF-8, minified, any compression level), written to a temporary file in `runs/`, then renamed. Readers refuse a file that decompresses to more than 64 MB (a real file is about 1 MB at 5,000 tests): it is corrupt.

Read one by hand:

```sh
zcat loupe-history/runs/<file>.json.gz | jq .
node -e "const f=require('fs'),z=require('zlib');console.log(JSON.stringify(JSON.parse(z.gunzipSync(f.readFileSync(process.argv[1]))),null,2))" loupe-history/runs/<file>.json.gz
```

## HistoryRunFile

| Field | Type | Notes |
| --- | --- | --- |
| `historyVersion` | `1` | |
| `signatureVersion` | `number` | Version of the signature algorithm. `6` today. |
| `loupeVersion` | `string` | The Loupe that wrote the file. |
| `playwrightVersion` | `string` | As `run.playwrightVersion` in the report. |
| `run` | `HistoryRun` | |
| `tests` | `HistoryTest[]` | In the report's order. |

## HistoryRun

| Field | Type | Notes |
| --- | --- | --- |
| `id` | `string` | The run id: `<ci provider>-<ci run id>-<content hash>`, `merge-<content hash>` or a random UUID ([Run id](../history.md#run-id)). The key of later notes and exclusions. |
| `reportRunId` | `string` | `run.id` of the report written by the same run (a random UUID): the link to that report. |
| `startedAt` | `string` | The earliest shard's start for a merged run. |
| `durationMs` | `number` | |
| `status` | `string` | As the report's `run.status`. |
| `origin` | `'local' \| 'ci' \| 'ide'` | [Origins](../history.md#origins). |
| `environment` | `string` | `environment` / `LOUPE_ENV`, `default` when unset. |
| `stream` | `object` | The parts of the configured stream key, in the configured order: `environment` and `origin` as above, `branch` a string or `null` when not known. |
| `scope` | `'full' \| 'partial'` | As the report's `run.scope`. |
| `scopeReasons` | `string[]` | As the report's `run.scopeReasons`. |
| `selection` | `Selection`, optional | The report's [`run.selection`](v2.md#selection), whole and as masked there: what chose the tests of the run, its id, the npm script label (`script`) and why the run is never compared (`notComparable`). Two runs of a stream are compared at run level only when their selection ids are equal ([Comparable runs](../history.md#comparable-runs)). The id is kept as written: a reader never computes it again, even when the current redaction masks more of the text ([why](../history.md#a-selection-id-is-kept-as-written)). Absent from files written before it existed (an optional key, so `historyVersion` stays 1): such a run is never compared at run level, and still counts at test level. |
| `merged` | `boolean` | Written by `merge-reports`. |
| `excluded` | `{ reason: string, cut?: true } \| null` | Set at launch with `LOUPE_EXCLUDE`; the reason is trimmed, masked like the report, then cut to 200 characters, ending with `…` when cut. `cut` is written, `true`, only when it was cut. |
| `ciProvider` | `string \| null` | As the report's `run.environment.ciProvider`. |
| `git` | `{ commit: string \| null, branch: string \| null, dirty?: boolean }` | As the report's `run.git`, without the remote. `dirty`, whether the working tree had uncommitted changes when the run started ([`run.git.dirty`](v2.md#uncommitted-changes)), is written only when known. Absent from files written before it existed and when the run could not tell (an optional key, so `historyVersion` stays 1): a reader takes it as unknown, `null`, never as `false`. A `null` value reads the same; any other value makes the file corrupt. |
| `stats` | `{ total, passed, failed, flaky, skipped }` | As the report's `run.stats`. |
| `projects` | `{ name: string, retries: number }[]` | The projects of the report. `retries` is the largest of the report's `projects[].retries` (Playwright's `FullProject.retries`) and the `retries` of the project's tests at the start of the run, so retries set in a describe block (`test.describe.configure({ retries })`) count: it says whether a pass on retry was possible. With Playwright 1.66 retry rules, it is the largest count of the rules that apply; their conditions are never recorded. |
| `errors` | `HistoryError[]` | Errors outside tests (`run.errors`). |

## HistoryError

| Field | Type | Notes |
| --- | --- | --- |
| `sig` | `string` | Error signature. |
| `cat` | `string \| null` | Error category. |
| `x` | `string` | Extract of the message ([below](#extracts)). |
| `xc` | `true` | Written only when the extract is shorter than the message. |
| `at` | `string \| null` | `file:line:column`, null when unknown. |

## HistoryTest

| Field | Type | Notes |
| --- | --- | --- |
| `id` | `string` | The report's [test id](v2.md#test-id). |
| `r` | `number` | `repeatEachIndex`, only when not 0. `(id, r)` is unique in a file. |
| `t` | `string[]` | Label: project, file, `describe()` titles, test title. |
| `o` | `string` | Outcome: `P` passed, `F` failed, `K` flaky, `S` skipped. |
| `d` | `number` | Duration of all attempts. |
| `a` | `string` | One status per attempt: `P` passed, `F` failed, `T` timed out, `S` skipped, `I` interrupted (`FFP`). Omitted for a single attempt that passed in a passed test, or was skipped in a skipped test. |
| `f` | `HistoryFailure[]` | The failed attempts: those that did not end as expected and were not skipped, the failed attempts of a flaky test included. Omitted when none. |

## HistoryFailure

| Field | Type | Notes |
| --- | --- | --- |
| `i` | `number` | Attempt index. |
| `sig` | `string[]` | Signatures of the attempt's errors; empty when it failed without an error (an unexpected pass of `test.fail()`). |
| `cat` | `string \| null` | Category of the first error. Omitted when there is no error. |
| `x` | `string` | Extract of the first error. Omitted when there is no error. |
| `xc` | `true` | Written only when the extract is shorter than the message. |
| `at` | `string \| null` | Location of the first error. Omitted when there is no error. |

### Extracts

An extract is the start of the error message as it is in `report.json`: whole when it has 300 characters or fewer; otherwise cut at the last line end before the 300th character when that keeps at least 120, else at 300 (never in the middle of a surrogate pair). Since the message is already redacted and path-rewritten, an extract can only drop characters, never reveal one. Readers replay the current redaction on extracts and exclusion reasons before using them; on a cut one (`xc`, `excluded.cut`), they also mask the start of a `redact.env` value at its end ([Privacy](../history.md#privacy)).

## Signature version

Every change that can change an error signature bumps `signatureVersion`, with a CHANGELOG note. `test/history-signature-version.test.ts` pins the signatures of a corpus for each version and fails when they change and the number does not. Versions were numbered after the fact for the releases before history existed:

| Version | From Loupe | Change |
| --- | --- | --- |
| 1 | 0.0.1 | Base: ANSI codes and call log removed; UUIDs, URLs, dates, paths, durations, hex strings and numbers replaced; the `merge-reports` tag prefix of run errors removed. |
| 2 | 0.0.2 | E-mail addresses become `<email>`; cuid-like and nanoid-like ids become `<id>`. |
| 3 | 0.0.3 | Stable part of Playwright messages only: strict mode element list and count dropped; locator assertions keep their `Error:`, `Locator:`, `Expected…` and `Received…` lines. |
| 4 | 0.0.5 | UUIDs glued to a prefix (`evt_<uuid>`) replaced. |
| 5 | 0.1.2 | HTTP status codes kept in an HTTP context (with a wider context); secrets redacted before the signature is computed. |
| 6 | 0.1.3 | The final response status of `toBeOK()` kept. |

The path rewriting of 0.1.8 and 0.2.1 changed no signature: they are computed from the original text. A signature also depends on the project's `redact` configuration, which no version covers: adding a variable to `redact.env` changes the signature of messages containing its value.

## Embedded history

`index.html` carries a third data block, next to the [renderer settings](v2.md#renderer-settings) and the report data:

```html
<script id="loupe-history" type="application/json">{"v":1,…}</script>
```

It is derived from the run files read when the run starts, and from the [notes file](notes-v1.md) read then too, **never from the run itself**; the notes file never rewrites a run file. It is **not in `report.json`**, whose shape does not change. It is `null` when there is no history: off, empty, or not derived (one warning). When run files exist but none of the window could be used (written by a newer Loupe, corrupt), it is a block with no run and `skipped` above 0, not `null`, so the report can say why. It is written with the same safe serialisation as the other blocks. The renderer reads only this block, never `loupe-history/`; what it shows is described in [In the report](../history.md#in-the-report).

Statuses are one character per test and run, aligned with the report's `tests`, so no test id is repeated; errors are indexes into one dictionary of the window's distinct signatures, which holds their category and extract, not the signatures.

### EmbeddedHistory

| Field | Type | Notes |
| --- | --- | --- |
| `v` | `1` | Version of the block. |
| `include` | `'full' \| 'all'` | `history.include`: whether runs of another selection or without one, runs never compared, excluded and `ide` runs count in run-level statistics. |
| `signatureVersion` | `number` | The current run's. |
| `stream` | `object` | The current run's stream, as `HistoryRun.stream`. |
| `current` | `{ origin, excluded, id, notesExcluded?, note? }` | What the report does not say about the current run: its [origin](../history.md#origins) (`stream` holds it only when the key has `origin`), its exclusion reason given at launch, masked as in the run file, `null` when there is none, and its run id, the `run.id` of the run file the same run writes, `null` when the run is not recorded (a shard writing a blob, a run where no test ran). `notesExcluded` and `note` as in `EmbeddedRun`: only a deterministic id (a merge job or a CI job run again) can already be in the notes file. Its scope is the report's `run.scope`. |
| `notesFile` | `'absent' \| 'read' \| 'invalid' \| 'off'` | What the run knew of the [notes file](notes-v1.md), read when the run starts: none (the normal case), read, invalid (its entries are ignored, with one warning), or turned off (`history.notes: false`). A file that could not be read is `invalid`. |
| `notesPath` | `string \| null` | Where the notes file is, so the report can say where an exclusion goes: relative to the Playwright config's folder, with `/` separators on every platform, masked like the report. Never absolute: the bare file name when there is no relative form (another drive on Windows), when the segments the relative path reveals (those after the common ancestor of the folder and the file) enter a home directory from above it (`../../../bob/x` from `/home/me/repo/e2e`), or when they hold a `redact.env` value. A repository under the home keeps its relative paths (`../loupe.notes.json`): they name no home. `null` with `history.notes: false`. |
| `skipped` | `number` | Run files of the window that could not be used: written by a newer Loupe, corrupt, or unreadable. The window is that much shorter. A file removed by another run's retention since the listing is not counted. |
| `runs` | `EmbeddedRun[]` | The window: the newest runs of the current stream, at most 20, **oldest first**. Run `k` is column `k` of `cells`. A merge job re-run does not find its own earlier file in it. |
| `selections` | `EmbeddedSelection[]` | The distinct selections of the runs of the window (those the [byte budget](#byte-budget) keeps), each once, in the order of their first run. An `EmbeddedSelection` is a run file's `selection` without `script` and `notComparable`, which are per run (`EmbeddedRun.script`, `nc`); its texts are masked again with the current redaction, its `id` is not computed again. Two runs share an entry only when every field is equal. The current run's selection is the report's `run.selection`. |
| `cells` | `string` | `cells[test * runs.length + run]`: the outcome code (`P`, `F`, `K`, `S`) of report test `test` in run `run`, or `-` when that run has no result for it. |
| `failures` | `number[][]` | For each test with an `F` or `K` cell: `[test, sig, sig, …]`, one index into `signatures` per `F` or `K` cell, in run order. The signature of a cell is the first error of its first failed attempt; `-1` when there is none to compare (no error, or a run of another signature version). |
| `failureAttempts` | `string` | The attempts (as `HistoryTest.a`) of every `F` or `K` cell, in the order of `failures`, separated by spaces: `FF FP TF`. |
| `attempts` | `[test, run, attempts][]` | The attempts of the other cells, only when the code does not imply them (a single `P` for `P`, a single `S` for `S`): an expected failure, a pass after a retry of another kind. |
| `signatures` | `[category, extract, cut?][]` | One entry per distinct signature of the window's failures, most recently seen first. The signature itself is not embedded: the report never shows it, and the index into this list already tells identical errors apart within the block. Only the first 300 have their extract; the others have `null`. `cut`, `true`, only when the extract is shorter than the message (the failure's `xc`), so the report can say so; omitted otherwise, and for a run file written without `xc`. |
| `others` | `EmbeddedOtherRun[]` | The newest run of every other stream, newest first. |
| `trimmed` | `Trimmed`, optional | What the [byte budget](#byte-budget) left out; omitted when nothing was. |

### EmbeddedRun

| Field | Type | Notes |
| --- | --- | --- |
| `id`, `reportRunId`, `startedAt`, `durationMs`, `status`, `origin`, `scope`, `scopeReasons`, `stats` | | As in `HistoryRun`. |
| `excluded` | `string \| null` | The exclusion reason given at launch (`LOUPE_EXCLUDE`), as in the run file. |
| `notesExcluded` | `string`, optional | The exclusion reason from the [notes file](notes-v1.md): the reasons of every entry for the run, joined with `; `, masked like the report (`redact.env`, home directory), then cut to 200 characters, ending with `…` when cut. Omitted when the file does not exclude the run. A run is excluded when it has `excluded` or `notesExcluded`, or both: either has the same effect at both levels, and `history.include: 'all'` brings it back. |
| `note` | `string`, optional | The note from the notes file, joined, masked and cut the same way, to 300 characters. Omitted when the file has no note for the run. A note excludes nothing. |
| `commit`, `branch` | `string \| null` | From `HistoryRun.git`. |
| `dirty` | `boolean`, optional | From `HistoryRun.git.dirty`: whether the run's working tree had uncommitted changes. Omitted when unknown, which a reader takes as unknown, never as `false`. |
| `projects` | `[name, retries][]` | The retries of each project of the run, from `HistoryRun.projects`: whether a pass on retry was possible in that run. |
| `sameSignatures` | `boolean` | False when the run has another `signatureVersion`: its statuses compare, its signatures do not. |
| `sel` | `number \| null` | Index of the run's selection in `selections`; `null` for a run file written without one, never compared at run level. The run is compared with the current run when that selection's `id` equals the current `run.selection.id`, and it has no `nc`, is not excluded and is not an `ide` run (or with `include: 'all'`). |
| `script` | `string`, optional | The npm script label of the run (`Selection.script`), masked again like the selection; omitted when it has none. |
| `nc` | `string[]`, optional | Why the run is never compared at run level (`Selection.notComparable`: `last-failed`, `interrupted`, …); omitted when it can be. |

### EmbeddedOtherRun

| Field | Type | Notes |
| --- | --- | --- |
| `stream` | `object` | That stream. |
| `id`, `startedAt` | `string` | Of its newest run. |
| `cells` | `string` | One outcome code per report test, or `-`, as a column of `cells`. A test missing from that run is `-`, even when an older run of that stream has it. |

### Byte budget

The block has a budget: the larger of 40,000 bytes and 8 bytes per test of the report, gzip at the default level, as `index.html` is served. It is not configurable. A realistic window stays well under it: at 5,000 tests and 20 runs, about 8 kB for an ordinary window and under 30 kB for a window of incident days (`test/history-embed-size.test.ts`).

Under the budget, the block is whole. Over it, the core leaves parts out in this order, each by the smallest cut that brings the block under the budget, and goes on to the next part only when leaving all of one out is not enough:

1. the extracts, the oldest seen first;
2. the signatures of past runs, the oldest runs first: their failures become `-1` and give no entry to `signatures`;
3. the other streams, the oldest first;
4. the oldest runs of the window, down to the newest one.

Nothing left out is anywhere else in the block, and `trimmed` says what was left out. When the block is still over the budget with only the newest run, the report embeds `null` and the run gives one warning, `Loupe: history: the history was too large to embed (…)`. One run without errors or other streams is about one byte per test, so only a pathological run can reach it (thousands of projects, for example).

### Trimmed

Each key only when that part was cut.

| Field | Type | Notes |
| --- | --- | --- |
| `extracts` | `number` | Extracts kept: the first entries of `signatures` (the most recently seen) have theirs, the later ones none. Omitted when no entry lost its extract to the budget, as when every signature was left out. |
| `signaturesBefore` | `string` | The runs of the window that started before this date have no signature: every one of their failures is `-1`. The start of the current run when no run of the window keeps its signatures. Runs that started at the same time are kept or cut together. |
| `streams` | `number` | Other streams left out, the oldest: `others` holds the newest ones. |
| `runs` | `number` | The oldest runs of the window left out: `runs` holds the newest ones. |
