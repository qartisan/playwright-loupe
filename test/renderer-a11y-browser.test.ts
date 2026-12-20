import { copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser, type Page } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_RENDERER_SETTINGS, injectData, injectHistory, injectSettings } from '../src/core/inject.js';
import type { Attachment, LoupeReport } from '../src/schema/v2.js';
import { A11Y_ALLOWLIST } from './a11y-allowlist.js';
import { audit, describeFinding, type AllowEntry, type Finding } from './helpers/axe.js';
import { cascadeReport } from './helpers/cascade.js';
import { historyScenario, type HistoryScenario } from './helpers/history-scenarios.js';
import type { EmbeddedHistory } from '../src/schema/history-v1.js';
import { ROOT, assertBuilt, isMissingAttachmentFile } from './helpers/fixtures.js';
import { solidPng } from './helpers/png.js';

/**
 * Accessibility matrix: axe-core (WCAG 2.0 to 2.2, A and AA, plus best
 * practices) on every view and state of the built renderer opened from
 * file:// (from a local HTTP server for the states that need it), in the
 * light and dark themes. A `serious` or `critical` WCAG
 * violation fails; the rest is printed after the run. Accepted findings are in
 * a11y-allowlist.ts, each with its reason.
 *
 * Datasets: the renderer sample with generated media files (PNGs and a
 * recorded video at the sample's attachment paths), the cascade, and variants
 * built in code for states no run produces as is.
 *
 * Adding a state is one line in MATRIX: name, dataset, hash, and options:
 * `arrange` (what to do before the audit), `reached` (a selector present
 * once the state is shown), `width`, `height`, `init` (an init script),
 * `forcedColors`, `http`.
 */

const RENDERER = path.join(ROOT, 'dist/renderer/index.html');
const SAMPLE = path.join(ROOT, 'src/renderer/dev/sample.json');
const NO_CLIPBOARD = "Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });";

// Tests of the sample (project chromium-a).
const FLAKY = 'c2cd6f823ac2cec4';
const COMPARISON = 'f49e1c79155fa7f4';
const SCREENSHOT = '2622e3552e16fe29';
const OUTPUT = 'ceaacab5661164dc';
const SKIP_REASON = '5e43fd66e4c629e0';
const NOT_RUN = '710bcc0fe7c6b583';
const FAILING = 'e6c8105b02e8ef4c';
// Failing in the history's runs 1, 7, 13 and 17 to 19, its error extract cut (longer than 300 characters).
const CUT_EXTRACT = 'f67dffbfbe9d1c0b';
// Of the cascade: a test stopped by its timeout, with an error raised after it.
const AFTER_TIMEOUT = 'ccccccccccccccc4';
// The failing test above in the trimmed scenario, the sample repeated to 5,000 tests: its id is its index, in hex.
const TRIMMED_FAILING = (JSON.parse(readFileSync(SAMPLE, 'utf8')) as LoupeReport).tests.findIndex((test) => test.id === FAILING).toString(16).padStart(16, '0');
/** The oldest failed run of a strip: in the trimmed scenario, a run whose errors were left out. */
const oldestFailed = (page: Page) => page.locator('.strip-cell[aria-label*=", failed"]').first().click();

type PlainDataset = 'sample' | 'cascade' | 'noPoints' | 'tiles' | 'many' | 'missingMedia' | 'longCommand' | 'tooLongCommand' | 'traceViewer' | 'longSelection' | 'unknownSelection' | 'uncommitted';

/** The sample with an embedded run history, one dataset per dev scenario used (test/helpers/history-scenarios.ts). */
const HISTORY_DATASETS = {
  history: 'normal',
  historyStreams: 'several-streams',
  historyVersionBreak: 'version-break',
  historySkipped: 'skipped-some',
  historyFirstRun: 'first-run',
  historyAllExcluded: 'all-excluded',
  historyNoRetries: 'no-retries',
  historyNotes: 'notes',
  historyNotesInvalid: 'notes-invalid',
  historyNotesAndLaunch: 'notes-and-launch',
  historyNotesAbove: 'normal',
  historyTrimmed: 'trimmed',
  historyTrimmedParts: 'several-streams',
  historyTwoSelections: 'two-selections',
  historyNoSelection: 'no-selection',
  historyNotComparable: 'not-comparable',
} as const satisfies Record<string, HistoryScenario>;

/** How a dataset's block differs from its scenario's: no notes file yet, configured in a folder above the config's. */
const HISTORY_BLOCKS: Partial<Record<keyof typeof HISTORY_DATASETS, (block: EmbeddedHistory) => EmbeddedHistory>> = {
  historyNotesAbove: (block) => ({ ...block, notesFile: 'absent', notesPath: '../shared/loupe.notes.json' }),
  // The streams line and the Overview's runs note (a rendering state: the other parts are those of several-streams).
  historyTrimmedParts: (block) => ({ ...block, trimmed: { streams: 2, runs: 3 } }),
};
/** A strip cell by its run (the dev scenarios' run ids): run 9 is excluded at launch and in the file, with a note. */
const runCell = (id: string) => (page: Page) => page.locator(`.strip-cell[data-run-id="${id}"]`).click();

type Dataset = PlainDataset | keyof typeof HISTORY_DATASETS;

interface StateOptions {
  arrange?: (page: Page) => Promise<void>;
  reached?: string;
  width?: number;
  height?: number;
  init?: string;
  /** Chromium's emulation of Windows high contrast. */
  forcedColors?: boolean;
  /** Served over http://127.0.0.1 instead of file://: the bundled trace viewer needs it. */
  http?: boolean;
}

type State = [name: string, dataset: Dataset, hash: string, options?: StateOptions];

const click = (selector: string) => (page: Page) => page.locator(selector).first().click();
const clickText = (selector: string, text: string) => (page: Page) => page.locator(selector, { hasText: text }).first().click();
const clickAll = (selector: string) => async (page: Page) => {
  for (const element of await page.locator(selector).filter({ visible: true }).all()) await element.click();
};
const comparisonMode = (label: string): StateOptions => ({ arrange: clickText('.cmp-modes button', label), reached: '.cmp-modes [aria-pressed="true"]' });

