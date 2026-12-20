# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Before 1.0, minor versions may contain breaking changes. The JSON report has its own version (`schemaVersion`), see [`docs/schema/v2.md`](docs/schema/v2.md#versioning-policy).

## [Unreleased]

The JSON report moves to `schemaVersion` 2 (see Changed). Run history is a second contract, with its own `historyVersion` (1), and the notes file a third, with its own `notesVersion` (1).

### Added

- **Run history, recorded by default, locally and in CI.** Each run adds one gzipped file to `loupe-history/`, next to the Playwright config and outside the report folder, and the next report shows the recent past of its tests. No change to your tests, no configuration, no server, no network call. See [Run history](docs/history.md).
  - **What is recorded**: per run, its status, duration, origin (`local`, `ci`, or `ide` for the VS Code extension, UI mode and watch mode), environment, scope, test selection, git commit and branch, whether the working tree had uncommitted changes (when known; files without it read as unknown), and counts; per test, its status, the outcome of each attempt and, for each failed attempt, the error signatures, the category, the location and the first lines of the message (about 300 characters). No screenshot, video, trace or stack. Format: [`docs/schema/history-v1.md`](docs/schema/history-v1.md).
  - **Streams and retention**: runs are compared within a stream, environment and origin by default (`history.stream.key`), so local runs never shift CI trends. Each run keeps the 200 newest runs of its own stream (`retention.maxRuns`) and removes runs older than 90 days in every stream (`retention.maxAgeDays`).
  - **Runs are compared by their test selection.** At run level, two runs are compared only when they are in the same stream and have the same `run.selection` id: the same projects, grep, file filters and other selecting options, read from the command line and the config, normalised so that the same command gives the same id on every machine and OS, in any order. Nothing to declare. A plain `playwright test` is compared with plain runs. At test level, every run of the stream counts, whatever its selection. See [Comparable runs](docs/history.md#comparable-runs).
    - **Never compared at run level**, whatever their selection, and still counted at test level: `--last-failed`, `--only-changed`, `test.only`, an option unknown to Loupe, an interrupted or timed-out run, a run stopped by `maxFailures`, a run whose command line could not be read, and `LOUPE_RUN_SCOPE=partial`. A run whose setup project failed stays comparable.
    - **The npm script** that started the run (`npm_lifecycle_event`) is shown as a label, never part of the id. The docs advise writing scripts as `playwright test …`, without `npx` (which hides the name), and with double quotes (single quotes reach Playwright under `cmd.exe`).
    - **Merged runs** are compared by their projects only, with merged runs: `merge-reports` sees no command line. Merge jobs over the same projects with differently filtered shards need a stream each, for example their own `LOUPE_ENV`.
    - **Run files without a selection**, written before it was recorded, are never compared at run level and still count at test level. A selection id is kept as written: a value added to `redact.env` later starts a new series of comparable runs.
  - **Never recorded**: `--list`, a run where no test ran, a shard that writes a blob report. `merge-reports` records the merged run: set `LOUPE_ENV` on the merge job. Re-running the merge job alone rewrites the same file.
  - **`LOUPE_EXCLUDE="<reason>"`** records the run as excluded from run-level statistics, with that reason. Runs of another test selection, runs never compared, excluded and `ide` runs are left out of run-level statistics by default; `history.include: 'all'` counts them, and the verdict then compares with the newest earlier run.
  - **In the report**, read only from what `index.html` embeds, and absent without history (no empty zone). See [In the report](docs/history.md#in-the-report).
    - **Two levels.** Run comparisons use runs with the current run's test selection, not excluded, outside the IDE. A test's history uses every run where it ran except excluded ones: runs of other selections, runs never compared and IDE runs count, with a dot under their cell in the strip and a line under it saying what the dot means. `history.include: 'all'` uses every run at both levels.
    - **Overview**: the verdict shows the change since the previous run of the stream with the same selection ("Since the previous run with the same selection", "the previous full run" for a plain run; pass rate in points, failed tests), or one line saying why there is none (this run never compared, saying what happened and why it prevents a comparison: "Not compared with earlier runs: this run stopped at the global timeout, so its results are incomplete."; from the IDE or excluded; no earlier run with this selection), and how many tests are in each state, each opening the filtered Tests view.
    - **States** of a failing test: New test (no earlier result, in a stream that has earlier runs), New failure (no failed attempt in its earlier results, flaky ones included), Still failing (its last earlier result failed), Failed again (its last earlier result passed, an earlier one failed). A passing test whose last earlier result failed is Fixed. When nothing can be compared (first run of the stream, every earlier run excluded or unreadable), no state is shown and one line says why. A "What the history states mean" disclosure gives the definitions; every marker, count and filter value is described by its definition for screen readers.
    - **Tests view**: a marker with the state's icon and label on failing rows, and a History filter, `history=new-failure,…` in the URL.
    - **Test detail**: a compact History section led by the state, a strip of the last 20 results then the current run (status by colour and shape; runs left out or flagged drawn apart; see the selected run's details below, which give each run's test selection), counters as facts with no score ("Failed 5 of the last 20 runs · changed status 9 times · passed on retry 3 times", the retry counter only when the stream had retries), "No retries in this stream: only instability across runs can show" when no run had retries for the test's project (retries set in describe blocks and Playwright 1.66 retry rules count), and the latest result in each other stream, named in words ("staging, CI").
    - **Notes** when the past is incomplete: runs recorded with another signature version (their statuses count, their errors are not compared), and run files of the stream that could not be read.
    - About 12.6 kB gzipped of renderer code, test selections included: the renderer is 97,020 B gzipped, against 84,379 B without history (desktop). Computing the states for 5,000 tests takes 13 to 17 ms at load in Chromium (Ryzen 7 5700X desktop).
  - **Embedded in `index.html`**, in a block of its own, not in `report.json`: each test's last 20 results in the current stream, the metadata of those runs (retries of each project, scope reasons, the npm script and the reasons never to compare, and uncommitted changes when known, included), each distinct test selection of the window once, the origin and exclusion of the current run, how many run files could not be used, each test's latest result in the other streams, what the notes file says about each run, and the category of each distinct error of the window and the extracts of the 300 most recently seen. Kept under a byte budget (below).
  - **Privacy**: the home directory and `redact.env` values never appear in clear in the run files, as in the report. The current redaction is replayed on everything read back, so a value added to `redact.env` later is masked in the next report, even when it runs across the cut of an extract or a reason: the start the cut kept is masked too. The run files written before keep it, so delete the history folder when in doubt. Exclusion reasons and notes are masked whole, then cut.
  - **Never stops a run**: a corrupt or unreadable file, a file from a newer Loupe, a folder that cannot be written, a file another run removed: one `Loupe: history: …` line on stderr, and the report is written as without history. On Windows, a run file another process holds is skipped during pruning and removed by the next run.
  - **Configuration**: `history: false` or `LOUPE_HISTORY=off` turns it off; `history.dir` or `LOUPE_HISTORY_DIR` moves the folder. A folder set explicitly that overlaps `outputFolder` stops the run with a config error; when the overlap comes from the default folder (an `outputFolder` of `.` or above), history is off for that run with one warning, so a config that worked on 0.3.x keeps working. See [History](docs/config.md#history).
  - **Kept out of git**: Loupe writes a `.gitignore` containing `*` in the history folder when it creates it; your own `.gitignore` is not touched. On a CI runner, the folder lasts only as long as the workspace: recipes to keep it between runs come in a later release.
- **Exclude runs and give them notes after the fact, in `loupe.notes.json`.** A file next to the Playwright config, which you commit, read once when each run starts: `{ "run": "<run id>", "exclude": "<reason>" }` has the effect of `LOUPE_EXCLUDE`, `"note"` attaches free text to the run. Run files are never rewritten, so an entry applies from the next run, and removing it undoes it. A UTF-8 byte order mark, CRLF and a trailing comma are accepted; an invalid file never stops a run (one warning with the line and column, one note in the verdict, its entries ignored), an invalid entry is ignored alone. Reasons and notes are masked like the report, then cut to 200 and 300 characters. The report says where each exclusion comes from ("Excluded run (Staging was down, from loupe.notes.json)", both reasons when a run is excluded both ways) and shows a run's note in its details. `history.notes` moves the file or turns it off (`false`). See [Notes and exclusions](docs/history.md#notes-and-exclusions) and [`docs/schema/notes-v1.md`](docs/schema/notes-v1.md).
- **"Copy exclusion for this run"**, in the Overview's Run details card for the current run, and in a selected run's details for that run: the entry to add to the notes file, with a `<reason>` to replace, and where it goes: "Paste it after "runs": [ in loupe.notes.json and commit it: it applies from the next run.", or, without a file yet, a whole file to save next to the Playwright config. No button with `history.notes: false`, nor for a current run that is not recorded. Without clipboard access, a dialog shows the text.
- **A selected run's details, in the page.** A test's strip is a list of runs to choose from, "Runs of this test: select one to see its details": one tab stop, the arrow keys, Home and End move without choosing, and each run has a short name, such as "12 November 2026 at 14:03 GMT+1, CI, failed, Timeout", the month written out so screen readers speak it well. Choosing a run (a click, a tap, Enter or Space) marks it alone as selected, ends its name with ", details shown below", read each time focus comes back to it (screen readers announce a list's selected state only when it changes), and opens its details right after the strip, as part of the page: a heading "Selected run, <date>", its actions (the copy button, then Close), the facts, how the run is used with its reasons and their sources, its note, and its error extract whole, with no inner scroll. An extract the run file shortened ends with an ellipsis on its own line and "Only the start of the error is kept." Choosing it again, Close or Escape closes them, also while a screen reader reads them, never under the narrow sidebar or a dialog. Nothing opens on hover; a muted "Select a run to see its details." shows while none is chosen.
- **A failing test's state in its detail header**, right after its status, as the Tests view's chip: a link to the History section, where the state now leads, larger and bold. States have no colour of their own.
- **A byte budget for the embedded history**: the larger of 40 kB and 8 bytes per test, gzipped. A history of ordinary runs takes about 8 kB at 5,000 tests, one with an incident in every run under 30 kB (estimates on a calibrated model until real history data exists). Over the budget, the report leaves out the oldest error texts, then the errors of the oldest runs, then the other streams, then the oldest runs, only as far as needed, and says so: a note at the top of the history ("To keep the report small, this history leaves out the error details of runs started before 3 November 2026 at 14:03 CET"), "Error details of this run were left out to keep the report small" in a run's details (never "no error"), the number of error texts kept, the streams left out, and a note on the Overview when runs were left out, as states can change. See [Size](docs/history.md#size).

### Changed

- **JSON report, schema v2** (`schemaVersion: 2`). A consumer of `report.json` from 0.3.x now sees `schemaVersion` 2 and two new, always present fields, `run.selection` and `run.git.dirty`. Nothing else in the shape changes: a v1 reader works on a v2 report once it accepts version 2 and ignores both. See the [changes from v1](docs/schema/v2.md#changes-from-v1).
  - `run.selection` records what chose the tests of the run, read from the `playwright test` command line and the config. That is the requested projects, `--grep` and `--grep-invert`, the config's top-level `grep`, file filters, test lists, `--browser`, `--no-deps`, `repeatEach`, the shard and the config file's name. It is normalised so that the same command gives the same selection on every machine and OS, and it has an id. It also says why a run is never compared at run level (`notComparable`): `--last-failed`, `--only-changed`, `test.only`, an option unknown to Loupe, an interrupted or timed-out run, a run stopped by `maxFailures`, or a run with no command line to read. It is masked like the rest of the report before its id is computed.
  - **The schema docs move to v2; v1 stays, frozen.** The documentation is [`docs/schema/v2.md`](docs/schema/v2.md) and the JSON Schema [`docs/schema/report-v2.schema.json`](docs/schema/report-v2.schema.json), whose `$id` is `https://raw.githubusercontent.com/qartisan/playwright-loupe/main/docs/schema/report-v2.schema.json`. [`docs/schema/v1.md`](docs/schema/v1.md) and [`docs/schema/report-v1.schema.json`](docs/schema/report-v1.schema.json) stay at their URLs, as released in 0.3.3, and are no longer updated, so the v1 `$id` and the links of earlier releases keep working. Neither file ships in the package.
  - `run.git.dirty` says whether the working tree had uncommitted changes when the run started (`true` / `false`), or `null` when Loupe cannot tell: never `false` then. Loupe reads it itself, with a read-only `git status` across the whole repository, at the start of the run, before the first test: modified, staged and untracked files count, ignored files and what the run writes (each project's `outputDir`, Loupe's report and history folders, the `html` and `blob` reporters' folders) never do. Only whether git printed anything is read: no file name, path or change reaches any file Loupe writes or its output. `null` without git, outside a repository, after 2 seconds, with `git.local: false`, under `merge-reports`, and when the report's commit is not the local `HEAD`. Playwright's `captureGitInfo.diff` is never read: it does not tell. See [Uncommitted changes](docs/schema/v2.md#uncommitted-changes).
  - **Exported types.** The type names of 0.3.x are kept. `LoupeReport['schemaVersion']` is now `2`, so TypeScript rejects code that compares it with `1`. `Run` gains `selection`, and `Run['git']` gains `dirty`. `Selection`, `SelectionPattern`, `SelectionSource` and `PatternOrigin` are new.
- **The header pill shows the run's test selection**, instead of its partial scope: "Selection: regression · app, webhooks · grep @regression", the npm script first, long parts cut ("a, b +3", "2 files", an ellipsis), "Selection" alone on narrow headers. A plain run, and a merged one, have no pill. It still opens the run details.
- **Run details gain a fourth group, "Test selection"**, across the card: every part of the selection, each grep with where it comes from (command line or config), whether the run is compared with earlier runs or why never, and the id. The Run group's Scope row shows only when the selection could not be read: elsewhere the selection says it, whole.
- **"Uncommitted changes: yes / no / unknown"**, in the Code group of Run details and in the details of a run selected in a test's strip, after the commit and only with it: whether the run's working tree had uncommitted changes when it started (`run.git.dirty`). "unknown" when Loupe could not tell, or a run file written before it was recorded does not say. Plain text, nothing in the header.
- **Two new warnings on stderr**, one line each: an option of `playwright test` Loupe does not know (its name, never its value), and a run whose test selection could not be read (no `playwright test` command line, outside the VS Code extension, UI mode and watch mode).

### Fixed

- **On Travis CI, the report had no commit or branch** unless Playwright's own git information was on: Loupe detected Travis CI but never read its variables. It now reads `TRAVIS_COMMIT`, and the branch from `TRAVIS_PULL_REQUEST_BRANCH`, else `TRAVIS_BRANCH`. There is still no remote: Travis CI gives the repository without its host ([Git and CI detection](docs/schema/v2.md#git-and-ci-detection)).
- **`-gv` on Playwright 1.52 and 1.53 was read as `-g v`**, a grep `v` followed by a file filter, so a run with `-gv @flaky` was reported partial for a file filter it did not have. There `-gv` is `--grep-invert`, as Playwright reads it; from 1.54 it is `-g v` on both sides.
- **Arguments after `--` made a run partial on Playwright 1.61 and later** (`file-filter`), where Playwright drops them and runs every test file. They still count as file filters before 1.61, as there they are.
- **An option Loupe does not know** (from a Playwright newer than this Loupe) made the token after it a file filter. The run is now partial with a reason of its own, `unknown-option` ("option unknown to Loupe"), and the token is no longer taken for a file filter.
- **The test detail showed a prefixed tag twice**, in its Tags row (`@layer:api`) and as its dimension (Layer `api`). A tag a dimension takes now shows only as that dimension's value, as in the filters and the Tests view chips. The search still matches the raw tag.
- **The test detail's two rerun buttons read almost the same**, and the second one's label grew with the projects ("Copy rerun command · 2 failed tests in this file, in chromium-a, chromium-b"). They are now a group, "Copy rerun command:", whose buttons show only their scope ("This test", "2 failed tests in this file"), with complete accessible names; the projects are in the second button's description and tooltip.
- **Some command-line options made a full run `partial`.** Run scope did not know `--add-reporter` (Playwright 1.63), `--last-failed-file` (1.61), `--run-agents` (1.60), `-G` (1.61, short for `--grep-invert`) and the optional values of `--shuffle` (1.64) and `--debug` (1.60), so it took their value for a file filter: `--add-reporter dot` alone reported a `partial` run with the reason `file-filter`, which history leaves out of run-level comparisons. `-Gsmoke` was missed as a grep and left the run `full`. Loupe now knows every `playwright test` option since 1.52, and a test reads the help of the installed Playwright so that CI on the latest release catches the next new option.
- **The test detail's source frame had no name**: Tab reached it, as it scrolls sideways, and a screen reader announced only "start of code". It is now a region named after its file and line ("Source, basics.spec.ts, line 38"), with one tab stop and a focus ring, and only while it actually scrolls. The message, the stack and the output wrap and never scroll: they stay as they were.

## [0.3.3] - 2026-11-17

No change to the JSON shape: `schemaVersion` stays 1.

### Security

- **A secret or a home directory running across the cut of a long output could stay partly in clear.** A report keeps the first 32,768 characters of each attempt's stdout and stderr. The cut came before the masking, so a `redact.env` value or a home directory that started before character 32,768 and ended after it was only partly there when masking ran, and no longer matched: its first characters stayed in `stdout.text` or `stderr.text`, in `report.json` and in `index.html` (`S3cr3tTokenV` for `S3cr3tTokenValue0123456789`, `-L/home/som` for `-L/home/someuser/lib`). Outputs are now masked whole, then cut: the 32,768 characters kept are the start of the masked output. Affects 0.1.2 to 0.3.2 for `redact.env` values, 0.1.8 to 0.3.2 for home directories; only outputs longer than 32,768 characters, with such a value at the cut. URL parameters with a secret-looking name were already masked when cut. An output that masking brings under the limit is now kept whole (`truncated: false`). Outputs are masked one at a time, as they are collected, so the report never holds more than one whole output; masking a long output whole takes about 20 ms per MB on a recent desktop.

### Fixed

- **An output that masking made longer than 32,768 characters broke the schema.** A `[redacted]` marker is longer than a short `redact.env` value, so an output cut to 32,768 characters could grow past them once masked, and `stdout.text` or `stderr.text` exceeded the `maxLength` of [`report-v1.schema.json`](docs/schema/report-v1.schema.json). The cut now comes after the masking: an output never exceeds 32,768 characters. Affects 0.1.2 to 0.3.2.

## [0.3.2] - 2026-11-12

No change to the JSON shape: `schemaVersion` stays 1.

### Security

- **On Windows, home directories in stack frames converted by Playwright were left in clear.** Playwright rewrites a `file://` stack frame itself, with `\` separators, without the drive of a POSIX path and without the leading `\\` of a share: `\home\<name>\…`, `\mnt\<drive>\Users\<name>\…`, `wsl.localhost\<distro>\home\<name>\…`. Loupe did not recognize these forms. They stayed in `errors[].stack` and `steps[].error.stack`, in `report.json` and in `index.html`, and in the names of attachment files under `data/`. Affects 0.1.8 to 0.3.1, on Windows only.
  - Who is exposed: a project opened from a WSL or UNC share (`\\wsl.localhost\Ubuntu\home\<name>\…`) with ES module tests, whose frames show the user's own name; and any project using a dependency built on Linux or macOS whose source maps point to `file:///home/<author>/…`, a name usually public already.
  - Not affected: homes in the usual Windows form, `C:\Users\<name>`, were always masked, on any drive, in any case, with either separator.
  - Now masked: `\home\<name>`, `\Users\<name>`, `\var\home\<name>`, `\root`, `\mnt\<drive>\Users\<name>`, `\<drive>\Users\<name>` (MSYS), `\cygdrive\<drive>\Users\<name>`, and `wsl$` and `wsl.localhost` shares without their `\\`. A root dir on a share is also recognized without its `\\`, so frames under the project become relative. A Windows long path of another user, `\\?\C:\Users\<name>\…`, is masked too. See [Paths in text](docs/schema/v1.md#paths-in-text), with two accepted false positives and one remaining limit (a non-WSL UNC home outside the root dir).
  - **If your project is opened from a WSL or UNC share, regenerate its reports with 0.3.2, and treat reports written for it by 0.1.8 to 0.3.1 as possibly holding your user name; do not publish them.** Reports already written are not rewritten.
  - The check run by the demo and README screenshot scripts before a report is published (`scripts/home-paths.mjs`) now finds these forms too.

## [0.3.1] - 2026-11-09

No change to the JSON shape: `schemaVersion` stays 1.

### Fixed

- **With Playwright 1.65, `playwright test --list` stopped with "onlyFailures is not a known option".** Playwright 1.65 gives every reporter `onlyFailures: false` under `--list`, and Loupe rejected it as an unknown option. All versions up to 0.3.0 are affected; real runs and `merge-reports` are not. Loupe now ignores it under `--list`, and warns that the report keeps every test when it is set inline in another mode ([Validation](docs/config.md#validation)).
- **An unknown key in the inline reporter options no longer stops the run**, so a key a later Playwright adds cannot either. It is ignored with one `Loupe: …` line on stderr for the run, naming every unknown key and the closest known option. Invalid values of known options, and anything invalid in `loupe.config.ts` or the environment variables, still stop the run.

## [0.3.0] - 2026-11-03

No change to the JSON shape: `schemaVersion` stays 1.

### Added

- **Open a trace in one click: `traceViewer: 'bundled'`**, off by default (`LOUPE_TRACE_VIEWER` overrides it). Loupe copies the Trace Viewer of your project's Playwright into `trace-viewer/` in the report folder, and each trace card gets an "Open in Trace Viewer" button, before "Copy trace command" and "Download trace". The trace opens in a new tab, from the report's own origin: Loupe ships no viewer, nothing is loaded from the Internet, and no request leaves that origin. See [Trace viewer](README.md#trace-viewer).
  - Needs Playwright 1.61 or later, the first viewer that does not contact hosts of the traced page ([known issues](docs/support.md#known-playwright-issues)). Below it, or when the viewer cannot be found or copied, the report is written without it, with one `Loupe: …` line on stderr. The option never fails a run.
  - The button appears only when the report is served from a secure context: over `https://`, or over `http://` from `localhost` or `127.0.0.1`. `npx playwright show-report <report folder>` serves it that way today, as a convenience Playwright does not promise.
  - Adds about 1.7 MB to the report folder (about 0.5 MB compressed), only for a run with at least one trace. `trace-viewer/` is removed at the start of every report, with the option on or off.
  - Under `merge-reports`, the viewer is the merging Playwright's; one warning when it is older than the blob reports.
  - Limits: a report published without `trace-viewer/` shows a button that leads nowhere, and after a report is republished to the same URL, a returning browser may keep the old viewer for a few opens or reloads.
  - `index.html` gains a `traceViewer` presentation setting, outside the data contract ([Renderer settings](docs/schema/v1.md#renderer-settings)).
- The [live demo](https://qartisan.github.io/playwright-loupe/) opens its traces in the bundled viewer.

## [0.2.1] - 2026-11-02

No change to the JSON shape: `schemaVersion` stays 1.

### Fixed

- **Rerun commands could target a different test when Playwright recorded a wrong test line** ([known issues](docs/support.md#known-playwright-issues)), or find none. They now select tests by project, file and title, with no line, and still work when lines have moved: `npx playwright test tests.login.spec.ts --project=chromium -g "^ *chromium tests.login.spec.ts logs in$"`.
- With correct lines too, a rerun command no longer reruns every test declared on the same line (tests built in a loop), no longer matches another file whose name contains the same text, and no longer finds nothing for a path with regex characters (`tests/[id]/(group)/a+b.spec.ts`).
- Rerun commands for several projects are now one command: `&&` skipped the later commands as soon as one failed, which is likely when rerunning failures, and PowerShell 5.1 rejects it.
- A test whose title, file or project holds a secret from `redact.env` can be rerun: the command matches any text in place of `[redacted]`. That also selects other tests differing only there, in the same file and project.
- **A test whose title holds a path can be rerun.** Up to 0.2.0, the command held the shortened title: it found no test, or another test that really had that title. It now finds the right test. A home directory reads `~` in the report, so the command matches any text in its place, in `-g` and in `--project`. A title really containing `~` is read the same way. That also selects other tests differing only there, in the same file and project, or in other projects for a `~` in a project name.

- **A home directory could stay in clear in `report.json` and `index.html`, since 0.1.8.** In messages and outputs, after `:` (`PATH=/home/me/bin:/home/me/.local/bin` kept the second one); in every field, in WSL paths (`/mnt/c/Users/me/…`) and with spaced names in other machines' paths (`/home/bob and /home/bob/x` kept `bob`). Also found: Windows paths with escaped separators, as `expect` and `JSON.stringify` print them (`C:\\Users\\me`); the real home after a word character or inside a URL (`-L/home/me/lib`); stack frames on a WSL drive (`../../Users/me/x.js`); lists (`/home/bob,/home/bob/x`); code snippets; the file name of an attachment whose name holds a home directory (`home-me-x.txt`, now `attachment.txt`); and the dimension built from a tag with a home directory before its first `:` (`@/home/me/x:y` kept it as a key of `tests[].dimensions`, which no longer matched the dimension's name, and `@C:\Users\me\x` as the value of a dimension named `C`). The home directory of the machine writing the report now never appears in clear in those two files, whatever surrounds it. Homes of other machines are masked in more forms (`/mnt/<drive>/Users/<user>`, `/<drive>/Users/<user>`, `/cygdrive/<drive>/Users/<user>`, `\\wsl$\<distro>\home\<user>`, `/var/home/<user>`), preferring to mask too much: `Could not open C:\Users\bob for reading` now reads `Could not open ~`. Attachment files in `data/` are still copied as Playwright wrote them and may hold paths. The other limits are in [Machine paths](README.md#security). Signatures, categories and test ids do not change.

- **A `redact.env` secret could stay in clear as the name of a dimension.** The tag `@s3cret:x` read `@[redacted]:x`, and its dimension `[redacted]`, but `tests[].dimensions` kept the secret as a key, which no longer matched that name. A secret holding a `:` was split apart and not redacted at all. Tags are now redacted before a dimension splits them, and the keys of `tests[].dimensions` are redacted like the names in `dimensions[]`. Dimensions whose names become equal have their values merged. It is the only object of the report whose keys come from a test or a config. The same goes for attachment file names: an attachment whose name or source file name holds a secret kept it in `path` and in the file written to `data/` (`log s3cret` wrote `log-s3cret.txt`); it is now stored as `attachment.<ext>`.

- **A name such as `__proto__` or `constructor` could break a run or a report.** The tag `@__proto__:x` made the reporter crash: the run exited with 1 and wrote no report, even when every test passed. `@constructor:x` gave a report that failed to open. As a content type, these names gave attachment files odd names, and `{ constructor: 1 }` in a config was accepted silently. They are now names like any other, in tags, annotation types, project names, categories, dimensions and content types, and an unknown option of that name is rejected.

### Changed

- **Titles keep their paths in the report.** Test titles, `describe` titles and project names are no longer shortened: only a home directory prefix becomes `~`, and the rest stays as written (`C:\Users\me\app\b.json` becomes `~\app\b.json`). Step titles, messages, stacks, annotations, tags and other text are rewritten as before. Test ids, signatures and categories do not change. A path outside the home directory now stays in these fields, even under the root dir, and can show a user or group name (`/builds/user/app`). In a merged report, they keep the paths of the machine that ran the shard, except home directories. See [Paths in text](docs/schema/v1.md#fields-that-select-a-test).
- The rerun buttons share one label: "Copy rerun command", then the scope (`· 2 failed tests`). The overview's said "Rerun failed tests", though it only copies a command.
- `/` in a project name becomes `*` in `--project`: Git Bash rewrites `--project=/x` as a path.
- Rerun commands can be pasted in bash, zsh, PowerShell, `cmd.exe` and Git Bash, from the folder that holds your Playwright config. Tests that read the same to `-g` run together: titles or project names differing only by case, `a › b` next to `a b`, an inline tag next to the same `{ tag }`.
- The AI prompt says `- File: <file>` instead of `- Location: <file>:<line>`: that line could be wrong. The location of each error stays.
- The "failed tests in this file" button counts tests, not locations, and appears as soon as another test of the file failed, even on the same line.
- The notice about long rerun commands depends on their length, not on the number of tests. When a command would not fit once `npx` has escaped it, at about 5,500 pasted characters for realistic titles: "Too long for Windows once npx escapes it (limit 8,191 characters): run it in bash or zsh on Linux or macOS, or rerun fewer tests." Above 131,072 bytes, the limit of an argument on Linux, nothing can be copied: the button stays focusable, explains why and mentions `--last-failed`, which reruns the failures of the last local run and can differ from the report.
- Letters and combining marks stay readable in rerun commands, in every script, and pass through bash, zsh, PowerShell, `cmd.exe` and Git Bash. Other non-ASCII characters (emoji, dashes, symbols) are escaped, and so are invisible ones such as variation selectors, which a terminal or an editor may strip on paste.

## [0.2.0] - 2026-10-29

No change to the JSON shape: `schemaVersion` stays 1.

### Changed

- **Support policy for Playwright versions.** Loupe supports every Playwright minor version released in the twelve months before a Loupe release. **The minimum supported version is now Playwright 1.57.** Playwright 1.52 to 1.56 still install and run, with a warning. The peer dependency stays `^1.52.0`: **installing or upgrading Loupe does not change your Playwright version** when it is 1.52 or later. The supported floor is raised only in a minor release of Loupe, announced here. See [Supported Playwright versions](docs/support.md).

### Added

- A warning below the minimum supported Playwright version: at the start of the run, one line on stderr, `Loupe: Playwright 1.55.0 is below the minimum supported version (1.57). …`. The run, its exit code and the report are unchanged. Under `merge-reports`, the version judged is the one recorded in the blob reports.
- CI tests Playwright 1.57, the supported floor, next to 1.52, the minimum installable version; a weekly job runs the tests against the latest Playwright, so a release that breaks Loupe is caught even without a push.
- [`docs/support.md`](docs/support.md): the policy, what installing does to Playwright, the features of newer Playwright versions, the Playwright messages and internals Loupe depends on, and known Playwright issues.

### Fixed

- A Playwright internal Loupe reads that is missing or has an unexpected shape no longer makes the reporter throw. A non-object entry in the projects of Playwright's internal config threw; run scope now falls back to the public config.

## [0.1.9] - 2026-10-28

No change to the JSON shape: `schemaVersion` stays 1.

### Security

- **Input values are now redacted on Playwright 1.53 to 1.62.** In those versions, the target locator follows the value in the step title (`Fill "<value>" getByLabel('Password')`), and Loupe only recognized `Fill "<value>"` with nothing after it: the value stayed in clear in the step title, and was not redacted in that attempt's errors and call logs either. Loupe now reads the target after the value, a locator or the text given to `locator.describe()`, and checks it for a secret-looking name, as on 1.52 and 1.63+. Affects 0.1.2 to 0.1.8; Playwright 1.52 and 1.63+ were not affected.
- **Reports generated with Loupe 0.1.2 to 0.1.8 on Playwright 1.53 to 1.62 may contain input values (passwords) in step titles, and in the call logs of failed actions. Treat them as sensitive; do not publish them; rotate any credential they expose.** Reports already written are not rewritten.
- Known limit: on Playwright 1.53 and 1.54, `type` and `pressSequentially` titles carry no value, so the value a failing call prints in its call log (`elementHandle.type("<value>")`) cannot be redacted; use `fill`, or Playwright 1.55 or later.
- Correction: the 0.1.2 entry stated that Playwright 1.53 to 1.62 leave the target out of step titles; that was wrong. [Secret redaction](docs/config.md#secret-redaction) and [`Step.subtitle`](docs/schema/v1.md#step) are corrected.

## [0.1.8] - 2026-10-28

No change to the JSON shape: `schemaVersion` stays 1. The content of `stack`, `message` and the other strings changed: they no longer hold absolute paths.

### Changed

- **A report no longer reveals the machine that wrote it.** Reports up to 0.1.7 held absolute paths, with the home directory and the user name, in every stack trace, in error messages, and in the AI prompt copied from the test detail. Loupe now rewrites them in every string of the report: stacks, error messages, stdout and stderr, test and step titles, annotations and text attachment bodies.
  - A path under the Playwright root dir becomes relative to it (`cart.spec.ts:12:5`).
  - In stack frames and locations, a path sharing a directory with the root dir becomes `../` relative (`../support/session.ts`).
  - Any other home directory path becomes `~/…`; other paths are kept.

  Error signatures, categories and test ids are still computed from the original text: none changes. Category rules match the original text too, so a rule anchored on a relative path copied from the report (`^tests/`) does not match. Attachments (traces, screenshots, videos) are not altered. The rules and their limits (`merge-reports` blobs whose stacks never show their own test files, a root dir of one segment) are in [Paths in text](docs/schema/v1.md#paths-in-text).
- **`location.file` may start with `~/`**, for a location in a home directory that shares no directory with the root dir.
- **Common failure points read the frame paths of the report as they are.** Keys are unchanged, except for a function in a file sharing no directory with the root dir, which keeps its absolute path (`/opt/shared/x.ts#send`, before `../../opt/shared/x.ts#send`).
- **The stack in the AI prompt keeps its frame lines only.** Its first lines repeated the error message, printed just above. Lines after the first frame, such as a nested cause, are kept. The stack is left out when it has no frame, or when its only frame is the error location the prompt already gives. The test detail still shows the whole stack.

### Fixed

- **Error locations in merged reports point to the right file.** `merge-reports` does not rebase error locations, so with a merge config they pointed to the shard's file, relative to the merge root dir (`../../../runner/work/shop/shared/helper.ts` for a merge root dir `/home/alice/merge/tests`, instead of `../shared/helper.ts`), sometimes with that machine's user name. Loupe now finds the shard's root from the stacks.
- **On Windows, a location on another drive or a UNC share is `null`** instead of an absolute path, which the schema rejects. The stack still shows it.
- **The AI prompt lists each annotation once.** Since Playwright 1.52, each attempt's annotations start with a copy of the test's, and the prompt joined both lists: `bug: BUG-1; bug: BUG-1`. The test detail, the skip reason and annotation dimensions now merge the two lists the same way. Of these, only the test detail showed a duplicate: an annotation added twice at runtime was listed twice under "Annotations of this attempt". The JSON still holds both lists as Playwright gives them ([Annotation](docs/schema/v1.md#annotation)).

## [0.1.7] - 2026-10-26

No change to the JSON shape: `schemaVersion` stays 1.

### Added

- **The README shows each view of the report in light and dark, and links to a [live demo](https://qartisan.github.io/playwright-loupe/)**: the report of a small demo suite that fails on purpose, rebuilt at each release.

### Fixed

- **The sidebar no longer repeats a project's own test folder** under the project when projects have separate test directories: each project leaves out the folder shared by its own files, and its row names that folder for screen readers and in its tooltip.
- **Dimension widgets keep their accessible name when the dimension name has a space or a quote** (`Test type`): the widget's heading id is now a slug of the name, unique even when two names give the same slug, instead of the raw name. URLs are unchanged.

## [0.1.6] - 2026-10-25

No change to the JSON shape: `schemaVersion` stays 1.

### Added

- **Git information is now read from the local repository** when Playwright's metadata and the CI variables do not provide it. `git.local` / `LOUPE_GIT_LOCAL` turn off Loupe's own reads only. Loupe runs three read-only git commands once per run, for the commit hash, the branch and the `origin` URL (credentials removed), and never reads the commit message or the author. Under `merge-reports`, the local commit is not used, and the local branch and remote only when the local `HEAD` is the report's commit. To record no git information on a local run, also set Playwright's `captureGitInfo: { commit: false }`. See [Git information](docs/config.md#git-information).
- **"Skip to test list"**, the second element Tab reaches, after "Skip to content": it moves focus to the sidebar tree (the current test's row, or the row last focused), opening the sidebar first when it is closed. With no row to show, focus goes to the tree's "Tests" heading.
- **Landmarks are checked on every kind of page**: one banner, one main, the sidebar navigation named "Report", and every navigation (the sidebar, the pager of a test or an error group) named differently.
- **`#/run-details`** opens the Overview on its run details, with focus on their heading: the target of the partial run pill, and a link that can be shared.

### Changed

- **A partial run shows a pill in the header instead of a banner.** The full-width amber banner cut the header off from the sidebar and used the warning colour for a filter chosen on purpose. The pill sits after the run status, in a neutral style: "Partial: grep filter", "+2" when there are more reasons, "Partial" alone on narrow headers. It links to the run details, which list every reason and receive focus. Its text comes from the same labels as the run details, so the two never disagree.
- **The narrow sidebar is a drawer.** On windows 760 px wide or less, while the sidebar is open over the content, the content is dimmed and out of reach of the keyboard and assistive technologies; the header stays reachable. A click on the dimmed content closes the sidebar, and "Skip to content" closes it before moving focus to the content.

### Fixed

- **Escape closes the narrow sidebar.** It used to stay open. What is inside closes first: the first Escape clears the search text, closes a dialog or hides a tooltip, the next one closes the sidebar. Focus inside the sidebar returns to the sidebar button; elsewhere, it stays. Escape never collapses the sidebar on wide windows, and does not change the remembered sidebar choice.
- **The page no longer scrolls past the sidebar and the content.** Visually hidden text escaped the two scrolling panes and made the page taller than the window: the mouse wheel, at the end of a pane, scrolled the whole page into empty space, with a second scrollbar. Each pane now scrolls on its own and keeps the wheel, and the page never scrolls, except on short screens (400 % zoom), where it scrolls as a whole by design.

## [0.1.5] - 2026-10-23

### Changed

- **The report was checked with a screen reader**, Orca with Firefox: [Accessibility](README.md#accessibility) says what was checked and what was not.

### Fixed

- **Each copy is announced once, with its outcome.** With Orca and Firefox, a copy was announced three times, the button's "· Copied" read as if it said "not copied"; a repeated copy was not announced at all. The visible "· Copied" is now hidden from screen readers, and every message is read in full, repeated or not. When the browser refuses the copy, only the fallback dialog is announced.
- **The fallback copy dialog keeps acronyms in its title**: "Copy AI prompt", not "Copy ai prompt".

## [0.1.4] - 2026-10-23

Accessibility work on the report, towards WCAG 2.2 AA. See [Accessibility](README.md#accessibility) for what is checked and the known limits. No change to the JSON.

### Added

- **Skip link.** "Skip to content", the first element Tab reaches, moves focus to the report content.
- **Focus and page title follow the view.** Opening another view, test or error group from the content, with a shortcut, or with Back / Forward moves focus to its heading, so a screen reader announces it; the browser tab reads `<page> · <suite name>`. Filters, search, sort, "show more", attempts and dialogs never move focus.
- **The sidebar is browsed with the arrow keys and left with Tab.** The view links are one tab stop, like the test tree: Up / Down and Home / End move, Enter or Space opens. Opening a page from the sidebar keeps focus there and announces the page; the current view and the current test are marked as current for assistive technologies.
- **View shortcuts:** `o` Overview, `e` Errors, `h` Suite health, `t` Tests.
- **Single-key shortcuts can be turned off** (WCAG 2.1.4) with a switch in the keyboard shortcuts dialog, remembered in the browser; Escape and the arrow keys keep working.
- **Scroll keys work right after opening the report**, before anything has focus: Page Up / Page Down, Space, Home / End and the arrow keys.
- **Forced colours (Windows high contrast):** bars keep their colours; pressed buttons, the selected attempt, active chips, the current view and test, and focus rings use the system highlight colours.
- **Table captions** for screen readers on every data table.
- **Larger hit areas** (at least 24 × 24 px) for chips, small text buttons, sort buttons and text disclosures, with no visual change.
- For contributors: an axe-core accessibility test suite on every view, in the light and dark themes and under forced colours; axe-core is not in the report.

### Changed

- **`j` / `k` also walk error groups** on an error group page, in the order `n` / `p` used: one pair for next / previous everywhere.
- **The sidebar search stays above the test tree**, so the row focused with the arrow keys is never hidden under it.
- **At high zoom, the page scrolls as a whole** on short windows (480 px high or less): before, at 400 % zoom, the header could fill the window and hide the content.
- **Reduced motion:** when the system asks for it, transitions and smooth scrolling are turned off.
- On a test detail, the view links' tab stop is Tests (Errors on an error group page); a group revealed from a project card loses its highlight on the next page change.

### Removed

- **`[` / `]` (previous / next attempt):** on Belgian and French AZERTY keyboards they need AltGr, so they never worked on Windows or macOS. Attempt tabs remain keyboard operable: Tab to them, then the arrow keys.
- **`n` / `p` (next / previous error group):** replaced by `j` / `k`.

### Fixed

- **Single-key shortcuts work with Caps Lock on.**
- **Landmarks:** one `main` instead of two nested ones, and the header is exposed as a banner.
- **Error code snippets can be scrolled with the keyboard**, so long lines can be read without a mouse.
- **Focus no longer falls back to the top of the page** after opening a test from the Tests table.
- **Videos show a focus ring.**

## [0.1.3] - 2026-10-21

### Added

- **Common failure points.** A new Overview card, after the run errors and before the error categories, lists the functions of your code that appear in the stack of several failures, in different spec files and error groups: when one broken fixture or helper fails many tests with different messages, it shows the function they share. A lead, not a diagnosis. Each point gives its function, file and the lines seen, the functions folded under it ("via …"), its tests, files and error groups, the failed / flaky split and the categories involved, and opens the matching tests. Thresholds: 5 tests (a test in several projects counts once), 3 spec files, 2 error groups; 5 points at most. Spec files, anonymous functions, `node_modules`, Node and Playwright internals are left out; helpers outside the root dir are kept, with `../` paths. See [Common failure points](README.md#common-failure-points).
- **Failure point filter** in the Tests view and the sidebar, after the error category (`point` in the URL, `#` encoded as `%23`).
- **Error groups only seen after a test timeout are folded.** When the test timeout stops a test, the pending action fails too, as a second error of the attempt (`Request context disposed`, `Target page, context or browser has been closed`…). A group whose every error is such a secondary error (after `Test timeout of <n>ms exceeded.`, or the fixture and hook variants of the test timeout) now sits in a collapsed disclosure at the end of the Errors view's list and of each category, and group counts leave it out with a mention (`22 error groups · 18 more only seen after a test timeout`). Test counts and test categories are unchanged; `n` / `p` walk these groups last; their pages stay reachable, and the test detail labels the error "Raised after the test timeout". See [Groups only seen after a test timeout](README.md#groups-only-seen-after-a-test-timeout).
- **Why a test was skipped.** The reason given in the test code (`test.skip(condition, 'reason')`, `test.fixme(…)`, `testInfo.skip(…)`, in a test, a `describe` or a hook) now shows as `Skipped: <reason>` or `Fixme: <reason>` in Suite health, on a muted line under the title in the Tests view (one line, the full text in the tooltip and the accessible name), and next to the outcome in the test detail header. Without a reason: `Skipped (no reason given)` / `Fixme (no reason given)`. A test Playwright skipped without any skip annotation (a failed dependency project or earlier test of a serial group, `--max-failures`, a stopped run) shows `Not run`, with a sentence listing these usual causes, never asserting one. The search (`q`) also matches the reason's text. Read from the existing annotations: no change to the JSON. See [Skip reasons](README.md#skip-reasons).
- `npm run perf:sample` writes a third dataset, `cascade`, with realistic stacks through invented helpers (some outside the test dir) and 50 spec files, and also times the opening of the Overview.

### Changed

- **Error signatures of `toBeOK()` keep the response status.** For `expect(response).toBeOK()` (and `not.toBeOK()`), the status is only in Playwright's call log, which signatures cut: a 429, a 404 and a 503 shared one error group, shown under the category of its first error. The signature now keeps the final response line of the call log (`← 503 Service Unavailable`, the last one after redirects), so each status gets its own group, matching its category. The same status on different endpoints still shares one group. Other messages keep their signature; `toBeOK()` failures get a new one, so their groups do not match those of earlier reports. No change to the JSON shape (`schemaVersion` stays 1). See [Error signature](docs/schema/v1.md#error-signature).
- Suite health's skipped tests use the new wording (`Skipped: <reason>`, `Fixme (no reason given)`, `Not run`) instead of a `fixme` badge and "No reason given"; a test with several skip annotations shows the first one with a reason.

## [0.1.2] - 2026-10-21

### Security

- **Secrets are redacted from the report.** Reports are shared (CI artifacts, links), but they could contain secrets in clear: the value typed by `fill` into a password field is part of Playwright's step title (`Fill "<value>"`), and the call log of a failing API call prints the request and response headers, session cookies and bearer tokens included. Loupe now replaces them with `[redacted]` in `report.json`, and therefore in `index.html`, before writing them and before computing error signatures and categories. No change to your tests.
  - **Input steps** (on by default): the value of `fill`, `type`, `pressSequentially`, `keyboard.type` and `keyboard.insertText` steps whose target has a secret-looking name, read from the step subtitle (Playwright 1.63+) or, on every version, from the source line of the call. That fallback also covers `keyboard.*` and neutral locators when the code names the value (`fill(password)`). The same value is redacted where Playwright repeats it in that attempt's errors (`fill("[redacted]")` in call logs, assertion lines).
  - **HTTP headers** (on by default): `cookie`, `set-cookie`, `authorization`, `proxy-authorization` and any header with a secret-looking name, in call logs (`- cookie: [redacted]`).
  - **URL parameters** (on by default): query and fragment parameters with a secret-looking name, wherever URLs appear (navigation steps, call logs, error messages, stdout), keeping the name: `?token=[redacted]`, `#access_token=[redacted]`.
  - **Environment values** (opt-in): the values of the variables listed in the new `redact.env` option, or added through `LOUPE_REDACT_ENV`, everywhere in the report. Values shorter than 6 characters and unset variables are skipped with a warning naming the variable.
  - New `redact` option (`patterns`, `mode`, `env`), validated at startup; one list of secret-looking names for input steps, headers and URL parameters, with whole-word matching (`auth` matches `x-auth-token`, not `Author`). The environment can add names, never remove them.
  - **Not redacted**: attachments (traces, screenshots and videos contain typed values: treat a report with traces as private), snippets (source code from your repository), attachment file names. See [Secret redaction](docs/config.md#secret-redaction). Reports written by earlier versions are not rewritten.

### Changed

- **Error signatures keep HTTP status codes.** A status code (100–599) in an HTTP context is no longer replaced with `<n>`, so `Unable to delete the member with API with error 401` and `… with error 500` are two error groups instead of one. Other numbers are normalized as before. This changes how signatures are computed, not the JSON shape (`schemaVersion` stays 1): signatures of messages with an HTTP status change, so groups do not match across this upgrade for those errors. See [Error signature](docs/schema/v1.md#error-signature).
- **Wider HTTP context, shared by categories and signatures.** A status code now also counts as an HTTP status after `error` (`with error 503`, `Error: 503`) and before its standard reason phrase (`401 Unauthorized`, previously only for 5xx). Categories change accordingly: an error such as `… with error 503` is now **Server error** and `… error 429` **Rate limited**, where they could be Uncategorized (or Assertion, Timeout) before. See [HTTP context](docs/schema/v1.md#http-context).

### Fixed

- Docs: `Step.subtitle` is provided from Playwright **1.63**, not 1.61, and before that the target of an action is not always in the title: Playwright 1.53 to 1.62 leave it out (`Click`, `Fill "<value>"`). Only 1.52 writes it there (`locator.getByRole('button').click`). The report itself is unchanged.

## [0.1.1] - 2026-10-18

### Added

- **Tags and dimension values in the Tests view.** Each row shows, under the test title, what the test covers as small neutral chips: its dimension values first (dimensions in config order, annotation-based ones included, then values in the test's order; the chip shows the value, `api`, and its tooltip and accessible name the dimension, "Layer: api"), then its free tags with their `@`, sorted. As in the filters, a tag a dimension takes appears only as that dimension's value. Each chip is a link that adds its value to the filters, keeping the others and the sort; a chip whose value is already filtered is shown active (inverted, with a ×) and removes it ("Remove filter Layer: api"). Both add a history entry, so Back undoes them. A row shows up to four chips, then a "+N" button (`aria-expanded`) that shows the rest in place; that state is not in the URL. Active chips are never hidden behind "+N": they are always shown, the other slots filled in the normal order, and "+N" counts only the chips actually hidden. The chips of each test are computed once per report. No chip line for a test without tags or dimensions. Other annotations stay in the test detail.
- `npm run perf:sample`: writes 5,000-test reports from the renderer sample (`loupe-perf/`, gitignored) and, with `-- --measure`, times the Tests view (opening, filtering, sorting, searching) in Chromium, optionally against another renderer build (`--renderer`), so performance measurements are reproducible.

### Changed

- **Search covers tags and dimension values.** The search (`q`, in the sidebar) now also matches every raw tag of a test, those a dimension takes included (`smoke`, `@smoke` and `layer:api` all match), and its dimension values, annotation-based ones included (`BUG-42`). Same rules as before: case- and accent-insensitive, every word must match, as substrings.
- **Trace command: absolute path over `file://`.** When the report is opened from disk, "Copy trace command" copies the absolute path of the trace, computed from the report's own location (`npx playwright show-trace '/home/me/app/loupe-report/data/…/trace.zip'`), so the command works from any directory. Its help now says to run it from your project root, so it uses the project's own Playwright: the same rule as the rerun commands. The path is decoded (spaces, accented characters) before POSIX quoting; a Windows drive path loses the leading `/` of its URL form (commands stay POSIX-only). Over `http(s)` and for a `file://` URL with a host (a network share), the disk path is unknown: the command keeps the path relative to the report folder and the former help. The "Download trace" link is unchanged.

## [0.1.0] - 2026-10-18

### Added

- **Screenshot thumbnails and viewer.** In the test detail, each attempt's screenshots are a grid of thumbnails (lazy-loaded, the attachment name under each). A click, or Enter / Space, opens a viewer in a modal dialog: the image fitted to the window, or at actual size (scrollable) by clicking it or with "Actual size"; previous / next with buttons or `←` / `→`, with the position ("2 of 3") and no wrap-around; "Open original" in a new tab. Escape, the close button or a click outside closes it and puts focus back on the thumbnail. Page shortcuts are inactive while it is open, and any route change (Back, another test) closes it; its state is never in the URL. A missing file shows its name and path, never a broken image.
- **Screenshot comparison.** The `expected`, `actual` and `diff` images of a `toHaveScreenshot` / `toMatchSnapshot` (same `comparison.group`, same attempt) form one card, shown before the other screenshots, with four modes: Diff, Side by side (expected | actual, both at the same scale), Slider (actual over expected with a divider) and Overlay (actual over expected with an opacity control). Only the modes the available images allow are offered, and a group with a single image is a normal screenshot. The default is Diff when there is a diff image, otherwise Side by side; the chosen mode is shared by every comparison for the session, in memory only. Slider and overlay are `<input type="range">` controls, operable with the keyboard. Each image's natural size is shown, with "Expected and actual sizes differ" when they do: slider and overlay then align the images top-left in a box the size of the larger one. "Open in viewer" opens the comparison, with the same modes, in the screenshot viewer, where it comes before the screenshots.
- **Inline videos**: `<video controls preload="metadata">` with the attachment's content type, and "Open original". A missing or unplayable file shows its path instead of an empty player.
- **Trace command.** Each trace attachment has a card with "Copy trace command" (`npx playwright show-trace <path>`, the path quoted for a POSIX shell when needed; copied with the same fallback dialog and announcement as the rerun commands) and "Download trace". Its help says to run it from the report folder (the one containing `index.html`) and that it uses the project's own Playwright, which must be at least the run's version (`run.playwrightVersion`), since an older trace viewer shows an empty screen on a newer trace; that sentence is left out when the report has no version. The report does not serve the trace viewer itself: it needs an HTTP server.
- `←` / `→` in the keyboard shortcuts dialog and the README.
- **Run details** on the Overview, after the projects, in three groups shown side by side when there is room and stacked on narrow screens, each a description list under its heading: **Run** (scope, "Full run" or "Partial run" with its reasons; CI, the provider or Yes / No; workers; shard, "2 of 4"), **Code** (commit, short with the full hash in the tooltip and a copy button; branch; repository) and **Environment** (Playwright, Loupe, Node, OS). Empty values are left out, and a group without any value is not shown. Plain text, no links to commits or repositories.

### Changed

- **Header layout.** Two columns: the run on the left, the controls (keyboard shortcuts, theme switch) always top-right on the first row, at every width. The left column has three groups that wrap as units, always in this order: identity and verdict, status counts, start date and duration with the environment. The suite name is truncated with an ellipsis, the full name in its tooltip; on very narrow screens the verdict goes under the name. No horizontal page scroll down to 320 px.
- **Branch and commit moved from the header to the Run details card.** The header keeps the start date, duration and environment. A commit is shown with 7 characters, the full hash in the tooltip and the copy button.

### Fixed

- Dialogs: reopening one right after closing it with Escape could leave it closed, because the dialog's close event arrives after the reopening.

### Security

- **Credentials in `git.remote`.** Versions up to 0.0.6 could store part of a password or a token in `run.git.remote`: a password containing `@` kept what followed the first `@` (`https://user:p@ss@host/…` became `https://ss@host/…`), a password containing a raw `/` was kept whole, and query strings (`?access_token=…`) and fragments were never removed. The remote is now parsed like browsers and git do (the last `@` ends the credentials), the user name, password, query and fragment are removed, and a remote with an `@` that cannot be parsed safely is stored as `null`. Without a scheme, only the `user@host:path` form with a user name without `:` (`git@github.com:org/repo.git`) and strings without `@` are kept. Reports written by earlier versions are not rewritten: check `git.remote` in reports you have shared if your CI remote can contain credentials.

## [0.0.6] - 2026-10-18

### Added

- **Test detail** (`#/test/<id>`): title path, outcome, project, `file:line`, total duration, error category, tags, annotations and dimensions; then one tab per attempt ("Attempt 1", "Retry 1" …, each with its status and duration), hidden for a single attempt. The default attempt is the last failing one: a failed test opens on its last attempt, a flaky test on its failure, not on the passing retry. The attempt is in the URL (`?attempt=1`) next to the filters; an index the test does not have falls back to the default attempt and the URL is corrected. Per attempt:
  - **Errors**, each with its category, `file:line:column`, a "View error group" link with the group's test count, the code snippet and the stack (collapsed). Playwright's colors are rebuilt from the text: the value of `Expected:` / `Received:` lines (and `Expected substring:`, `Received string:`, `Expected pattern:`, `Received array:` …), the `-` / `+` lines of a diff opened by the `- Expected` / `+ Received` header (only there: call log lines are never colored), and the snippet's arrow and caret. The report keeps messages without ANSI codes, so Playwright's character-level highlighting inside strings is not reproduced. Messages are rendered as text, never as HTML. Two new color tokens, `--diff-expected` and `--diff-received`, meet WCAG contrast in both themes.
  - **Steps**: `test.step` steps and steps with an error, with the ancestors needed to place them; each step with children expands. The failing path is highlighted and expanded on load. "Show all steps" (`?steps=all`) adds hooks, fixtures, API calls and `expect` steps, each with its category. A step's error message is shown under the step it comes from.
  - **Attachments**, listed by kind (screenshots, videos, traces, text, other) with their content type: files as relative links (they work from `file://`), small text bodies inline and collapsed, with their size. Viewers come in a later release.
  - **stdout and stderr**, collapsed, with a notice when the report truncated them.
- **Rerun commands**, copied to the clipboard, to paste in a POSIX shell (bash, zsh; not `cmd.exe`) from the Playwright root directory:
  - this test only, in its project (`npx playwright test basics.spec.ts:34 --project=chromium-a`; no `--project` for an unnamed project);
  - the failed tests of its file, shown only when another line of the file failed (the same test failing in another project does not count), labeled with the distinct `file:line` per project and the projects involved (`10 failed tests in this file, in chromium-a, chromium-b`);
  - the failed tests of the current list, every one of them, not only the rows shown: above the Tests view's table, and as "Rerun failed tests" under the overview's verdict.

  Projects with exactly the same `file:line` arguments share one command (`--project=a --project=b`); when the sets differ, each project gets its own command, joined with `&&`, because one command would run every file in every project. Arguments are sorted by file, then line, and each `file:line` is given once. Arguments with spaces or shell characters are single-quoted, an inner `'` written `'\''`. Flaky tests are left out. A `file:line` targets the line where the test is declared, and reruns every test declared there: a command is only valid while the file has not changed since the run. Above 100 tests, a note says the command is long.
- **AI prompt**, copied to the clipboard only, in English: an instruction (most likely cause, test or application, a fix), the test, the attempt, tags and annotations, each error with its message, snippet, location and stack, the failing step with up to 5 steps before it, and the names of the attachments. New option `aiPrompt.includeStack` (default `true`) leaves the stacks out; it is a renderer setting, not part of `report.json`.
- **Copy fallback**: when the browser refuses the Clipboard API (some do on `file://`), a dialog shows the text selected, to copy by hand. Successful copies are announced to screen readers.
- **Previous / next**: on the test detail, through the Tests view's current list (filters and sort, every row, not only the first 500), each test on its default attempt; on an error group page, through the Errors view's order. A group opened from a category (its section in the Errors view, `#/errors/category/<name>`) carries `category=<name>` in its URL and walks that category's groups only; a group opened from the global list or from a test walks every group. No wrap-around at the ends.
- **Keyboard shortcuts**: `j` / `k` next and previous test, `[` / `]` previous and next attempt, `n` / `p` next and previous error group, `?` the list of shortcuts (also behind a keyboard icon in the header). They never fire while typing in a field, with Ctrl, Alt or Meta held, or while a dialog is open. Documented in the README.
- **Fixture suite**: two intentional failures, a `test.step` failing at the second level (`fails inside a nested step`) and a `toEqual` with a multi-line diff (`returns a different order`). The fixture snapshot gains these 4 tests (2 per project); tests declared after them moved down a few lines.

### Changed

- **Tests view default sort**: declaration order, exactly like the sidebar: project (report order), file, line. It used to be status severity, then title path. Filters are there to focus on failures; the default order is now the same in the sidebar, the table and the test detail's previous / next. It is not written in the URL (no `sort` parameter). The Status header still sorts by severity (failed, flaky, passed, skipped), with project, file, line as tie-breaks; other columns still break ties by title. A link with `sort=status:asc` keeps the former order.
- **Error groups inside a category** are listed in the Errors view's order (most failed tests first, then most flaky), the order their previous / next buttons follow, instead of first occurrence.
- **Renderer dev sample**: `npm run sample:update` also copies the sample's attachment files to `src/renderer/dev/data/` (gitignored), and the dev server serves them at `data/`, so attachment links work there too.

## [0.0.5] - 2026-10-17

### Added

- **Attempts on error group rows.** When an affected test ran more than once, a group row says how many of the attempts failed with that error: `failed on 2 of 2 attempts` (same failure on the retry), `failed on 1 of 2 attempts` (the retry passed or failed differently; the test then also appears in the other group). For several tests the counts add up (`failed on 5 of 7 attempts`). Nothing is added when every test ran once.

### Changed

- **Error signatures: UUIDs glued to a prefix are now recognized.** A UUID used to be replaced only between word boundaries, and `_` is a word character, so in `evt_3f2b8c1e-…` it was not replaced and a test and its retry could get two signatures for the same failure. A UUID is now replaced when it does not touch a hex digit, directly or through a hyphen: `evt_<uuid>`, `req-<uuid>`, `id=<uuid>` and a bare UUID are replaced; a UUID-like part of a longer hex run (`abc-<uuid>`, and `id<uuid>`, since `d` is a hex digit) is not. Messages with such UUIDs get a new signature, so their groups differ from 0.0.4; other signatures are unchanged (none of the fixture suite's). The JSON shape is unchanged: `schemaVersion` stays `1`. See [Error signature](docs/schema/v1.md#error-signature).
- **No repeated category badge inside a category.** In the Errors view, the error groups listed under a category (also on `#/errors/category/<name>`) no longer repeat its badge; lists that mix categories keep it.

## [0.0.4] - 2026-10-17

### Added

- **Filters, synced with the URL.** One filter state for the whole report, in the hash fragment, so a filtered view can be shared, bookmarked or reloaded, from `file://` too: `#/tests?q=login&status=failed,flaky&project=chromium&tag=@smoke&dim.Layer=api&category=Network&sort=duration:desc`. Values of a filter are combined with OR, filters with AND; the search matches every word, ignoring case and accents, in the title path, file and project. Unknown parameters or values are dropped and the URL rewritten in a single canonical form. Clicked filters add a history entry, so Back undoes them; typing in the search does not. The overview, errors and suite health views stay summaries of the whole run; the sidebar follows the filters. The error category filter uses every category of a test's failing attempts, the same definition as the dashboard counts.
- **Tests view** (`#/tests`), a new sidebar entry: every test in one flat list (status, title path, project, file, duration, error categories, attempts), sortable by column (failed, flaky, passed, skipped by default). A filter bar with one menu per facet (status, error category, project, tag, then each dimension in config order; the URL parameter of the error category is `category`), each value with the number of tests it would give; active filters as removable chips, "Clear all", an empty state with a reset button, and a result count announced to screen readers. The error category column shows the test's category (first error of its last failing attempt) and `+N` when its failing attempts had others, listed in the tooltip and the accessible name. The list renders its first 500 rows after filtering and sorting (`Showing 500 of 4,200 tests`), with "Show 500 more" and "Show all"; any filter or sort change starts again from 500, which keeps interactions fast on runs of several thousand tests. Projects without a name cannot be filtered: an empty name cannot be written in the URL. A tag a dimension is built from (`@layer:ui` with a `layer` dimension, configured or automatic) is filtered through that dimension only, not in the tag facet, which is hidden when no tag is left; such a `tag=` value is dropped from the URL. The JSON keeps every raw tag.
- **Search in the sidebar**, always visible: `/` focuses it, Escape clears it. When filters are active, a line shows how many and how many tests match, with a link to the Tests view and "Clear". The tree is reduced to the matching tests and opens fully when they are few.
- **Links to filtered tests.** Header counts (`20 failed` → `#/tests?status=failed`, replacing the current filters), overview error categories (`#/tests?category=…`, the uncategorized bucket included; they used to open the category in the Errors view, which `#/errors/category/<name>` still does) and suite health dimension values in bars, tiles and tables (`#/tests?dim.<name>=<value>`).
- **Run start in the header**, in the viewer's time zone with the zone written out, then the duration (`16 Oct 2026, 14:58 CEST · 5.9 s`). Hover or keyboard focus shows the full date with seconds, the IANA time zone and the UTC timestamp. Hidden when `startedAt` is missing or invalid.

### Changed

- **Sidebar grouped by folder:** projects → folders → files → `describe` blocks → tests. The directory prefix shared by every file (`tests/e2e/`) is left out of the tree and shown once above it; a folder with a single subfolder is shown on one line (`api/users`). Long file names are cut in the middle, keeping their start and extension; the full path is in the tooltip and the accessible name.

## [0.0.3] - 2026-10-16

### Added

- **HTML report application shell.** The renderer is rebuilt with Preact and `@preact/signals`, still one self-contained `index.html` that works from `file://` (both libraries are bundled into it: the package keeps zero runtime dependencies).
  - Header with the run summary: status, counts per outcome, duration, branch, commit and environment. A partial run shows a banner with the reasons it was detected.
  - Collapsible sidebar with a test tree: projects → files → describe blocks → tests, single-child levels merged, a status icon per test (passed, failed, flaky, skipped) and failure counts per node. Keyboard navigation (arrows, Home / End, Enter), the current test highlighted and revealed. Collapsed nodes are not rendered, so large suites stay responsive.
  - Hash routes that work from `file://`: `#/` (overview), `#/errors`, `#/health`, `#/group/<signature>`, `#/test/<id>`. The URL is the single source of navigation state.
  - Light and dark themes: the system theme by default, or the `theme` option; the viewer's choice is remembered in the browser when storage is available.
  - The test page is a placeholder for now.
- **Dashboard, in three views** reached from fixed sidebar entries. Widgets with nothing to show are hidden, except the verdict.
  - **Overview** (`#/`): the verdict (failed, flaky or passed, a stacked bar of the outcomes with their counts, pass rate and duration; a run with run errors is never green), run errors when there are any, compact error categories (one bar per category, each opening that category in the Errors view, `#/errors/category/<name>`), and project cards (counts, pass rate, test time; a click reveals the project in the sidebar).
  - **Pass rate**, one definition everywhere: passed / (total − skipped), labeled "pass rate", with a tooltip saying skipped tests are excluded.
  - **Errors** (`#/errors`): run errors, every error group (most failed tests first, then most flaky), and the categories in detail, each expanding to its groups. Error groups are listed here only. The sidebar entry shows a warning marker and the count when the run has run errors. The former `#/run-errors` route redirects here.
  - **Suite health** (`#/health`): one widget per dimension. Up to 8 values, one stacked bar per value (passed / failed / flaky / skipped) with the total; more values, a grid of tiles colored by worst status with its icon, problem values first, details on hover and keyboard focus, and a summary line (`38 values · 36 all passed · 2 with failures`). The exact table expands from every dimension widget. Tag hygiene: values outside the declared ones and values differing only by case (`API` / `api`) are flagged, never merged; a hint points to `values` when a dimension declares none. Then the ten slowest tests, the flaky tests with the error of their failing attempt, and the skipped tests with their reason.
  - An error group row shows its category, its failed / flaky split, the first affected test (`+N others`) and the line that tells the error apart: the `Locator:` line or the HTTP response status rather than a generic `expect(locator).toBeVisible() failed`.
- **Error group pages** (`#/group/<signature>`): category, signature, failed / flaky split, a full sample message and every affected test with the attempts where the error occurred. Groups are computed in the renderer from the existing report data.
- **Visual identity.** New light and dark palettes, "Loupe" wordmark in the header, a "Loupe — a reporter for Playwright" footer with the version, and DM Sans (regular and semibold, latin) embedded in the HTML so the report keeps working offline. The font is under the SIL Open Font License, shipped in `licenses/DM-Sans-OFL.txt`. Contrast (4.5:1 for text, 3:1 for borders and icons) is checked by the test suite in both themes. The HTML report is about 52 kB gzip, 29 kB of which are the fonts.
- **Category colors from a palette.** `categories.rules[].color` now also accepts a palette name: `blue`, `cyan`, `teal`, `violet`, `magenta`, `orange`, `brown`, `gold` (see [Category palette](docs/config.md#category-palette)). An unknown name is a config error listing the valid names. `#rrggbb` colors still work; the HTML report derives light and dark shades from them that meet the contrast rules.

### Changed

- **Error signatures change again: failures are grouped differently from 0.0.2.** The signature now uses only the stable part of Playwright messages. A strict mode violation loses its element list and count (`resolved to <n> elements`), so a test and its retry get the same signature when the page gained an item between attempts (`.first()` vs `.nth(1)`, `li:nth-child(13)` vs `14`). A locator assertion keeps only its `Error:` lines, `Locator:`, and `Expected…:` / `Received…:` lines: the timeout and screenshot pixel counts no longer count. Different locators, actions or expected values still give different signatures. The call log, stack and code frame were already left out. The JSON shape is unchanged: `schemaVersion` stays `1`. See [Error signature](docs/schema/v1.md#error-signature).
- **Built-in category colors changed** to the new palette, without reds or greens and with no two alike (they were near-duplicate indigos, and Assertion was red like a failure): Ambiguous locator violet `#8656b7`, Locator not found magenta `#ad4681`, Rate limited teal `#04837c`, Server error orange `#ab5803`, Network cyan `#0a7da1`, Assertion blue `#466cc8`, Timeout brown `#745f43`, Uncategorized `#6b6b6b`. New values, same shape: `schemaVersion` stays `1`. `CategoryDefinition.color` is now documented as a reference color that renderers may adapt per theme.
- **Categories without a configured color** take, in config rule order, the first palette color no other category of the report uses (gold, never used by a built-in category, comes last). Colors used to be assigned over every rule, so with the built-in categories present a configured category could share a color with one shown next to it. The same config with the same categories present always gives the same colors; set `color` for a color that never changes.
- **New built-in error category: Ambiguous locator**, evaluated first, before "Locator not found". It matches Playwright's `strict mode violation` (a locator resolving to several elements), which was "Uncategorized" or "Assertion" before. See [Error categories](docs/schema/v1.md#error-categories).

### Fixed

- **Run scope with `--no-deps`.** Playwright keeps `project.dependencies` in the config reporters get, so with `--project x --no-deps` the dependencies of `x` counted as running and the run could be reported `full` while a configured project was left out. They no longer count: the run is `partial` with the `project-filter` reason.
- **Run scope with `default: false` projects** (Playwright 1.64+). The reference for a full run is now the set of default projects: a plain run is `full` even though the non-default projects did not run, and `--project nightly` alone is `partial` because the default projects are missing. See [Default projects](docs/schema/v1.md#default-projects).
- **Run scope with several `--project` values.** `--project a b` selects two projects, as in Playwright; `b` was taken for a file filter and the run reported a `file-filter` reason.

## [0.0.2] - 2026-10-15

### Changed

- **Error signatures change: failures are grouped differently from 0.0.1.** Normalization now also replaces e-mail addresses with `<email>` and cuid-like and nanoid-like identifiers (20+ characters mixing letters and digits) with `<id>`, so the same failure for different users or records gets one signature. A signature computed by 0.0.1 for a message containing such values no longer matches. The JSON shape is unchanged: `schemaVersion` stays `1`. See [Error signature](docs/schema/v1.md#error-signature).
- **New built-in error categories**, evaluated after "Locator not found" and before "Network", "Assertion" and "Timeout": **Rate limited** (`Too Many Requests`, `rate limit`, a 429 in an HTTP context such as `status 429`, `HTTP 429` or `Response status: 429`) and **Server error** (a 500–599 status in the same contexts, or with its reason phrase such as `502 Bad Gateway`). Errors from `failOnStatusCode` and failed `expect(response).toBeOK()` that were "Uncategorized" or "Assertion" now land in these categories. A bare number (`429ms`, `Received: 500`) does not match. See [Error categories](docs/schema/v1.md#error-categories).
- The package description now lists only what exists today.

## [0.0.1] - 2026-10-13

First public release. Work in progress: the reporter and its JSON model are usable, the HTML renderer is a minimal skeleton.

### Added

- **Playwright reporter** (`@qartisan/playwright-loupe`) that writes `report.json`, a self-contained `index.html` with the report injected, and the attachments under `data/`. Works with `playwright test` and `playwright merge-reports`, including sharded runs merged from blob reports.
- **JSON report model, schema v1** (`schemaVersion: 1`), documented in [`docs/schema/v1.md`](docs/schema/v1.md) with a JSON Schema and exported TypeScript types (`import type { LoupeReport } from '@qartisan/playwright-loupe'`):
  - stable test ids (project + file + title path), identical across sharded, merged and unsharded runs;
  - run metadata: status, duration, Playwright version, git commit and branch, CI detection (GitHub Actions, GitLab, Azure Pipelines, CircleCI, Jenkins, Bitbucket, Buildkite, Travis), environment name, shard, workers;
  - run scope (`full` | `partial`) with the reasons it was detected (file filter, grep, project filter, last-failed, `--only-changed`, `test.only`, `LOUPE_RUN_SCOPE`, and others);
  - every attempt of every test (retries included), each with its errors, steps, annotations, stdout/stderr and attachments; screenshot comparisons are linked as expected / actual / diff;
  - normalized error signatures that group the same failure across tests and runs (ANSI codes, call log, UUIDs, URLs, dates, paths, durations, hex strings and numbers removed or replaced);
  - fields reserved for phase 2: `run.excluded` (always `null` in v1) and `notes` (always empty in v1).
- **Run errors** (`run.errors`): errors reported outside any test (a spec file that fails to load, a failing global setup or teardown, a worker fixture failing in teardown), with location, signature and category. A run with zero tests still produces a valid report. Run errors survive `merge-reports`; the `(<tags>) ` prefix `merge-reports` adds for a shard config with a `tag` is ignored by signatures and category rules.
- **Configuration**: `loupe.config.ts` (or `.mts`, `.js`, `.mjs`) next to `playwright.config.ts`, typed with `defineConfig()`, loaded through Playwright's own TypeScript transform. Options can also be passed inline in the reporter entry and through `LOUPE_*` environment variables (precedence: defaults < config file < inline options < environment variables). The config is validated at startup: an invalid option or an unknown key stops the run with an explicit message. See [`docs/config.md`](docs/config.md).
- **Error categories**: ordered regex rules matched on the message, stack or failing step titles; built-in rules (locator not found, network, assertion, timeout); `extend` or `replace` mode; a visible uncategorized bucket.
- **Dimensions**: automatic dimensions from prefixed tags (`@layer:api`), and configured dimensions from tags or annotations (`{ type: 'bug', description: 'BUG-1' }`), with optional expected values.
- **Minimal HTML renderer**: a self-contained page with the run summary (status, counts, duration, scope, environment, commit) and the tests grouped by project and suite. Renderer settings: `title`, `theme`, `screenshots.defaultView`. The full dashboard and test details come in later releases.

### Compatibility

- Node.js **22.12 or later** (`engines.node`), needed to load ES module config files. CI tests the latest Node.js 22.x and 24.x.
- `@playwright/test` **1.52 or later** (peer dependency). CI tests 1.52 (on Node.js 22) and the latest version. Playwright 1.52 hangs on recent Node.js 24 releases, independently of Loupe: see [Compatibility](README.md#compatibility).

[Unreleased]: https://github.com/qartisan/playwright-loupe/compare/v0.3.3...HEAD
[0.3.3]: https://github.com/qartisan/playwright-loupe/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/qartisan/playwright-loupe/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/qartisan/playwright-loupe/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/qartisan/playwright-loupe/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/qartisan/playwright-loupe/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/qartisan/playwright-loupe/compare/v0.1.9...v0.2.0
[0.1.9]: https://github.com/qartisan/playwright-loupe/compare/v0.1.8...v0.1.9
[0.1.8]: https://github.com/qartisan/playwright-loupe/compare/v0.1.7...v0.1.8
[0.1.7]: https://github.com/qartisan/playwright-loupe/compare/v0.1.6...v0.1.7
[0.1.6]: https://github.com/qartisan/playwright-loupe/compare/v0.1.5...v0.1.6
[0.1.5]: https://github.com/qartisan/playwright-loupe/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/qartisan/playwright-loupe/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/qartisan/playwright-loupe/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/qartisan/playwright-loupe/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/qartisan/playwright-loupe/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/qartisan/playwright-loupe/compare/v0.0.6...v0.1.0
[0.0.6]: https://github.com/qartisan/playwright-loupe/compare/v0.0.5...v0.0.6
[0.0.5]: https://github.com/qartisan/playwright-loupe/compare/v0.0.4...v0.0.5
[0.0.4]: https://github.com/qartisan/playwright-loupe/compare/v0.0.3...v0.0.4
[0.0.3]: https://github.com/qartisan/playwright-loupe/compare/v0.0.2...v0.0.3
[0.0.2]: https://github.com/qartisan/playwright-loupe/compare/v0.0.1...v0.0.2
[0.0.1]: https://github.com/qartisan/playwright-loupe/releases/tag/v0.0.1
