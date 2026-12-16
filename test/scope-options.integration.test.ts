import { describe, expect, it } from 'vitest';
import { optionChoices, optionKind, optionRole, type OptionKind } from '../src/core/scope.js';
import { playwright } from './helpers/fixtures.js';

/**
 * Run scope reads the `playwright test` command line, and must know how each
 * option is parsed: the value of an option it does not know is taken as a
 * file filter, and the run is wrongly `partial`. This reads
 * `playwright test --help` of the installed Playwright, so the CI job on the
 * latest Playwright and the weekly run fail on the next new option.
 */

interface HelpOption {
  names: string[];
  /** As commander shows it: `<x...>` variadic, `<x>` value, `[x]` optional, nothing for a flag. */
  kind: Exclude<OptionKind, 'choice'>;
  term: string;
  /** The description, its wrapped lines joined. */
  description: string;
}

/**
 * Option lines: two spaces, the short name, the long name, the argument, then two spaces and the description. A
 * short name can have two letters: `-gv, --grep-invert` on Playwright 1.52 and 1.53.
 */
const OPTION_LINE = /^ {2}(-[A-Za-z]{1,2}|--[a-z][a-z-]*)(?:, (--[a-z][a-z-]*))?(?: (<[^>]+>|\[[^\]]+\]))?(?: {2,}|$)/;

function parseHelp(help: string): HelpOption[] {
  const options: HelpOption[] = [];
  let current: HelpOption | undefined;
  for (const line of help.split(/\r?\n/)) {
    const match = OPTION_LINE.exec(line);
    if (match) {
      const [, first, second, argument] = match;
      const kind = !argument ? 'flag' : argument.startsWith('[') ? 'optional' : argument.endsWith('...>') ? 'variadic' : 'value';
      current = { names: [first, second].filter((name): name is string => Boolean(name)), kind, term: `${first}${second ? `, ${second}` : ''}${argument ? ` ${argument}` : ''}`, description: line.slice(match[0].length).trim() };
      options.push(current);
    } else if (current && /^ {3,}\S/.test(line)) {
      // A wrapped line of the current description.
      current.description += ` ${line.trim()}`;
    } else {
      current = undefined;
    }
  }
  return options;
}

/** The choices commander lists at the end of a description: `(choices: "a", "b", preset: "a")`. */
function helpChoices(option: HelpOption): string[] | undefined {
  const choices = /\(choices: ([^)]*?)(?:, preset: [^)]*)?\)/.exec(option.description);
  return choices?.[1]?.split(', ').map((choice) => choice.replace(/"/g, ''));
}

/** What Loupe may say for what the help says. */
function compatible(help: HelpOption['kind'], loupe: OptionKind | null, name: string): boolean {
  if (loupe === help) return true;
  // `--debug` is a flag before 1.60 and `--debug [mode]` from 1.60: Loupe takes the next token only when it is a mode.
  if (name === '--debug' && loupe === 'choice') return help === 'flag' || help === 'optional';
  return false;
}

describe('the options of the installed `playwright test`', () => {
  const result = playwright(['test', '--help']);
  const help = result.output;
  const options = parseHelp(help);

  it('are read from its help', () => {
    expect(result.status, help).toBe(0);
    // Sanity: the help still has its usual layout (about 40 options from 1.52 on).
    expect(options.length, help).toBeGreaterThan(30);
    expect(options.map((option) => option.names).flat()).toEqual(expect.arrayContaining(['--grep', '-g', '--project', '--list']));
  });

  it('are all known to src/core/scope.ts, each parsed as commander does', () => {
    const wrong = options.flatMap((option) =>
      option.names
        .filter((name) => !compatible(option.kind, optionKind(name), name))
        .map((name) => `${option.term}: the help says ${option.kind}, src/core/scope.ts says ${optionKind(name) ?? 'unknown'}`),
    );
    expect(wrong, 'Classify these options in src/core/scope.ts').toEqual([]);
  });

  it('each have a role in the selection', () => {
    const missing = options.flatMap((option) => option.names.filter((name) => optionRole(name) === null));
    expect(missing, 'Give these options a role in src/core/scope.ts (select, state or none)').toEqual([]);
  });

  it('give the choices Loupe expects to the options whose value is restricted', () => {
    for (const option of options) {
      const name = option.names.at(-1) as string;
      const expected = optionChoices(name);
      if (!expected || option.kind === 'flag') continue;
      expect(helpChoices(option), option.term).toEqual(expected);
    }
  });
});