const MATRIX: State[] = [
  // Overview
  ['overview: failure points card, run errors, run details', 'sample', '#/', { reached: '.widget-failure-points' }],
  ['overview opened on the run details, from the selection pill', 'sample', '#/run-details', { reached: '#w-run-details:focus' }],
  ['overview: without the failure points card', 'noPoints', '#/', { arrange: async (page) => expect(await page.locator('.widget-failure-points').count()).toBe(0) }],
  ['overview: cascade', 'cascade', '#/', { reached: '.widget-failure-points' }],
  ['overview: rerun command above the Windows limit', 'longCommand', '#/', { reached: '.rerun-note' }],
  ['overview: rerun command above the Linux limit', 'tooLongCommand', '#/', { reached: '.copy-button[aria-disabled="true"]' }],
  ['test: rerun command of the file above the Linux limit', 'tooLongCommand', `#/test/${FAILING}`, { reached: '.test-actions .copy-button[aria-disabled="true"]' }],
  ['test: focus on the rerun button above the Linux limit', 'tooLongCommand', `#/test/${FAILING}`, { arrange: (page) => page.locator('.test-actions .copy-button[aria-disabled="true"]').focus(), reached: '.test-actions .copy-button[aria-disabled="true"]:focus' }],
  ['overview: sidebar collapsed', 'sample', '#/', { arrange: click('[aria-controls="sidebar"]'), reached: '#sidebar[hidden]' }],
  ['header at 1600px', 'sample', '#/', { width: 1600 }],
  ['header at 360px', 'sample', '#/', { width: 360 }],
  ['header at 360px, sidebar open', 'sample', '#/', { width: 360, arrange: click('[aria-controls="sidebar"]'), reached: '#sidebar:not([hidden])' }],
  // 400 % zoom of 1280×720 and 1280×1024: the page scrolls as a whole.
  ['overview at 320x180', 'sample', '#/', { width: 320, height: 180 }],
  ['overview at 320x256', 'sample', '#/', { width: 320, height: 256 }],
  ['sidebar open at 320x180', 'sample', '#/', { width: 320, height: 180, arrange: click('[aria-controls="sidebar"]'), reached: '#sidebar:not([hidden])' }],
  ['tests at 320x256', 'sample', '#/tests', { width: 320, height: 256 }],
  ['test detail at 320x180', 'sample', `#/test/${FAILING}`, { width: 320, height: 180, reached: '.code-snippet' }],
  // Errors
  ['errors: run errors, groups, categories', 'sample', '#/errors'],
  ['errors: folded groups collapsed', 'cascade', '#/errors', { reached: 'details.after-timeout:not([open])' }],
  ['errors: folded groups expanded', 'cascade', '#/errors', { arrange: clickAll('details.after-timeout > summary'), reached: 'details.after-timeout[open]' }],
  ['errors: category', 'sample', '#/errors/category/Timeout'],
  ['error group with previous / next', 'cascade', '#/group/a1c0de000001', { reached: '.pager' }],
  // Suite health
  ['health: dimension bars, slowest, flaky, skipped with reasons and not run', 'sample', '#/health'],
  ['health: exact tables expanded', 'sample', '#/health', { arrange: clickAll('details.dimension-table > summary'), reached: 'details.dimension-table[open]' }],
  ['health: dimension tiles', 'tiles', '#/health', { reached: '[data-representation="tiles"]' }],
  ['health: tile details on focus', 'tiles', '#/health', { arrange: (page) => page.locator('.dimension-tile').first().focus(), reached: '.tile-details:not([hidden])' }],
  // Tests view
  ['tests', 'sample', '#/tests'],
  ['tests at 360px', 'sample', '#/tests', { width: 360 }],
  ['tests: facet menu open', 'sample', '#/tests', { arrange: click('.facets details > summary'), reached: '.facets details[open]' }],
  ['tests: active filter chips', 'sample', '#/tests?q=fails&status=failed&dim.Layer=api', { reached: '.filter-chips .chip' }],
  ['tests: +N expanded', 'many', '#/tests', { arrange: click('.test-chip-more'), reached: '.test-chip-more[aria-expanded="true"]' }],
  ['tests: empty state', 'sample', '#/tests?q=nothing-matches-this', { reached: '.empty-state' }],
  ['tests: failure point facet open', 'cascade', '#/tests', { arrange: click('.facet[data-facet="point"] > summary'), reached: '.facet[data-facet="point"][open]' }],
  ['tests: sorted column', 'sample', '#/tests?sort=duration:desc', { reached: 'th[aria-sort]' }],
  ['tests: 500-row cap', 'many', '#/tests', { reached: '.table-more' }],
  // Test detail
  ['test: flaky, attempt tabs', 'sample', `#/test/${FLAKY}`, { reached: '[role="tab"]' }],
  ['test: flaky, first attempt, text body expanded', 'sample', `#/test/${FLAKY}?attempt=0`, { arrange: clickAll('details.attachment-body > summary'), reached: 'details.attachment-body[open]' }],
  ['test: error with snippet, stack expanded', 'sample', `#/test/${FAILING}`, { arrange: clickAll('details.stack-details > summary'), reached: 'details.stack-details[open]' }],
  ['test: error at 360px', 'sample', `#/test/${FAILING}`, { width: 360, reached: '.code-snippet' }],
  ['test: all steps', 'sample', `#/test/${FAILING}?steps=all`, { reached: '.section-head [aria-pressed="true"]' }],
  ['test: screenshot thumbnails', 'sample', `#/test/${SCREENSHOT}`, { reached: '.thumb img' }],
  ['test: missing image and video', 'missingMedia', `#/test/${SCREENSHOT}`, { reached: '.media-missing' }],
  ['test: video, trace, comparison', 'sample', `#/test/${COMPARISON}`, { reached: '.video video' }],
  ['test: stdout and stderr expanded', 'sample', `#/test/${OUTPUT}`, { arrange: clickAll('details.output-block > summary'), reached: 'details.output-block[open]' }],
  ['test: skip reason', 'sample', `#/test/${SKIP_REASON}`, { reached: '.detail-skip' }],
  ['test: not run', 'sample', `#/test/${NOT_RUN}`, { reached: '.skip-explanation' }],
  ['test: raised after the test timeout', 'cascade', `#/test/${AFTER_TIMEOUT}`],
  // Comparison card
  ['comparison: diff', 'sample', `#/test/${COMPARISON}`, comparisonMode('Diff')],
  ['comparison: side by side', 'sample', `#/test/${COMPARISON}`, { ...comparisonMode('Side'), reached: '.cmp-side' }],
  ['comparison: slider', 'sample', `#/test/${COMPARISON}`, { ...comparisonMode('Slider'), reached: '.cmp-range' }],
  ['comparison: overlay', 'sample', `#/test/${COMPARISON}`, { ...comparisonMode('Overlay'), reached: '.cmp-opacity' }],
  ['comparison: slider at 360px', 'sample', `#/test/${COMPARISON}`, { ...comparisonMode('Slider'), width: 360, reached: '.cmp-range' }],
  // Lightbox and dialogs
  ['lightbox: screenshot', 'sample', `#/test/${SCREENSHOT}`, { arrange: click('.thumb'), reached: 'dialog.lightbox[open] img' }],
  ['lightbox: comparison', 'sample', `#/test/${COMPARISON}`, { arrange: clickText('button', 'Open in viewer'), reached: 'dialog.lightbox[open] .comparison' }],
  ['dialog: keyboard shortcuts', 'sample', '#/', { arrange: click('[aria-keyshortcuts="?"]'), reached: 'dialog.shortcuts-dialog[open]' }],
  ['dialog: copy fallback', 'sample', `#/test/${FAILING}`, { init: NO_CLIPBOARD, arrange: (page) => page.getByRole('button', { name: 'Copy rerun command for this test' }).click(), reached: 'dialog.copy-dialog[open]' }],
  ['not found', 'sample', '#/no/such/page'],
  // Forced colours: bars kept, pressed and selected states in system colours.
  ['forced colours: overview', 'sample', '#/', { forcedColors: true, reached: '.outcome-bar-part' }],
  ['forced colours: tests with active chips', 'sample', '#/tests?tag=%40smoke', { forcedColors: true, reached: '.test-chip-active' }],
  ['forced colours: flaky test, attempt tabs', 'sample', `#/test/${FLAKY}`, { forcedColors: true, reached: '[role="tab"]' }],
  ['test: trace with the bundled viewer', 'traceViewer', `#/test/${COMPARISON}`, { http: true, reached: '.trace-open' }],
  ['test: trace with the bundled viewer at 320px', 'traceViewer', `#/test/${COMPARISON}`, { http: true, width: 320, reached: '.trace-open' }],
  ['forced colours: trace with the bundled viewer', 'traceViewer', `#/test/${COMPARISON}`, { http: true, forcedColors: true, reached: '.trace-open' }],
  ['forced colours: comparison slider', 'sample', `#/test/${COMPARISON}`, { ...comparisonMode('Slider'), forcedColors: true, reached: '.cmp-range' }],
  // History (every state above runs without one: no history zone). The overview's verdict zone, the Tests view's
  // markers and facet, the test detail's strip, a selected run's details and disclosure; definitions closed and open.
  ['history: overview, states and definitions closed', 'history', '#/', { reached: '.verdict-history .history-help:not([open])' }],
  ['history: overview, definitions open', 'history', '#/', { arrange: click('.verdict-history .history-help > summary'), reached: '.verdict-history .history-help[open]' }],
  ['history: overview, signature break note', 'historyVersionBreak', '#/', { reached: '.history-notice' }],
  ['history: overview, skipped files note', 'historySkipped', '#/', { reached: '.history-notice' }],
  ['history: overview, first run of the stream', 'historyFirstRun', '#/', { reached: '.verdict-history .history-note' }],
  ['history: overview at 360px', 'history', '#/', { width: 360, reached: '.verdict-history' }],
  ['history: tests, markers and definitions closed', 'history', '#/tests', { reached: '.history-marker' }],
  ['history: tests, definitions open', 'history', '#/tests', { arrange: click('.history-help > summary'), reached: '.history-help[open]' }],
  ['history: tests, history facet open', 'history', '#/tests', { arrange: click('.facet[data-facet="history"] > summary'), reached: '.facet[data-facet="history"][open]' }],
  ['history: tests, filtered on a state', 'history', '#/tests?history=still-failing', { reached: '.history-marker' }],
  ['history: tests at 360px', 'history', '#/tests', { width: 360, reached: '.history-marker' }],
  ['history: test, strip', 'history', `#/test/${FAILING}`, { reached: '.strip-cell' }],
  ['history: test, state in the header, link focused', 'history', `#/test/${FAILING}`, { arrange: (page) => page.locator('.test-state-link').focus(), reached: '.test-state-link' }],
  // Reached once the chosen run's name says its details are open.
  ['history: test, run selected, its details open', 'history', `#/test/${FAILING}`, { arrange: (page) => page.locator('.strip-cell').nth(5).click(), reached: '.strip-cell:nth-child(6)[aria-selected="true"][aria-label$=", details shown below"]' }],
  ['history: test, current run selected', 'history', `#/test/${FAILING}`, { arrange: (page) => page.locator('.strip-cell').last().click(), reached: '.strip-current[aria-selected="true"][aria-label^="This run: "][aria-label$=", details shown below"]' }],
  ['history: test, other streams closed', 'historyStreams', `#/test/${FAILING}`, { reached: 'details.history-more:not([open])' }],
  ['history: test, other streams open', 'historyStreams', `#/test/${FAILING}`, { arrange: click('details.history-more > summary'), reached: 'details.history-more[open]' }],
  ['history: test, no retries, disclosure open', 'historyNoRetries', `#/test/${FAILING}`, { arrange: click('details.history-more > summary'), reached: 'details.history-more[open]' }],
  ['history: test, every earlier run excluded', 'historyAllExcluded', `#/test/${FAILING}`, { reached: '.strip-excluded' }],
  ['history: test, first run, other streams open', 'historyFirstRun', `#/test/${FAILING}`, { arrange: click('details.history-more > summary'), reached: 'details.history-more[open]' }],
  ['history: test, run selected, its error extract cut', 'history', `#/test/${CUT_EXTRACT}`, { arrange: (page) => page.locator('.strip-cell').nth(1).click(), reached: '.run-selected-cut' }],
  ['history: test at 320px, run selected, its error extract cut', 'history', `#/test/${CUT_EXTRACT}`, { width: 320, arrange: (page) => page.locator('.strip-cell').nth(1).click(), reached: '.run-selected-cut' }],
  ['history: test at 320px, run selected', 'history', `#/test/${FAILING}`, { width: 320, arrange: (page) => page.locator('.strip-cell').nth(2).click(), reached: '.run-selected' }],
  ['forced colours: history, state in the header and the section', 'history', `#/test/${FAILING}`, { forcedColors: true, reached: '.test-state-link' }],
  ['forced colours: test detail, the source frame focused', 'sample', `#/test/${FAILING}`, { forcedColors: true, width: 360, arrange: (page) => page.locator('.code-scroll').first().focus(), reached: '.code-scroll[role="region"]:focus' }],
  ['test detail at 360px, the source frame focused', 'sample', `#/test/${FAILING}`, { width: 360, arrange: (page) => page.locator('.code-scroll').first().focus(), reached: '.code-scroll[role="region"]:focus' }],
  ['forced colours: history, run selected', 'history', `#/test/${FAILING}`, { forcedColors: true, arrange: (page) => page.locator('.strip-cell').nth(5).click(), reached: '.run-selected' }],
  ['forced colours: history, run selected, its error extract cut', 'history', `#/test/${CUT_EXTRACT}`, { forcedColors: true, arrange: (page) => page.locator('.strip-cell').nth(1).click(), reached: '.run-selected-cut' }],
  // Notes and exclusions (loupe.notes.json): the verdict note of an invalid file, the copy buttons and the text
  // next to them (file read, absent at a path with a folder), a run's reasons and note, the fallback dialog.
  ['notes: overview, the invalid notes file note', 'historyNotesInvalid', '#/', { reached: '.verdict-history .history-notice' }],
  ['notes: run details, copy exclusion, file read', 'historyNotes', '#/run-details', { reached: '.run-details-exclude .copy-button' }],
  ['notes: run details, copy exclusion, no file yet at ../shared/', 'historyNotesAbove', '#/run-details', { reached: '.run-details-exclude .copy-button' }],
  ['notes: test, run selected, both reasons, a note and the copy button', 'historyNotesAndLaunch', `#/test/${FAILING}`, { arrange: runCell('dev-local-9'), reached: '.run-selected .copy-button' }],
  ['notes: test, run selected, its error extract cut and the copy button', 'historyNotes', `#/test/${CUT_EXTRACT}`, { arrange: (page) => page.locator('.strip-cell').nth(1).click(), reached: '.run-selected-cut' }],
  ['notes: test, current run selected, copy exclusion', 'historyNotes', `#/test/${FAILING}`, { arrange: (page) => page.locator('.strip-cell').last().click(), reached: '.run-selected .copy-button' }],
  ['notes: test, run selected, no file yet at ../shared/', 'historyNotesAbove', `#/test/${FAILING}`, { arrange: (page) => page.locator('.strip-cell').nth(5).click(), reached: '.run-selected-copy-note' }],
  ['notes: test at 320px, run selected, both reasons, a note and the copy button', 'historyNotesAndLaunch', `#/test/${FAILING}`, { width: 320, arrange: runCell('dev-local-9'), reached: '.run-selected .copy-button' }],
  ['notes: test, header state chip focused, run selected', 'historyNotes', `#/test/${CUT_EXTRACT}`, { arrange: async (page) => { await page.locator('.strip-cell').nth(1).click(); await page.locator('.test-state-link').focus(); }, reached: '.test-state-link:focus' }],
  ['notes: copy exclusion fallback dialog', 'historyNotes', `#/test/${FAILING}`, { init: NO_CLIPBOARD, arrange: async (page) => { await page.locator('.strip-cell').nth(5).click(); await page.locator('.run-selected .copy-button').click(); }, reached: 'dialog.copy-dialog[open]' }],
  ['forced colours: notes, the invalid notes file note', 'historyNotesInvalid', '#/', { forcedColors: true, reached: '.verdict-history .history-notice' }],
  ['forced colours: notes, run details, copy exclusion', 'historyNotes', '#/run-details', { forcedColors: true, reached: '.run-details-exclude .copy-button' }],
  ['forced colours: notes, run selected, both reasons, a note and the copy button', 'historyNotesAndLaunch', `#/test/${FAILING}`, { forcedColors: true, arrange: runCell('dev-local-9'), reached: '.run-selected .copy-button' }],
  ['forced colours: notes, run selected, no file yet at ../shared/', 'historyNotesAbove', `#/test/${FAILING}`, { forcedColors: true, arrange: (page) => page.locator('.strip-cell').nth(5).click(), reached: '.run-selected-copy-note' }],
  ['forced colours: history, overview note', 'historyVersionBreak', '#/', { forcedColors: true, reached: '.history-notice' }],
  ['trimmed: overview, what the report left out', 'historyTrimmed', '#/', { reached: '.verdict-history > h3 + .history-notice' }],
  ['trimmed: overview, other streams and the oldest runs left out', 'historyTrimmedParts', '#/', { reached: '.verdict-history .history-notice ~ .history-notice' }],
  ['trimmed: test, a run whose errors were left out selected', 'historyTrimmed', `#/test/${TRIMMED_FAILING}`, { arrange: oldestFailed, reached: '.run-selected .history-note' }],
  ['trimmed: test, other streams open, some left out', 'historyTrimmedParts', `#/test/${FAILING}`, { arrange: click('details.history-more > summary'), reached: 'details.history-more[open]' }],
  ['forced colours: trimmed, overview, what the report left out', 'historyTrimmed', '#/', { forcedColors: true, reached: '.verdict-history > h3 + .history-notice' }],
  ['forced colours: trimmed, a run whose errors were left out selected', 'historyTrimmed', `#/test/${TRIMMED_FAILING}`, { forcedColors: true, arrange: oldestFailed, reached: '.run-selected .history-note' }],
  // Test selections: the header pill (an npm script first, a selection longer than the header), the verdict's
  // comparison and the never-compared line, a run of another selection or recorded without one selected with the
  // line about the strip's dot, and the Test selection group of Run details.
  ['selection: overview, the pill with an npm script, compared with the same selection', 'historyTwoSelections', '#/', { reached: '.verdict-history .history-delta' }],
  ['selection: header at 640px, a long selection cut', 'longSelection', '#/', { width: 640, reached: '.scope-pill' }],
  ['selection: header at 360px, the short pill', 'longSelection', '#/', { width: 360, reached: '.scope-pill-short' }],
  ['selection: pill focused', 'longSelection', '#/', { arrange: (page) => page.locator('.scope-pill').focus(), reached: '.scope-pill:focus' }],
  ['selection: run details, every row of the test selection', 'longSelection', '#/run-details', { reached: '#w-run-details:focus' }],
  ['selection: run details at 320px', 'longSelection', '#/run-details', { width: 320, reached: '.run-details-selection' }],
  ['selection: run details of a selection that could not be read, with its scope row', 'unknownSelection', '#/run-details', { reached: '#w-run-details:focus' }],
  ['selection: overview, the current run never compared', 'historyNotComparable', '#/', { reached: '.verdict-history .history-note' }],
  ['selection: test, a run of another selection selected', 'historyTwoSelections', `#/test/${FAILING}`, { arrange: click('.strip-flagged'), reached: '.run-selected' }],
  ['selection: test, a run recorded without its selection selected', 'historyNoSelection', `#/test/${FAILING}`, { arrange: click('.strip-flagged'), reached: '.run-selected' }],
  ['selection: test, a run never compared selected', 'historyNotComparable', `#/test/${FAILING}`, { arrange: click('.strip-flagged'), reached: '.run-selected' }],
  ['selection: test at 320px, a run of another selection selected', 'historyTwoSelections', `#/test/${FAILING}`, { width: 320, arrange: click('.strip-flagged'), reached: '.run-selected' }],
  ['forced colours: selection, the long pill and run details', 'longSelection', '#/run-details', { forcedColors: true, reached: '.run-details-selection' }],
  ['forced colours: selection, a run of another selection selected', 'historyTwoSelections', `#/test/${FAILING}`, { forcedColors: true, arrange: click('.strip-flagged'), reached: '.run-selected' }],
  // Uncommitted changes: the Code group of Run details, and the facts of a selected run, yes, no and unknown.
  ['git: run details, a commit with uncommitted changes', 'uncommitted', '#/run-details', { reached: '.run-details dd:text-is("yes")' }],
  ['git: run details at 320px, a commit with uncommitted changes', 'uncommitted', '#/run-details', { width: 320, reached: '.run-details dd:text-is("yes")' }],
  ['git: test, a run with uncommitted changes selected', 'history', `#/test/${FAILING}`, { arrange: runCell('dev-local-3'), reached: '.run-selected-facts li:text-is("Uncommitted changes: yes")' }],
  ['git: test, a run without uncommitted changes selected', 'history', `#/test/${FAILING}`, { arrange: runCell('dev-local-4'), reached: '.run-selected-facts li:text-is("Uncommitted changes: no")' }],
  ['git: test, a run that did not say selected', 'history', `#/test/${FAILING}`, { arrange: runCell('dev-local-8'), reached: '.run-selected-facts li:text-is("Uncommitted changes: unknown")' }],
  ['forced colours: git, run details, a commit with uncommitted changes', 'uncommitted', '#/run-details', { forcedColors: true, reached: '.run-details dd:text-is("yes")' }],
];

