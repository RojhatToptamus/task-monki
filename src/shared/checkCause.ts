import type { CheckCause } from './bot';
import { INVISIBLE_CHARACTERS } from './remoteWork';

const LIMIT = 200;

/** Lines that name a failed test, as each program reports it. `inside`: what stands between the parts of the name, whose last one is the test. */
const FAILED_TEST: ReadonlyArray<{ line: RegExp; inside?: string }> = [
  // Vitest: " FAIL  src/csv.test.ts > export > A shop name with a comma breaks the row"
  { line: /^\s*FAIL\s+(?:\|[^|]+\|\s+)?\S+\.\w+ > (.+?)(?: \[ .+ \])?$/u, inside: ' > ' },
  // Playwright: "  1) [chromium] › tests/shop.spec.ts:12:5 › checkout › shows the total ────"
  { line: /^\s*\d+\) (?:\[[^\]]+\] › )?\S+:\d+:\d+ › (.+?)[\s─]*$/u, inside: ' › ' },
  // Jest: "  ● export › quotes a comma"
  { line: /^\s*● (?!Console$|Test suite failed to run$)(.+)$/u, inside: ' › ' },
  // pytest: "FAILED tests/test_csv.py::TestExport::test_comma - AssertionError: …"
  { line: /^(?:FAILED|ERROR) \S+?::(.+?)(?: - .*)?$/u, inside: '::' },
  // Node's own runner: "✖ quotes a comma (0.3ms)"
  { line: /^\s*✖ (.+) \([\d.]+ms\)$/u },
  // TAP, as Node's runner and others print it: "not ok 3 - quotes a comma". One with "# TODO" may fail.
  { line: /^\s*not ok \d+ - (.+?)(?<!# (?:TODO|SKIP)\b.*)$/iu },
  // Go: "    --- FAIL: TestExport/comma_in_name (0.00s)"
  { line: /^\s*--- FAIL: (\S+) \([\d.]+s\)$/u },
  // Cargo: "test csv::tests::quotes_a_comma ... FAILED"
  { line: /^test (\S+)(?: - .+)? \.\.\. FAILED$/u, inside: '::' }
];

/** The first line of an error, without the place and the number that stand before it. */
const ERROR_LINE: readonly RegExp[] = [
  // tsc: "src/a.ts(3,5): error TS2322: …", "src/a.ts:3:5 - error TS2322: …"
  /^\S.*?(?:\(\d+,\d+\):|:\d+:\d+ -) error TS\d+: (.+)$/u,
  // ESLint: "  3:5  error  'x' is defined but never used  no-unused-vars"
  /^\s+\d+:\d+\s+error\s+(.+?)(?:\s{2,}\S+)?$/u,
  // Cargo: "error[E0308]: mismatched types"
  /^error(?:\[E\d+\])?: (.+)$/u,
  /^\s*(?:E\s+)?((?:[A-Z]\w*)?(?:Error|Exception): .+)$/u,
  /^\s*(?:error|fatal|failed|failure): (.+)$/iu
];
/** Says only that something failed. */
const SAYS_NOTHING = /^(?:Error: )?(?:Process completed with exit code \d+|The process .* failed with exit code \d+|Command failed.*|could not compile .*|aborting due to .*|test failed.*|Job failed.*)\.?$/iu;

/**
 * Why a check is red, in the words of its log: the name of the first test that failed, because people write those as
 * sentences, or else the first line of the first error, or else the name of the check. The log is somebody else's
 * text, so what comes back is one plain line.
 */
export function checkCause(check: string, log: string): CheckCause {
  const lines = log.split('\n');
  const failed = lines.flatMap((text) => {
    for (const { line, inside } of FAILED_TEST) {
      const name = line.exec(text)?.[1];
      if (name) return [inside ? name.split(inside).at(-1)! : name];
    }
    return [];
  });
  // Go names a test before the part of it that failed.
  const test = failed.find((name) => !failed.some((other) => other.startsWith(`${name}/`)));
  const found = test && plainLine(test);
  if (found) return { check, words: found, from: 'TEST_NAME' };
  for (const text of lines) {
    const words = plainLine(ERROR_LINE.map((line) => line.exec(text)?.[1]).find(Boolean) ?? '');
    if (words && !SAYS_NOTHING.test(words)) return { check, words, from: 'ERROR_LINE' };
  }
  return { check, words: plainLine(check) || 'A check', from: 'CHECK_NAME' };
}

/** One line that is no link, heading, quote or reference wherever it is shown. */
function plainLine(text: string): string {
  const line = text.replace(INVISIBLE_CHARACTERS, '').replace(/[\s\p{C}]+/gu, ' ').replace(/^[#>*\s]+/u, '').replace(/\[{2,}/gu, '[').replace(/\]\(/gu, '] (').trim();
  return line.length <= LIMIT ? line : `${line.slice(0, LIMIT - 1).trimEnd()}…`;
}
