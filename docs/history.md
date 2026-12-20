# Run history

Loupe keeps a history of your runs: each run adds one small file to a folder next to your Playwright config, and the next report embeds the recent past of every test it contains. It needs no change to your tests and no configuration: history is on by default, locally and in CI.

The report shows it in three places: the Overview's verdict (the change since the previous run, and how many failing tests are new or keep failing), the Tests view (a marker on failing tests, and a History filter), and each test's detail (its last results, and how often it failed or changed status). See [In the report](#in-the-report).

History is files only: no server, no database, no network call. Turn it off with `history: false` in the [configuration](config.md#history) or `LOUPE_HISTORY=off`.

**History never stops a run and never prevents the report.** Any history problem (an unreadable folder, a corrupt file, a file from a newer Loupe, a permission denied, a file removed by another run) becomes one `Loupe: history: …` line on stderr, and the report is written as without history:

```
Loupe: history: skipped a corrupt run file: runs/20261110T140211.408Z-3fa1c2d4-merge-1a2b3c4d.json.gz. The report is not affected.
```

## What is recorded, and where

```
playwright.config.ts
loupe-history/
  .gitignore          # contains *
  runs/
    20261110T140211.408Z-3fa1c2d4-github-actions-11893456-9c0e1f2a.json.gz
    20261111T081502.017Z-3fa1c2d4-github-actions-11901234-07b3d5e6.json.gz
    20261111T093344.920Z-b81e07aa-6f1c2b9e-8d3a-4c5b-9e7f-1a2b3c4d5e6f.json.gz
```

- **The folder** is `loupe-history/`, in the directory of the Playwright config, outside the report folder (`outputFolder`, which is published and replaced on every run). `history.dir` or `LOUPE_HISTORY_DIR` moves it ([configuration](config.md#history)).
- **`.gitignore`**: when Loupe creates the folder, it writes a `.gitignore` containing `*` inside it, so the history is never committed by accident. Your project's own `.gitignore` is never touched. If you delete that file on purpose (to commit the history), Loupe does not put it back: it only writes it when it creates the folder.
- **One file per run**, `runs/<startedAt>-<stream hash>-<run id>.json.gz`: the start time in compact UTC (so names sort by time), 8 hex characters naming the run's [stream](#streams), and the [run id](#run-id). There is no index file: the names are enough to choose what to read and what to remove.
- **Gzipped JSON**, written atomically (a temporary file in `runs/`, then renamed), so a reader sees a whole file or none. About 90 to 110 kB for a 5,000-test run; 200 runs take about 20 MB.
- `reports/` is reserved for a later release; Loupe creates nothing else in the folder.

Each file holds:

- the versions: `historyVersion` (the format of the file), `signatureVersion` (the [error signature](schema/v2.md#error-signature) algorithm), the Loupe and Playwright versions;
- the run: its id, start time, duration and status, [origin](#origins), environment and stream, [scope](schema/v2.md#run-scope) and its reasons, its [test selection](#comparable-runs) (what chose its tests, its id, the npm script that started it, and why it is never compared, if so), whether it was [excluded at launch](#excluding-a-run-at-launch) and why, whether `merge-reports` wrote it, the CI provider, the git commit and branch and whether the working tree had [uncommitted changes](schema/v2.md#uncommitted-changes) (when known), the counts, the projects and their retries, the errors outside tests, and the `run.id` of the report written by the same run;
- per test: its id, project, file and title, final status, duration, the status of each attempt, and for each failed attempt (the failed attempts of a flaky test included): its error signatures, and the category, location and an **extract** of its first error: the first lines of the message, about 300 characters, as they appear in the report.

Screenshots, videos, traces, stacks, steps and full messages stay in the report; the history keeps none of them. The format is described field by field in [`schema/history-v1.md`](schema/history-v1.md).

### Reading a run file

With a shell (`gzip -dc` in place of `zcat` where `zcat` only takes `.Z` files, as on older macOS):

```sh
zcat loupe-history/runs/<file>.json.gz | jq .run
```

On any system, Windows included (PowerShell or `cmd`), with Node.js alone:

```sh
node -e "const f=require('fs'),z=require('zlib');console.log(JSON.stringify(JSON.parse(z.gunzipSync(f.readFileSync(process.argv[1]))).run,null,2))" loupe-history/runs/<file>.json.gz
```

Drop `.run` (`jq .`, or `JSON.parse(…)` alone) to see the tests too.

## Origins

Each run gets an origin, recorded in its file:

| Origin | When |
| --- | --- |
| `ci` | A CI is detected, as for `run.environment.ci` in the report ([Git and CI detection](schema/v2.md#git-and-ci-detection)). |
| `ide` | The run comes from the VS Code extension, UI mode or watch mode. |
| `local` | Any other run. |

`ide` is detected from how Playwright was started: the VS Code extension starts `playwright test-server`; UI mode is `--ui`, `--ui-port` or `--ui-host`; watch mode sets `PWTEST_WATCH`. Checked on Playwright 1.52, 1.57, 1.64.1 and 1.65 ([support](support.md#playwright-internals)). A terminal inside VS Code is not an IDE run: `npx playwright test` typed there is `local`. A CI wins over the rest.

`ide` runs are recorded like the others, with their environment, but they are left out of run-level statistics by default ([Statistics](#what-counts-in-statistics)).

## Streams

Runs are compared within a **stream**: by default, runs of the same environment and origin. Your nightly CI runs against `staging` are one stream, your local runs another, so a laptop run never shifts the CI trend.

- The environment is `environment` in the config, or `LOUPE_ENV`; a run without one is in the environment `default`.
- `history.stream.key` chooses what makes a stream: a non-empty list of `environment`, `origin` and `branch`. `['environment', 'origin', 'branch']` keeps each branch apart. A run whose branch is unknown has a `null` branch, a stream of its own.
- The order of the key does not matter, but **adding or removing a part starts new streams**: the runs recorded with the old key are no longer compared with new ones, and they leave with `maxAgeDays` ([Retention](#retention)).

## Comparable runs

A suite's regular run is often a part of it, not the whole suite: an npm script with `--project app --project webhooks`, another with `--grep @regression`, one per application under test. Loupe compares such runs with each other, and never with a run that chose other tests.

- **At run level** (the verdict's change since the previous run), two runs are compared only when they are in the same [stream](#streams) **and** have the same **test selection**. A plain `playwright test` has the empty selection: it is compared with the previous plain run, the "full run".
- **At test level** (a test's state, counters and strip), the selection changes nothing: every result of the stream counts, whatever chose it, unless the run is excluded. A run of another selection has a dot under its cell ([In a test's detail](#in-a-tests-detail)).

There is nothing to declare: Loupe reads the selection of each run itself.

**What the selection holds.** What chose the tests of the run, read from the `playwright test` command line and the config: the projects requested with `--project` (without the dependencies they bring in), `--grep` and `--grep-invert` with the config's top-level `grep` and `grepInvert`, the file filters, `--test-list` and `--test-list-invert`, `--browser`, `--no-deps`, a `repeatEach` above 1, the shard of a run written by one shard, and the config file's name. A project's own `grep` is not in it: it defines the project, like `testMatch`. The selection is normalised, then given an id: **the same command gives the same id on every machine and OS, whatever the order of its options**, with file filters relative to the config folder and written with `/`. Field by field, with its limits: [Selection](schema/v2.md#selection).

**In the report.** The header shows the selection in a pill, "Selection: regression · app, webhooks · grep @regression", the npm script first; it opens the Run details card, whose "Test selection" group gives it whole, with "Compared: with earlier runs of the same selection" or why it never is. A plain run has no pill. The verdict compares with "the previous run with the same selection" ("the previous full run" for a plain run), and a test's strip marks the runs of other selections ([In the report](#in-the-report)).

With `history.include: 'all'`, the verdict compares with the newest earlier run of the stream, whatever its selection.

### npm scripts

The npm, pnpm or yarn script that started a run (`npm_lifecycle_event`) is shown as a label: first in the header pill, in Run details, and in the details of each run of a test's strip. It is never part of the id: a script renamed keeps being compared with its earlier runs, and two scripts running the same command are compared with each other. Write the scripts this way:

```json
{
  "scripts": {
    "test:regression": "playwright test --project app --project webhooks --grep \"@regression\"",
    "test:smoke": "playwright test --grep \"@smoke\""
  }
}
```

- **`playwright test`, without `npx`.** npm puts `node_modules/.bin` on the path of a script, so `npx` is not needed. `npx` and `npm exec` set `npm_lifecycle_event` to `npx`, even inside a script: the run then has no label. Its selection and id are the same either way.
- **Double quotes**, written `\"` inside `package.json`. They work in every shell. npm runs scripts with `cmd.exe` on Windows, where single quotes are not quotes: `--grep '@smoke'` reaches Playwright with its quotes, a pattern that matches titles holding `'@smoke'`, so the same script selects other tests, with another id, on Windows than on Linux or macOS.

A command typed by hand works as well: the same options, written the same way, give the same id in any order.

### Runs never compared

Some runs are never compared at run level, whatever their selection, because what they ran depends on the moment, or because they did not run to their end. Their results still count in each test's history.

| Run | The verdict says, after "Not compared with earlier runs:" | In a strip and in Run details |
| --- | --- | --- |
| `LOUPE_RUN_SCOPE=partial` | LOUPE_RUN_SCOPE=partial was set, which asks never to compare this run. | LOUPE_RUN_SCOPE=partial |
| `--last-failed` | this run reran only the tests that failed before (--last-failed), so its tests depend on the run before. | --last-failed |
| `--only-changed` | this run ran only the tests of changed files (--only-changed), so its tests depend on the working tree. | --only-changed |
| A `test.only` or `describe.only` in effect | a test.only or describe.only limited this run to the tests it marks, a choice of the moment. | test.only |
| An option of `playwright test` this Loupe does not know (a newer Playwright) | this run used an option unknown to this Loupe (`--option`), so what it selected is unknown. | option unknown to Loupe: `--option` |
| Interrupted (Ctrl+C) | this run was interrupted, so its results are incomplete. | interrupted |
| Stopped by the global timeout (`globalTimeout`) | this run stopped at the global timeout, so its results are incomplete. | global timeout reached |
| Stopped by `maxFailures` before every test ran | this run stopped at the maximum number of failures (--max-failures), so its results are incomplete. | stopped by --max-failures |
| No `playwright test` command line to read (a programmatic launch, a wrapper) | Loupe could not read how this run chose its tests, so it cannot tell which runs chose the same ones. | selection not readable |

The verdict of the current run says what happened and why it prevents a comparison, in a sentence: "Not compared with earlier runs: this run stopped at the global timeout, so its results are incomplete." (several reasons are joined by semicolons). A past run in a strip says it in short: "Run never compared (--last-failed): used in this test's history, not in run comparisons", and so does the "Compared" row of Run details: "never: global timeout reached". An option Loupe does not know, and a selection it cannot read, also give one `Loupe: …` line on stderr; the line names the options, never their values. An IDE run (the VS Code extension, UI mode, watch mode) gets no such line: it is never compared anyway ([Origins](#origins)). A run whose setup project failed stays comparable: it ran to its end.

**`LOUPE_RUN_SCOPE`.** `full` gives a run the selection of a plain `playwright test` of the same config, so it is compared with plain runs: what its command line selected is left out. It is still never compared when it was interrupted, timed out or stopped by `maxFailures`. `partial` makes it never compared. See [Selection](schema/v2.md#selection).

### Merged runs

`merge-reports` sees no command line: the blobs carry neither the shards' `--grep` nor their file filters, only their projects. A merged run's selection is the projects of its blobs, marked as merged, and it is compared only with merged runs of the same projects.

**A limit to know**: two merge jobs over the same projects, whose shards ran different greps (a smoke job and a regression job), have the same selection and are compared with each other. The way out is a stream for each. The stream key (`history.stream.key`) is made of the environment, the origin and the branch, so give each such merge job its own environment with `LOUPE_ENV`:

```yaml
- run: npx playwright merge-reports --config merge.config.ts ./all-blob-reports
  env:
    LOUPE_ENV: staging-regression
```

### Runs recorded without a selection

Run files written by a Loupe that did not record selections yet have none. They are never compared at run level, and still count in each test's history. In the strip they say "Run recorded without its test selection, by an earlier Loupe", their name ends with "no selection", and their details say "Test selection: not recorded". There is no migration, since Loupe never rewrites a run file: they leave with the [retention](#retention), after 90 days by default.

### A selection id is kept as written

The id is computed on the selection once masked ([Privacy](#privacy)), and a run file keeps the id it was written with. When you add to `redact.env` a value that appears in a selection (in a grep pattern or a file filter), the runs that follow mask it, and their selection gets another id: they are no longer compared with the earlier runs of that selection, and a new series starts. Loupe does not compute the earlier ids again from their masked text, since two selections that differed only by that value would then look alike: a run never compared is the safe direction, a false comparison is not. The text of the earlier selections is masked again when a report reads it, like the rest of the history; only their id stays as written.

## Retention

Each recorded run then removes old run files. The first limit reached wins:

- **`maxRuns`** (default 200) applies to the run's **own stream**: a run removes the files of its stream beyond the 200 newest. Another stream keeps its runs whatever this one does, so a burst of local runs never pushes out CI runs.
- **`maxAgeDays`** (default 90) applies to **every stream**: a run removes any run file older than 90 days, whatever its stream. That is how the files of an abandoned stream (an old stream key, an environment that is gone) leave.

Both are read from file names alone: Loupe opens no file to prune. The file the run has just written is never removed, even when it is old (a merge of old blobs). Temporary files older than an hour, left by an interrupted run, are removed too. Several runs can write and prune the same folder at the same time: a file another run has already removed is no error.

Retention runs only when a run is recorded. Other files in the folder (anything not named like a run file, plain `.json` files included) are never read and never removed, apart from Loupe's own temporary files.

### Windows file locks

On Windows, a file another process holds open (an antivirus scanning it, the search indexer, a backup tool) cannot be renamed onto or removed for a moment.

- **Writing**: the rename onto an existing file (a merge job re-run) is retried for about a quarter of a second. If the file is still held, the run is not recorded, with one warning.
- **Pruning**: a file that cannot be removed because Windows holds it (`EPERM`, `EACCES` or `EBUSY`) is skipped silently, like a file another run already removed: the next run removes it. This applies on Windows only. Elsewhere these errors mean a real permission problem, which gets the warning. Any other error while pruning gets the warning everywhere.
- **Reading**: a file held while it is read is skipped with a warning, since the report misses one of its past runs.

**A read-only run file is never removed on Windows**: removing it fails with `EPERM`, the same error as a held file, so it is skipped silently at every run. Loupe never makes its files read-only; if you or a tool did, delete the file by hand, or clear the read-only attribute.

## Runs that are never recorded

- **`--list`**: nothing ran.
- **A run where no test ran**: an empty shard, a run stopped before its first test.
- **A shard that writes a blob report** (`--shard` with the `blob` reporter): its tests are recorded once, by `merge-reports`, as one run. The merged run starts at the earliest shard's start.
- **History off**: `history: false` or `LOUPE_HISTORY=off`.

`merge-reports` records the run with the origin and environment of the **merge process**, not of the shards: set `LOUPE_ENV` on the merge job, as on the test jobs, or the merged run lands in the environment `default`.

```yaml
- run: npx playwright merge-reports --config merge.config.ts ./all-blob-reports
  env:
    LOUPE_ENV: staging
```

Runs of part of the suite (`--grep`, `--project`, `--last-failed`, …) are recorded like the others, with their [test selection](#comparable-runs).

## In the report

Everything below comes from the block `index.html` embeds ([What the report embeds](#what-the-report-embeds)): the report never reads `loupe-history/`. **Without history** (history off, no run recorded yet, or a history that could not be read: one `Loupe: history: …` warning), the report has no history zone at all: no delta, no marker, no filter, no empty card. All of it reads one stream, the stream of the current run, named in words: "staging, CI", "default environment, local", "default environment, IDE".

### Which runs are used

There are two levels, and they do not use the same runs.

- **Run comparisons**, the change since the previous run in the verdict, use the runs that count in [run-level statistics](#what-counts-in-statistics): runs with the current run's [test selection](#comparable-runs), not [never compared](#runs-never-compared), not excluded, outside the IDE. With `history.include: 'all'`, every run.
- **A test's history**, its state, counters and strip, uses **every run where the test ran** (passed, failed or flaky; not skipped, not absent from the run), **except excluded runs**. Runs of other selections, runs never compared and IDE runs count, and are flagged in the strip. With `history.include: 'all'`, excluded runs count too.

The current run joins a test's counters unless it is excluded. Its state is computed in every case, since a state compares the current result with the past.

The report says this in a "What the history states mean" disclosure, on the Overview and in the Tests view, and each run drawn apart in the strip says how it is used: "Run with a test selection other than this run's: used in this test's history, not in run comparisons", "Run never compared (--last-failed): …", "Run recorded without its test selection, by an earlier Loupe: …", "Run from the IDE: …", "Excluded run (staging restored): not used in this test's history".

### On the Overview

The verdict gains a History zone, titled with the stream:

- **The change since the previous run** that counts at run level: "Since the previous run with the same selection (12 Nov, 14:03): pass rate +3 pts · 2 fewer failed tests" (the pass rate is the one of the [report](schema/v2.md#stats): passed / (total − skipped)). A plain run says "Since the previous full run", and with `history.include: 'all'`, "Since the previous run". There is no delta when the current run does not count at run level, or when no earlier run does, and one line says why: "Not compared with earlier runs: this run reran only the tests that failed before (--last-failed), so its tests depend on the run before.", "This run comes from the IDE …", "This run is excluded (reason) …", "No earlier run with this selection in this stream to compare with." ("No earlier full run …" for a plain run).
- **The number of tests in each state** below, each linking to the Tests view filtered on it (`#/tests?history=new-failure`). A count of 0 stays plain text.
- **Notes**, set apart from the rest, when the past is not complete or the report left something out (see [Run-level notes](#run-level-notes)).

### Failure states

A test whose final status in the current run is a failure (failed, timed out or interrupted) gets exactly one state, from its earlier results in the stream as [defined above](#which-runs-are-used):

| State | When |
| --- | --- |
| **New test** | No earlier result (skipped and absent ones do not count), in a stream that has earlier runs. |
| **New failure** | Earlier results exist, and **no failed attempt** in any of them. A flaky result counts as a failure here: one of its attempts failed. |
| **Still failing** | Its most recent earlier result is a failure. |
| **Failed again** | Its most recent earlier result passed (or was flaky), and an earlier one has a failed attempt. |

A passing (or flaky) test whose most recent earlier result failed is **Fixed**. Other passing tests have no state.

A failed attempt is a failed or flaky result. An expected failure (`test.fail()`) passes, as everywhere in the report.

"New failure" never means "first failure": the report reads the last 20 runs of the stream, retention keeps more, and the history starts at the first recorded run. The detail gives the number of results it is based on, the test's own: "New failure: no failure in its last 7 runs in this stream".

**When no state is shown**, one line in the verdict says why, and the Tests view has no History filter:

- "First run of this stream: nothing to compare yet." The stream has no earlier run (other streams may have some). Calling every failing test "New test" would say nothing.
- "Every earlier run of this stream is excluded (with LOUPE_EXCLUDE or in loupe.notes.json); history.include: 'all' counts them." The [notes file](#notes-and-exclusions) is named as `history.notes` sets it, and left out with `history.notes: false`.
- "The earlier runs of this stream could not be read (a newer history format, or unreadable files): nothing to compare." The past exists but is unreadable, so the tests are not called new.

### In the Tests view

- **A marker** under the status of each failing test with a state: its icon and its label ("Still failing"). Like the row's chips, it filters on its state, or removes that filter when it is active. Passing rows are unchanged, Fixed ones included: the History filter finds them.
- **The History filter**, with the other filters: New failure, Failed again, Still failing, New test, Fixed, with the count each would give. In the URL, `history=new-failure,failed-again`, combined like the other filters (OR within the filter, AND across filters). A report without history drops a `history=` parameter from the URL.

Each marker, count and filter value is described by its state's definition for assistive technologies, and the "What the history states mean" disclosure shows the definitions to everyone.

### In a test's detail

A History section, after the test's header and before its attempts, keeps to a few lines:

- the stream, and the test's state as the lead line, larger and bold, with its explanation;
- **the strip** of its results: one cell per run of the window, oldest on the left, then the current run set apart at the end;
- **the counters**, one line, which opens on the rest: the no-retries line and the other streams.

A failing test's state also shows in its header, right after its status, as the Tests view's marker shows it: a neutral chip with its icon and name, a link to the History section, which moves focus to its heading. Like the marker, it never shows Fixed, and nothing shows when no state is shown. States have no colour of their own (sage is passed, red is failures, the other hues are categories): the state stands out by its place, and in the History section by its size and weight.

**The strip** shows each result by its colour and its shape: a tick for passed, a cross for failed, curved arrows for flaky (passed on retry), a dash for skipped, an empty dotted circle for no result (the test was not in that run). A run whose results the test's history does not use (an excluded run) is drawn hollow, with a dashed outline. A run it uses but run comparisons leave out (another test selection or none recorded, a run never compared, an IDE run) has a dot under its cell, and whenever a dot is shown, a line under the strip says what it means: "A dot under a run marks a run that run comparisons leave out: another test selection (or none recorded), a run never compared, or a run from the IDE."

**Choosing a run.** The strip is a list of runs to choose from, "Runs of this test: select one to see its details", one tab stop: the arrow keys move between runs without choosing one, Home and End go to the ends. Each run has a short name, such as "12 November 2026 at 14:03 GMT+1, CI, failed, Timeout", plus one word when it is drawn apart, "excluded", "not compared", "no selection" or "other selection" (dates in the browser's locale, the month written out so screen readers speak it well); never a reason or a note, which are in its details. A click, a tap, Enter or Space chooses a run, focus staying on it. Nothing opens on hover; while no run is chosen, a muted line says "Select a run to see its details." The chosen run has a ring of its own, apart from the focus outline, in both themes and in forced colours, and it alone is announced as selected; the other runs are announced as not selected, as in any list where one item can be chosen. The chosen run's name also ends with ", details shown below", read each time focus comes back to it: screen readers announce such a list's selected state only when it changes, so arrowing away and back to the chosen run would otherwise say nothing about it. The ring shows the same to the eye, so no visible word is added.

**Reading its details.** They come right after the strip, as part of the page, pushing what follows down, so they read in the page's order like any text:

- a heading, "Selected run, {date}", with "(this run)" for the current run;
- its actions, right after the heading: "Copy exclusion for this run" ([below](#copying-an-exclusion-from-the-report)), then Close, last;
- the facts: the date, the result and attempts, the origin, the test selection ("Test selection: npm script regression · app, webhooks · grep @regression", "full run", or "not recorded"), the branch and commit when known, whether the run had uncommitted changes ("yes", "no" or "unknown", with the commit), the run's duration (a test's own duration in a past run is not kept), the category;
- how the run is used, with its reasons and their sources: "Excluded run (staging restored, from loupe.notes.json): not used in this test's history";
- its note, "Note: …", as plain text;
- for a failure, the extract of its first error, shown whole, with no inner scroll: its first lines, about 300 characters. An extract shorter than its message ends with an ellipsis on a line of its own and the line "Only the start of the error is kept." (not for a run recorded before Loupe flagged cut extracts). Without an extract, one line says why: another signature version, an error beyond the extracts the report keeps, or a run whose errors the report left out to stay small ([Size](#size)). For the current run, the line says its errors are in the attempts below.

**Closing them.** Choosing the run again, Close, or Escape closes them, focus back on the run's option. Escape works on the strip, in the details, and while a screen reader's browse mode or caret browsing reads them; it never acts under the narrow sidebar or a dialog. There is no link to older reports yet.

**The counters** are facts side by side, with no score and no threshold: "Failed 5 of the last 20 runs · changed status 9 times · passed on retry 3 times".

- *failed*: results whose final status is a failure;
- *changed status*: changes between consecutive results, from pass to fail or back; a flaky result counts as a pass here;
- *passed on retry*: flaky results, the instability within one run. Shown only when the stream had retries for the test's project;
- *the last N runs*: the results counted, the current run included unless it is excluded.

Both of the first two are needed. A test that passed 15 times then failed 5 times (`✓✓✓✓✓✓✓✓✓✓✓✓✓✓✓✗✗✗✗✗`, broken five runs ago) failed 5 of 20 and changed status once; a test that alternates, with 5 failures among 20, changed status 9 times. Same failure count, opposite diagnoses.

**No retries.** When no run of the window, nor the current run, had retries for the test's project, the detail says "No retries in this stream: only instability across runs can show." A stream without retries cannot show a test passing on retry, so it would otherwise look more stable than it is. A run without the test's project counts as a run without retries.

A project's retries in a run are the largest of its own retries and those of its tests, so retries set in a describe block (`test.describe.configure({ retries })`) count, and so does the largest count of Playwright 1.66 retry rules. Run files hold that value, read at the start of the run. For the current run, the report's `projects[].retries` is Playwright's `FullProject.retries`, which does not see describe blocks: a test of the project retried in this run counts as well. So a project whose only retries are in describe blocks, with no test retried in the first run of a stream, shows the line in that run only.

**Other streams.** The latest result of the test in each other stream, with its date and status: "staging, CI", then the date, then "failed". A stream is an environment and an origin by default ([Streams](#streams)), so the same environment run from the IDE is another stream. "No result" means the test is not in that stream's latest run; only the latest run of each other stream is embedded ([Limits](#what-the-report-embeds)).

### Run-level notes

Notes in the verdict say when the past the report reads is incomplete, or when the report left part of it out. They are notes, not errors:

- **"Loupe's error signatures changed: errors before {date} are not compared."** Runs recorded with another [signature version](schema/history-v1.md#signature-version) stay in the window: their statuses count for the states and counters, only their errors are not compared with the current ones. Their cells in the strip say so.
- **"N earlier run files of this stream could not be read (a newer history format, or unreadable files): the window is shorter."** Files written by a newer Loupe (after a downgrade), corrupt or unreadable files of the stream. The states are still shown, on the runs that are left. When no run is left, the verdict says it instead of showing states ([above](#failure-states)).
- **"loupe.notes.json could not be read: its entries are ignored (see the run output)."** The [notes file](#notes-and-exclusions) is invalid; the run's warning says why. Nothing for a file that is absent, read, or turned off.
- **"To keep the report small, this history leaves out …"**, at the top of the history, on the Overview and in a test's History section, when the history was too large to embed whole ([Size](#size)).

## Run id

The run id is the key of a run in the history. It is:

- in a CI that gives a run id, `<provider>-<CI run id>-<content hash>`, for example `github-actions-11893456-9c0e1f2a`. The CI run id comes from `GITHUB_RUN_ID` (GitHub Actions), `BUILD_BUILDID` (Azure Pipelines), `CI_PIPELINE_ID` (GitLab), `CIRCLE_WORKFLOW_ID` (CircleCI), `BUILD_TAG` (Jenkins), `BITBUCKET_BUILD_NUMBER` (Bitbucket Pipelines), `BUILDKITE_BUILD_ID` (Buildkite) or `TRAVIS_BUILD_ID` (Travis CI);
- for a merge outside CI, `merge-<content hash>`;
- otherwise a random UUID.

The content hash is 8 hex characters over the test ids and their attempts' start times. Re-running only the merge job on the same blobs gives the same id, so it rewrites the same file instead of adding a run; a real re-run of the tests gives another one. The jobs of a matrix sharing one CI run id get different ids.

The run file also keeps the report's own `run.id` (a random UUID, as in `report.json`), the link from a run to its report.

## Notes and exclusions

A run can be set apart in two ways: **at launch**, with `LOUPE_EXCLUDE`, or **after the fact**, in `loupe.notes.json`, which can also attach a note to a run. Both name the run by its [run id](#run-id). An excluded run stays in the history and in the report, drawn hollow in the strip, but no longer counts ([What counts in statistics](#what-counts-in-statistics)).

### Excluding a run at launch

```sh
LOUPE_EXCLUDE="staging database restored during the run" npx playwright test
```

The run is recorded as excluded, with that reason (trimmed, at most 200 characters; an empty value is ignored). The reason is masked like the rest of the report: a [`redact.env`](config.md#secret-redaction) value or your home directory in it does not reach the file.

**Undoing it.** The reason is in the run file, which Loupe never rewrites, and the notes file can exclude a run but not bring one back. `history.include: 'all'` counts every excluded run again. To undo one exclusion, delete that run's file, `loupe-history/runs/*-<run id>.json.gz`: the run then leaves the history entirely.

### The notes file

`loupe.notes.json` excludes runs, or attaches notes to them, after the run. You write it, and you commit it: unlike `loupe-history/`, it belongs in the repository.

```json
{
  "notesVersion": 1,
  "runs": [
    { "run": "github-actions-11893456-9c0e1f2a", "exclude": "Staging was down (VPN)" },
    { "run": "6f1c2b9e-8d3a-4c5b-9e7f-1a2b3c4d5e6f", "note": "First run after the auth refactor: login timeouts expected" }
  ]
}
```

- **Where**: next to the Playwright config, or wherever [`history.notes`](config.md#history) says, relative to the config. It does not follow `history.dir` or `LOUPE_HISTORY_DIR`: the history may live in a CI cache, the notes file is versioned. `history.notes: false` turns it off.
- **When**: Loupe reads it once, when a run starts. An entry applies **from the next run**: the report is static, and a run already reported does not change. Run files are never rewritten, so removing an entry undoes it from the next run.
- **What an entry does**: `exclude` has the effect of `LOUPE_EXCLUDE`, with its reason; `note` is free text, shown in the run's details as "Note: …", as plain text, and excludes nothing. An entry can have both. Several entries for one run are joined.
- **Lenient where people and their tools are**: a UTF-8 byte order mark (Notepad writes one), CRLF line ends, and a trailing comma before `]` or `}` (what pasting an entry last leaves) are accepted. Anything else that is not JSON (comments, single quotes) makes the file invalid.
- **Never stops a run**: an invalid file is ignored whole, with one `Loupe: history: …` warning giving the line and column of a syntax error, and one note in the verdict. An invalid entry is ignored, the others used.
- **Masked like the report**: reasons and notes go through the redaction (`redact.env` values, home directories), then are cut to 200 and 300 characters.

In the report, a run excluded by the file says where its reason comes from: "Excluded run (Staging was down (VPN), from loupe.notes.json)". A run excluded both ways gives both reasons, each with its source. Every text names the file as `history.notes` sets it. The format, field by field, is in [`schema/notes-v1.md`](schema/notes-v1.md).

### Copying an exclusion from the report

Two buttons, "Copy exclusion for this run", copy what to add to the file, with the run's id and a `<reason>` to replace:

- in the **Run details** card on the Overview, for the current run;
- in a test's history, in the **selected run's details**, for that run (any run of the window, or the current one).

The text next to each button says where it goes, from what the run knew of the file:

- a file exists: one entry, ending with a comma, and "Paste it after "runs": [ in loupe.notes.json and commit it: it applies from the next run.";
- no file yet: a whole file, and "Save it as loupe.notes.json next to the Playwright config and commit it: it applies from the next run.", or, when `history.notes` names a path with a folder, "Save it as e2e/team-notes.json, relative to the Playwright config's folder, and commit it: it applies from the next run."

There is no button with `history.notes: false`, nor for the current run when it is not recorded (a shard writing a blob, a run where no test ran). Without clipboard access, a dialog shows the text to copy by hand.

### Cleaning up the file

An entry whose run is not in the window is ignored without a word: runs of other streams and machines are normal, and so are runs the [retention](#retention) removed. Those do no harm, but they never come back: remove their entries when you tidy the file. A run is still kept while a file under `loupe-history/runs/` ends with `-<run id>.json.gz`.

## What counts in statistics

Every recorded run is a data point for its tests. At the level of runs (pass rate of the stream, run trends), these runs are left out by default, and flagged:

- runs of another [test selection](#comparable-runs) than the current run's, and runs [recorded without one](#runs-recorded-without-a-selection);
- runs [never compared](#runs-never-compared) (`--last-failed`, interrupted, …);
- excluded runs, at launch or in the [notes file](#notes-and-exclusions);
- `ide` runs.

`history.include: 'all'` counts them too. A test's own history uses more runs than that: see [Which runs are used](#which-runs-are-used).

## What the report embeds

`index.html` embeds data derived from the history, never the run files themselves, in its own block, separate from `report.json` (which does not change):

- for each test of the report, its **last 20 results in the current stream**: the status, the outcome of each attempt, and which error each failure had (an index that tells identical errors apart, not the signature itself);
- the metadata of those 20 runs (date, status, duration, origin, scope and its reasons, test selection, npm script and why the run is never compared, exclusion, commit, branch, uncommitted changes (when known), counts, retries of each project; each distinct selection once), and what the [notes file](#notes-and-exclusions) says about each: its exclusion reason and its note;
- the origin, exclusion reason and [run id](#run-id) of the current run (no id when the run is not recorded), how many run files of the window could not be used (written by a newer Loupe, corrupt), and whether the notes file was read, and where it is, relative to the Playwright config's folder;
- the **latest result of each test in every other stream**: the status in the newest run of that stream;
- the category of each distinct error of the window, and the extract of the 300 most recently seen.

The data comes from the runs and the notes file read when the run starts, never from the run itself. Its size has a budget ([Size](#size)). The format is in [`schema/history-v1.md`](schema/history-v1.md#embedded-history).

Limits:

- **Other streams show only their latest run.** A test that is missing from that run (it was filtered out, or added since) shows "no result" for that stream, even when an older run of the stream has a result for it.
- **Signatures are compared within one algorithm version.** When a Loupe release changes how signatures are computed, the runs recorded before it keep their statuses in the window, but their errors are not compared with new ones. The current version is in [`schema/history-v1.md`](schema/history-v1.md#signature-version).
- **Signatures also depend on your redaction.** Adding a variable to `redact.env` changes the signature of the messages that contain its value: those failures look new once.

## Size

The history `index.html` embeds has a **byte budget**: the larger of 40,000 bytes and 8 bytes per test of the report, measured gzipped: 40 kB up to 5,000 tests, 160 kB at 20,000. It is not configurable.

Most histories stay well under it. At 5,000 tests and 20 runs, a window of ordinary runs (a few broken and flaky tests, an incident now and then) takes about 8 kB, and one with an incident in every run, hundreds of tests failing in cascades, under 30 kB. These sizes come from a model shaped on real incident days; how many tests break and how often are estimates until Loupe has real history data to check them on.

**When the history would be larger**, Loupe leaves parts out, in this order, each only as far as needed, and the next only when leaving all of one out is not enough:

1. the text of the oldest errors (the extracts);
2. the errors of the oldest runs: their statuses stay, their errors are not shown or compared;
3. the other streams with the oldest latest run;
4. the oldest runs.

Nothing left out shows anywhere else in the report, and the report says what is missing:

- one note at the top of the history, on the Overview and in a test's History section: "To keep the report small, this history leaves out the error details of runs started before 3 November 2026 at 14:03 CET, and 2 other streams." The date is exact, with its time;
- in a selected run whose errors were left out: "Error details of this run were left out to keep the report small." Never "no error": the run failed, the report just does not keep why;
- for a missing extract: "Error text not kept: to keep the report small, the report keeps the text of the 40 most recently seen errors.";
- under the other streams: "2 other streams were left out to keep the report small: those with the oldest latest runs.";
- on the Overview, when runs were left out, since a test's state can change: "States use only the runs kept: a test whose earlier failures were all in the 3 oldest runs reads as "New failure"."

If even the newest run alone is over the budget, the report embeds no history and the run prints one `Loupe: history: the history was too large to embed (…)` warning. One run without errors takes about a byte per test, so only an unusual run reaches it (thousands of projects, for example).

## Privacy

The guarantee of the report extends to the history: **your home directory and the values of `redact.env` never appear in clear in the run files Loupe writes**, as in `report.json` and `index.html` ([Security](../README.md#security)). The run file is built from the report after it is redacted and its paths rewritten: an extract is a prefix of a message that is already masked.

**The test selection is masked before its id is computed.** Grep patterns, file filters, project names, test lists and the npm script label go through the same redaction as the report (home folders become `~`, `redact.env` values and secret URL parameters `[redacted]`), so the id holds no secret, and two machines with different home folders give the same id ([A selection id is kept as written](#a-selection-id-is-kept-as-written)).

**The redaction is replayed on read.** Before a report embeds anything read from the history, the extracts, exclusion reasons and selections go through the current redaction again (the notes file is read whole on every run, and masked the same way), `redact.env` values and home directory included. A value you add to `redact.env` after a run was recorded is masked in the next report: wherever it is whole in an extract or a reason, and, when it runs across the cut of an extract (300 characters) or of a reason (200), the start of it that the cut kept. At the end of a cut text, any end that is the start of a `redact.env` value, even a single character, becomes `[redacted]`: no character of the value stays. The cost is an occasional `[redacted]` at the end of a cut extract whose last characters happen to start a value. The home directory needs no such rule: it was masked on the machine that recorded the run, before the cut.

**The run files keep what they were written with.** Files written before you added a variable to `redact.env` still hold its value in clear in `loupe-history/`: Loupe never rewrites a recorded run. The report is safe, the folder is not. **When in doubt, delete the history folder**: a later run starts a new one, and nothing else depends on it.

The history folder is meant to stay on the machine or in your CI's cache, not to be published: it is outside the report folder, and its `.gitignore` keeps it out of git.

**The guarantee covers the files Loupe writes**: `report.json`, `index.html` with the history it embeds, and the run files. Not the terminal: a `Loupe: history: …` warning names folders as you need them to find them, relative to the working directory, and absolute when the folder is on another Windows drive or quoted from a file system error. It never prints a `redact.env` value or the content of the [notes file](schema/notes-v1.md#privacy).

## Test identity after a restructure

A test is followed across runs by its [id](schema/v2.md#test-id): its project, file, `describe()` titles and title. **Renaming or moving any of them makes a new test**, with no past: the old id stays in the history until retention removes it. There is no rename detection.

## Format versions

The run file has its own version, `historyVersion`, independent from the report's `schemaVersion`. A file with a newer `historyVersion`, written by a later Loupe, is skipped when reading (one warning) and never rewritten. Retention still applies to it, from its name, like any run file. See the [versioning policy](schema/history-v1.md#versioning-policy).

## Keeping the history in CI

On a CI runner, the folder disappears with the job unless it is saved and restored between runs (a cache or an artifact). Recipes for GitHub Actions and Azure Pipelines come with a later release. Until then, the history accumulates on machines that keep their workspace: your own machine, or a self-hosted runner.