/** A file at each attachment path of `report` that a viewer shows: PNGs and a recorded video. */
async function writeMedia(report: LoupeReport, root: string, browser: Browser): Promise<void> {
  const recording = await browser.newContext({ recordVideo: { dir: path.join(root, 'recording'), size: { width: 320, height: 180 } } });
  const recorded = await recording.newPage();
  await recorded.setContent('<p style="font: 40px sans-serif">video</p>');
  await recorded.waitForTimeout(500);
  await recording.close();
  const video = await recorded.video()!.path();
  const attachments = report.tests.flatMap((test) => test.attempts.flatMap((attempt) => attempt.attachments));
  for (const { path: file, contentType, comparison } of attachments) {
    if (!file || !/^(image|video)\//.test(contentType)) continue;
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    if (contentType.startsWith('video/')) copyFileSync(video, target);
    // Playwright's diff takes the larger size: actual and diff wider than expected.
    else writeFileSync(target, comparison?.role === 'expected' ? solidPng(100, 100, [220, 0, 0]) : solidPng(160, 100, [0, 0, 220]));
  }
}

function variants(sample: LoupeReport): Record<PlainDataset, LoupeReport> {
  const missing = (name: string, contentType: string, kind: Attachment['kind']): Attachment => ({
    name,
    contentType,
    kind,
    path: `data/missing/${name}`,
    body: null,
    comparison: null,
  });
  // Failed tests with titles of 3,000 characters, in the file of FAILING: a long rerun command.
  const longTitles = (count: number): LoupeReport => {
    const failing = sample.tests.find((test) => test.id === FAILING);
    if (!failing) throw new Error('No failing test in the sample');
    const added = Array.from({ length: count }, (_, index) => ({ ...failing, id: `${index}`.padStart(16, 'f'), title: `${index} ${'x'.repeat(3000)}` }));
    return { ...sample, tests: [...sample.tests, ...added] };
  };
  return {
    sample,
    longCommand: longTitles(3),
    tooLongCommand: longTitles(50),
    // The sample, its settings saying the trace viewer was copied.
    traceViewer: sample,
    cascade: cascadeReport(),
    // A commit, its branch and remote, with uncommitted changes: the whole Code group of Run details.
    uncommitted: {
      ...sample,
      run: { ...sample.run, git: { commit: '4fe7a5e1c2d3b4a5968778695a4b3c2d1e0f9a8b', branch: 'feature/checkout', remote: 'https://github.com/qartisan/playwright-loupe', dirty: true } },
    },
    // A selection that could not be read: the scope row of Run details.
    unknownSelection: {
      ...sample,
      run: { ...sample.run, selection: { ...sample.run.selection, id: null, source: 'unknown', grepInvert: [], config: null, notComparable: ['unknown'] } },
    },
    // An npm script over five projects, a long grep, files, a test list, --no-deps, repeat each and an unknown option.
    longSelection: {
      ...sample,
      run: {
        ...sample.run,
        scopeReasons: ['file-filter', 'grep', 'project-filter', 'test-list', 'unknown-option'],
        selection: {
          ...sample.run.selection,
          script: 'regression-nightly',
          projects: ['admin', 'app', 'billing', 'checkout', 'webhooks'],
          noDeps: true,
          grep: [{ source: `@regression|${'x'.repeat(60)}`, flags: 'gi', from: 'cli' }, { source: '@e2e', flags: 'i', from: 'config' }],
          files: ['tests/cart.spec.ts:12', 'tests/checkout/payment.spec.ts'],
          testList: 'lists/nightly.txt',
          repeatEach: 2,
          unknownOptions: ['--new-option'],
          notComparable: ['unknown-option'],
        },
      },
    },
    // Without stacks, no function is common to several failures: no failure points card.
    noPoints: {
      ...sample,
      tests: sample.tests.map((test) => ({
        ...test,
        attempts: test.attempts.map((attempt) => ({ ...attempt, errors: attempt.errors.map((error) => ({ ...error, stack: null })) })),
      })),
    },
    // 20 values of one dimension: tiles. As in renderer-build.test.ts.
    tiles: {
      ...sample,
      tests: sample.tests.map((test, index) => {
        const module = (test.outcome === 'failed' || test.outcome === 'flaky' ? 0 : 10) + (index % 10);
        return { ...test, dimensions: { ...test.dimensions, module: [`m${String(module).padStart(2, '0')}`] } };
      }),
      dimensions: [...sample.dimensions, { name: 'module', source: 'tag', key: 'module', values: null }],
    },
    // Past the 500-row cap, and more chips per row than the 4 shown collapsed.
    many: {
      ...sample,
      tests: Array.from({ length: 600 }, (_, index) => {
        const test = sample.tests[index % sample.tests.length]!;
        return { ...test, id: index.toString(16).padStart(16, '0'), title: `${test.title} #${index}`, tags: [...test.tags, '@nightly', '@regression', '@slow', '@eu', '@mobile'] };
      }),
    },
    missingMedia: {
      ...sample,
      tests: sample.tests.map((test) =>
        test.id !== SCREENSHOT
          ? test
          : {
              ...test,
              attempts: test.attempts.map((attempt, index) =>
                index > 0 ? attempt : { ...attempt, attachments: [...attempt.attachments, missing('gone.png', 'image/png', 'screenshot'), missing('gone.webm', 'video/webm', 'video')] },
              ),
            },
      ),
    },
  };
}

describe('accessibility harness', { timeout: 30_000 }, () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch();
  });

  afterAll(async () => {
    await browser?.close();
  });

  const BROKEN = `<!doctype html><html lang="en"><head><title>Broken</title></head><body><main>
    <h1>Broken</h1><input type="text"><p style="color: #c8c8c8; background: #ffffff">Low contrast</p>
  </main></body></html>`;

  it('fails on a missing label and on low contrast', async () => {
    const page = await browser.newPage();
    await page.setContent(BROKEN);
    const { failures } = await audit(page);
    expect(failures.map(({ rule, wcag }) => [rule, wcag]).sort()).toEqual([
      ['color-contrast', true],
      ['label', true],
    ]);
    await page.close();
  });

  it('moves an allowlisted finding out of the failures, by rule and selector only', async () => {
    const page = await browser.newPage();
    await page.setContent(BROKEN);
    const entry: AllowEntry = { rule: 'label', selector: 'input[type="text"]', reason: 'test' };
    const otherRule: AllowEntry = { rule: 'color-contrast', selector: 'input', reason: 'test' };
    const { failures, allowed } = await audit(page, [entry, otherRule]);
    expect(failures.map(({ rule }) => rule)).toEqual(['color-contrast']);
    expect(allowed.map(({ entry: used, finding }) => [used, finding.rule])).toEqual([[entry, 'label']]);
    await page.close();
  });

  it('is never part of the report bundle', () => {
    expect(readFileSync(RENDERER, 'utf8')).not.toMatch(/axe-core|axe\.run|Deque/);
  });
});

describe('accessibility matrix (axe-core, file://)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let workDir: string;
  let server: Server;
  let origin: string;
  const urls = {} as Record<Dataset, string>;
  const used = new Set<AllowEntry>();
  const listed = new Map<string, Set<string>>();

  /** Records a finding for the summary printed after the run: one line per rule and impact, with its states. */
  function list(kind: string, finding: Finding, state: string): void {
    const key = `${kind} ${finding.rule} (${finding.impact ?? 'no impact'}): ${finding.help}`;
    listed.set(key, (listed.get(key) ?? new Set()).add(state));
  }

  beforeAll(async () => {
    assertBuilt();
    workDir = mkdtempSync(path.join(tmpdir(), 'loupe-a11y-'));
    browser = await chromium.launch();
    const sample = JSON.parse(readFileSync(SAMPLE, 'utf8')) as LoupeReport;
    await writeMedia(sample, workDir, browser);
    const template = readFileSync(RENDERER, 'utf8');
    for (const [name, report] of Object.entries(variants(sample)) as Array<[PlainDataset, LoupeReport]>) {
      const file = path.join(workDir, `${name}.html`);
      const traceViewer = name === 'traceViewer' ? 'trace-viewer' : null;
      writeFileSync(file, injectSettings(injectData(template, report), { ...DEFAULT_RENDERER_SETTINGS, title: 'Storefront', traceViewer }));
      urls[name] = pathToFileURL(file).href;
    }
    for (const [name, scenario] of Object.entries(HISTORY_DATASETS) as Array<[keyof typeof HISTORY_DATASETS, HistoryScenario]>) {
      const derived = historyScenario(scenario, sample);
      const { report } = derived;
      const variant = HISTORY_BLOCKS[name];
      const history = variant && derived.history ? variant(derived.history) : derived.history;
      const file = path.join(workDir, `${name}.html`);
      writeFileSync(file, injectHistory(injectSettings(injectData(template, report), { ...DEFAULT_RENDERER_SETTINGS, title: 'Storefront' }), history));
      urls[name] = pathToFileURL(file).href;
    }
    server = createServer((req, res) => {
      const file = path.join(workDir, decodeURIComponent(new URL(req.url ?? '/', 'http://server').pathname));
      if (!existsSync(file) || !statSync(file).isFile()) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, file.endsWith('.html') ? { 'content-type': 'text/html; charset=utf-8' } : {});
      createReadStream(file).pipe(res);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    server?.close();
    if (workDir) rmSync(workDir, { recursive: true, force: true });
    if (listed.size > 0) {
      const lines = [...listed].map(([key, states]) => `- ${key}\n    ${states.size} states, e.g. ${[...states].slice(0, 3).join('; ')}`);
      console.info(`Accessibility findings listed, not failing:\n${lines.join('\n')}`);
    }
  });

  describe.each(['light', 'dark'] as const)('%s theme', (theme) => {
    it.each(MATRIX)('%s', async (name, dataset, hash, options = {}) => {
      const context = await browser.newContext({
        colorScheme: theme,
        forcedColors: options.forcedColors ? 'active' : 'none',
        viewport: { width: options.width ?? 1300, height: options.height ?? 900 },
      });
      if (options.init) await context.addInitScript({ content: options.init });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error' && !isMissingAttachmentFile(message, page)) errors.push(message.text());
      });
      await page.goto(`${options.http ? `${origin}/${dataset}.html` : urls[dataset]}${hash}`);
      await page.locator('.main h1').first().waitFor();
      await options.arrange?.(page);
      if (options.reached) await page.locator(options.reached).first().waitFor({ state: 'attached' });

      const result = await audit(page, A11Y_ALLOWLIST);
      const state = `${theme}: ${name}`;
      for (const { entry } of result.allowed) used.add(entry);
      for (const finding of result.listed) list(finding.wcag ? 'WCAG' : 'best practice', finding, state);
      for (const finding of result.incomplete) list('needs review', finding, state);
      expect(result.failures.map(describeFinding)).toEqual([]);
      expect(errors).toEqual([]);
      await context.close();
    });
  });

  describe('landmarks, skip link and code snippets', () => {
    async function open(url: string, width = 1300): Promise<Page> {
      const page = await browser.newPage({ viewport: { width, height: 700 } });
      await page.goto(url);
      await page.locator('.main h1').first().waitFor();
      return page;
    }

    /** Presses Tab until `selector` has focus, at most `limit` times; false if it never does. */
    async function tabTo(page: Page, selector: string, limit = 80): Promise<boolean> {
      for (let index = 0; index < limit; index++) {
        await page.keyboard.press('Tab');
        if (await page.locator(selector).first().evaluate((element) => element === element.ownerDocument.activeElement)) return true;
      }
      return false;
    }

    const outlineOf = (page: Page) => page.evaluate<string>('getComputedStyle(document.activeElement).outlineStyle');

    it('has one banner, one main and the sidebar navigation', async () => {
      const page = await open(`${urls.sample}#/`);
      expect(await page.getByRole('banner').count()).toBe(1);
      // The header alone: the partial run pill is inside it, there is no banner.
      expect(await page.getByRole('banner').locator(':scope > *').count()).toBe(1);
      expect(await page.locator('.banner, .banner-partial, [role="note"]').count()).toBe(0);
      expect(await page.getByRole('main').count()).toBe(1);
      expect(await page.getByRole('navigation', { name: 'Report' }).count()).toBe(1);
      await page.close();
    });

    it.each([
      ['the overview', 'sample', '#/'],
      ['the Tests view', 'sample', '#/tests'],
      ['a test, with its pager', 'sample', `#/test/${COMPARISON}`],
      ['an error group, with its pager', 'cascade', '#/group/a1c0de000001'],
    ] as const)('keeps the landmarks unique on %s: one banner, one main, every navigation named differently', async (_, dataset, hash) => {
      const page = await open(`${urls[dataset]}${hash}`);
      expect(await page.getByRole('banner').count()).toBe(1);
      expect(await page.getByRole('main').count()).toBe(1);
      expect(await page.getByRole('navigation', { name: 'Report', exact: true }).count()).toBe(1);
      const names = await page.locator('nav').evaluateAll((navs) => navs.map((nav) => nav.getAttribute('aria-label') ?? ''));
      expect(names.every((name) => name.trim() !== ''), names.join(' | ')).toBe(true);
      expect(new Set(names).size, names.join(' | ')).toBe(names.length);
      await page.close();
    });

    it('names every data table by its caption, the title of its view, section, card or dialog', async () => {
      const named = async (url: string, name: string, arrange?: (page: Page) => Promise<unknown>) => {
        const page = await open(url);
        await arrange?.(page);
        const table = page.getByRole('table', { name, exact: true });
        expect(await table.count(), name).toBe(1);
        expect(await table.evaluate((element) => [element.getAttribute('aria-label'), element.getAttribute('aria-labelledby')])).toEqual([null, null]);
        await page.close();
      };
      await named(`${urls.sample}#/tests`, 'Tests');
      await named(`${urls.cascade}#/group/a1c0de000001`, 'Affected tests');
      await named(`${urls.sample}#/health`, 'Layer', (page) => page.locator('[data-dimension="Layer"] details.dimension-table > summary').click());
      await named(`${urls.sample}#/`, 'Keyboard shortcuts', (page) => page.getByRole('button', { name: 'Keyboard shortcuts' }).click());
    });

    it('keeps one main landmark on the load error page', async () => {
      const file = path.join(workDir, 'unreadable.html');
      writeFileSync(file, injectSettings(injectData(readFileSync(RENDERER, 'utf8'), { schemaVersion: 99 }), DEFAULT_RENDERER_SETTINGS));
      const page = await browser.newPage();
      await page.goto(pathToFileURL(file).href);
      await page.getByRole('alert').waitFor();
      expect(await page.getByRole('main').count()).toBe(1);
      expect(await page.getByRole('main').getByRole('alert').count()).toBe(1);
      await page.close();
    });

    it.each([1300, 360])('skips to the content from the first Tab, without changing the hash, at %ipx', async (width) => {
      const page = await open(`${urls.sample}#/health`, width);
      const skip = page.getByRole('button', { name: 'Skip to content' });
      expect(await skip.boundingBox()).toMatchObject({ width: 1, height: 1 });
      await page.keyboard.press('Tab');
      expect(await skip.evaluate((element) => element === element.ownerDocument.activeElement)).toBe(true);
      // Shown while focused, inside the viewport, with the focus ring.
      const box = (await skip.boundingBox())!;
      expect(box.width).toBeGreaterThan(24);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(await outlineOf(page)).toBe('solid');
      await page.keyboard.press('Enter');
      expect(await page.locator('.main').evaluate((element) => element === element.ownerDocument.activeElement)).toBe(true);
      expect(new URL(page.url()).hash).toBe('#/health');
      // From there, the keyboard scrolls the content.
      await page.keyboard.press('PageDown');
      await expect.poll(() => page.locator('.main').evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
      await page.close();
    });

    /** Whether the focused element is the tree's single tab stop, in the visible sidebar. */
    const treeRowFocused = (page: Page) =>
      page.evaluate<boolean>(`(() => {
        const element = document.activeElement;
        return element.matches('#sidebar [role="treeitem"][tabindex="0"]') && !document.getElementById('sidebar').hidden;
      })()`);

    it.each([1300, 360])('skips to the test list from the second Tab, opening the sidebar at %ipx', async (width) => {
      const page = await open(`${urls.sample}#/health`, width);
      const skip = page.getByRole('button', { name: 'Skip to test list' });
      expect(await skip.boundingBox()).toMatchObject({ width: 1, height: 1 });
      await page.keyboard.press('Tab');
      expect(await page.evaluate<string>('document.activeElement.textContent')).toBe('Skip to content');
      await page.keyboard.press('Tab');
      expect(await skip.evaluate((element) => element === element.ownerDocument.activeElement)).toBe(true);
      // Shown while focused, inside the viewport, with the focus ring.
      const box = (await skip.boundingBox())!;
      expect(box.width).toBeGreaterThan(24);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(await outlineOf(page)).toBe('solid');
      // The narrow sidebar starts closed: the button opens it.
      expect(await page.locator('#sidebar').isHidden()).toBe(width === 360);
      await page.keyboard.press('Enter');
      await expect.poll(() => treeRowFocused(page)).toBe(true);
      expect(new URL(page.url()).hash).toBe('#/health');
      // From there, the arrow keys move in the tree.
      const before = await page.evaluate<string>('document.activeElement.textContent');
      await page.keyboard.press('ArrowDown');
      expect(await treeRowFocused(page)).toBe(true);
      expect(await page.evaluate<string>('document.activeElement.textContent')).not.toBe(before);
      await page.close();
    });

    it('skips to the row of the current test, and reopens a collapsed sidebar', async () => {
      const page = await open(`${urls.sample}#/test/${COMPARISON}`);
      await page.getByRole('button', { name: 'Hide sidebar' }).click();
      expect(await page.locator('#sidebar').isHidden()).toBe(true);
      await page.getByRole('button', { name: 'Skip to test list' }).focus();
      await page.keyboard.press('Enter');
      await expect.poll(() => treeRowFocused(page)).toBe(true);
      expect(await page.evaluate<string | null>('document.activeElement.getAttribute("aria-current")')).toBe('page');
      await page.close();
    });

    it('skips to the "Tests" heading of the sidebar when no row matches the search', async () => {
      const page = await open(`${urls.sample}#/tests?q=no-test-has-this-title`);
      await page.locator('.tree-empty').waitFor();
      await page.getByRole('button', { name: 'Skip to test list' }).focus();
      await page.keyboard.press('Enter');
      await expect.poll(() => page.evaluate<string>('document.activeElement.id')).toBe('tree-heading');
      // Tab continues in the sidebar, after the heading.
      await page.keyboard.press('Tab');
      expect(await page.evaluate<string>('document.activeElement.textContent')).toBe('Expand all');
      await page.close();
    });

    it('reaches the partial run pill with Tab, after the status, and moves focus to Run details', async () => {
      const page = await open(`${urls.sample}#/tests`);
      expect(await tabTo(page, '.scope-pill')).toBe(true);
      expect(await outlineOf(page)).toBe('solid');
      expect(await page.evaluate<string>('getComputedStyle(document.activeElement).textDecorationLine')).toBe('underline');
      // Label in name (WCAG 2.5.3): the name starts with the visible text.
      const pill = page.locator('.scope-pill');
      const visible = await pill.innerText();
      expect(await pill.getAttribute('aria-label')).toBe(`${visible}. Show details in Run details`);
      await page.keyboard.press('Enter');
      await expect.poll(() => page.evaluate<string>('document.activeElement.id')).toBe('w-run-details');
      expect(await page.evaluate<string>('location.hash')).toBe('#/run-details');
      // The keyboard continues from there: Shift+Tab reaches the content just before it, not the header.
      await page.keyboard.press('Shift+Tab');
      expect(
        await page.evaluate<boolean>(
          'document.querySelector("main").contains(document.activeElement) && !!(document.activeElement.compareDocumentPosition(document.getElementById("w-run-details")) & Node.DOCUMENT_POSITION_FOLLOWING)',
        ),
      ).toBe(true);
      await page.close();
    });

    it('reaches a video with Tab and shows the focus ring', async () => {
      const page = await open(`${urls.sample}#/test/${COMPARISON}`);
      expect(await tabTo(page, '.video video')).toBe(true);
      expect(await outlineOf(page)).toBe('solid');
      await page.close();
    });

    it('reaches a code snippet with Tab, shows the focus ring and scrolls it with the arrow keys', async () => {
      const page = await open(`${urls.sample}#/test/${FAILING}`, 360);
      const snippet = page.locator('.code-scroll').first();
      expect(await snippet.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
      expect(await tabTo(page, '.code-scroll')).toBe(true);
      expect(await outlineOf(page)).toBe('solid');
      for (let index = 0; index < 5; index++) await page.keyboard.press('ArrowRight');
      await expect.poll(() => snippet.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
      await page.close();
    });
  });

  describe('hit areas of small targets (WCAG 2.5.8)', () => {
    /**
     * For up to `limit` visible targets matching `selector`, failures as text:
     * - the hit area (the target's box, or its ::after box when larger) is at
     *   least 24×24 px;
     * - it overlaps no other interactive element nor its hit area;
     * - points 1.5 px inside each edge of a 24×24 box centred on the target
     *   hit it: the pseudo-element really takes the pointer beyond the
     *   visible box. Not on the very edge: hit testing snaps to whole pixels,
     *   and areas of neighbours 4 px apart touch exactly.
     * - the pseudo-element is invisible.
     */
    const hitFailures = (page: Page, selector: string, limit = 40): Promise<string[]> =>
      page.evaluate<string[]>(`(() => {
        const failures = [];
        const name = (element) => element.tagName.toLowerCase() + '.' + String(element.className).split(' ')[0] + ' "' + element.textContent.trim().slice(0, 20) + '"';
        const hitBox = (element) => {
          const box = element.getBoundingClientRect();
          const after = getComputedStyle(element, '::after');
          if (after.content === 'none' || after.position !== 'absolute') return box;
          const left = box.left + element.clientLeft + parseFloat(after.left);
          const top = box.top + element.clientTop + parseFloat(after.top);
          const area = { left, top, right: left + parseFloat(after.width), bottom: top + parseFloat(after.height) };
          return { left: Math.min(area.left, box.left), top: Math.min(area.top, box.top), right: Math.max(area.right, box.right), bottom: Math.max(area.bottom, box.bottom) };
        };
        // checkVisibility: the content of a closed <details> still has client rects.
        const shown = (element) => element.checkVisibility() && !element.closest('.visually-hidden');
        const all = [...document.querySelectorAll('a[href], button, summary, input, select, textarea, [tabindex="0"]')].filter(shown);
        const targets = [...document.querySelectorAll(${JSON.stringify(selector)})].filter(shown).slice(0, ${limit});
        if (targets.length === 0) return ['no target for ' + ${JSON.stringify(selector)}];
        for (const target of targets) {
          target.scrollIntoView({ block: 'center', inline: 'center' });
          const area = hitBox(target);
          const width = area.right - area.left;
          const height = area.bottom - area.top;
          if (width < 23.99 || height < 23.99) failures.push(name(target) + ': hit area ' + width.toFixed(2) + 'x' + height.toFixed(2));
          for (const other of all) {
            if (other === target || other.contains(target) || target.contains(other)) continue;
            const box = hitBox(other);
            const overlap = Math.min(area.right, box.right) - Math.max(area.left, box.left) > 0.01 && Math.min(area.bottom, box.bottom) - Math.max(area.top, box.top) > 0.01;
            if (overlap) failures.push(name(target) + ': overlaps ' + name(other));
          }
          const box = target.getBoundingClientRect();
          const x = box.left + box.width / 2;
          const y = box.top + box.height / 2;
          const dx = Math.max(box.width, 24) / 2 - 1.5;
          const dy = Math.max(box.height, 24) / 2 - 1.5;
          for (const [px, py] of [[x - dx, y], [x + dx, y], [x, y - dy], [x, y + dy]]) {
            const hit = document.elementFromPoint(px, py);
            if (!hit || !(hit === target || target.contains(hit))) failures.push(name(target) + ': ' + px.toFixed(1) + ',' + py.toFixed(1) + ' hits ' + (hit ? name(hit) : 'nothing'));
          }
          const after = getComputedStyle(target, '::after');
          if (after.backgroundColor !== 'rgba(0, 0, 0, 0)' || after.borderTopStyle !== 'none' || after.content !== '""') failures.push(name(target) + ': visible hit area');
        }
        return failures;
      })()`);

    it.each([
      ['tests: chips and +N, expanded', 'many', '#/tests', 1300, ['.test-chip', '.test-chip-more', '.sort-button', '.tree-toolbar .text-button']],
      ['tests at 360px: chips and +N', 'many', '#/tests', 360, ['.test-chip', '.test-chip-more', '.sort-button']],
      ['tests: active filters', 'sample', '#/tests?tag=%40smoke', 1300, ['.filter-chips .text-button', '.filter-indicator .text-button', '.test-chip-active']],
      ['header: partial run pill', 'sample', '#/', 1300, ['.scope-pill']],
      ['header at 360px: partial run pill', 'sample', '#/', 360, ['.scope-pill']],
      ['health: table disclosures', 'sample', '#/health', 1300, ['.dimension-table > summary']],
      ['errors: run error stack', 'sample', '#/errors', 1300, ['.run-error summary']],
      ['test: stack and text body', 'sample', `#/test/${FLAKY}?attempt=0`, 1300, ['.stack-details > summary', '.attachment-body > summary']],
      ['test: output', 'sample', `#/test/${OUTPUT}`, 1300, ['.output-block > summary']],
    ] as const)('%s', async (_, dataset, hash, width, selectors) => {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      await page.goto(`${urls[dataset]}${hash}`);
      await page.locator('.main h1').first().waitFor();
      if (dataset === 'many') await page.locator('.test-chip-more').first().click();
      const failures: string[] = [];
      for (const selector of selectors) failures.push(...(await hitFailures(page, selector)));
      expect(failures).toEqual([]);
      await page.close();
    });
  });

  it('uses every allowlist entry', () => {
    expect(A11Y_ALLOWLIST.filter((entry) => !used.has(entry)).map(({ rule, selector }) => `${rule} on ${selector}`)).toEqual([]);
  });
});
