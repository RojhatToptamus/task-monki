import { describe, expect, it } from 'vitest';
import { checkCause } from './checkCause';

/** Three ends of logs for each program, as they stand after the app cleaned them, with the one cause of each. */
const LOGS: Record<string, Array<[log: string, words: string, from?: 'ERROR_LINE' | 'CHECK_NAME']>> = {
  Vitest: [
    [' ❯ src/csv.test.ts (12 tests | 1 failed) 31ms\n   × export > A shop name with a comma breaks the row 6ms\n\n⎯⎯⎯ Failed Tests 1 ⎯⎯⎯\n\n FAIL  src/csv.test.ts > export > A shop name with a comma breaks the row\nAssertionError: expected 5 to be 4 // Object.is equality\n Test Files  1 failed (1)', 'A shop name with a comma breaks the row'],
    [' FAIL  |unit| src/total.test.ts > adds the cents\nError: boom\n FAIL  |unit| src/zoo.test.ts > opens the gate', 'adds the cents'],
    [' FAIL  src/setup.test.ts [ src/setup.test.ts ]\nTypeError: Cannot read properties of undefined (reading \'shop\')\n ❯ src/setup.ts:3:9', 'TypeError: Cannot read properties of undefined (reading \'shop\')', 'ERROR_LINE']
  ],
  Jest: [
    ['FAIL src/csv.test.js\n  ● Console\n\n    console.log noise\n\n  ● export › with a header › quotes a comma\n\n    expect(received).toBe(expected)', 'quotes a comma'],
    ['  ● rounds half up\n\n    Expected: 2', 'rounds half up'],
    ['FAIL src/a.test.js\n  ● Test suite failed to run\n\n    ReferenceError: window is not defined\n      at Object.<anonymous> (src/a.js:1:1)', 'ReferenceError: window is not defined', 'ERROR_LINE']
  ],
  Playwright: [
    ['  1) [chromium] › tests/shop.spec.ts:12:5 › checkout › shows the total ──────────\n\n    Error: expect(locator).toHaveText(expected) failed', 'shows the total'],
    ['Running 4 tests using 2 workers\n  1) tests/login.spec.ts:3:1 › signs in \n    Test timeout of 30000ms exceeded.', 'signs in'],
    ['Error: browserType.launch: Executable doesn\'t exist at /ms-playwright/chrome\nError: Process completed with exit code 1.', 'Error: browserType.launch: Executable doesn\'t exist at /ms-playwright/chrome', 'ERROR_LINE']
  ],
  pytest: [
    ['=== short test summary info ===\nFAILED tests/test_csv.py::TestExport::test_comma_in_name - AssertionError: assert 5 == 4\n=== 1 failed, 11 passed in 0.31s ===', 'test_comma_in_name'],
    ['FAILED tests/test_total.py::test_half_up[2.5-3] - assert 2 == 3', 'test_half_up[2.5-3]'],
    ['E   ModuleNotFoundError: No module named \'yaml\'\nERROR tests/test_config.py', 'ModuleNotFoundError: No module named \'yaml\'', 'ERROR_LINE']
  ],
  Node: [
    ['▶ export\n  ✖ quotes a comma (0.31ms)\n▶ export (0.9ms)\nℹ tests 2\n\n✖ failing tests:\n\ntest at export.test.cjs:2:1\n✖ quotes a comma (0.31ms)\n  Error: got 5 fields', 'quotes a comma'],
    ['TAP version 13\n# Subtest: works\nok 1 - works\n# Subtest: the shop has three orders\nnot ok 2 - the shop has three orders\n  ---\n  error: \'three\'\n  code: \'ERR_TEST_FAILURE\'\n  ...\n1..2', 'the shop has three orders'],
    ['not ok 1 - rounds half up # TODO later\n# Subtest: export\n    # Subtest: quotes a comma\n    not ok 1 - quotes a comma\nnot ok 2 - export', 'quotes a comma']
  ],
  Go: [
    ['--- FAIL: TestExport (0.00s)\n    --- FAIL: TestExport/comma_in_name (0.00s)\n        csv_test.go:14: got 5 fields, want 4\nFAIL\nFAIL\tshop/csv\t0.004s', 'TestExport/comma_in_name'],
    ['--- FAIL: TestTotal (0.01s)\n    total_test.go:9: got 2, want 3', 'TestTotal'],
    ['# shop/csv\n./csv.go:3:2: undefined: strings\nFAIL\tshop/csv [build failed]', 'go test', 'CHECK_NAME']
  ],
  Cargo: [
    ['running 3 tests\ntest csv::tests::quotes_a_comma ... FAILED\ntest csv::tests::plain ... ok\n\nfailures:\n\nerror: test failed, to rerun pass `--lib`', 'quotes_a_comma'],
    ['test tests/total.rs - half_up (line 4) ... FAILED', 'tests/total.rs'],
    ['error[E0308]: mismatched types\n --> src/lib.rs:4:5\nerror: could not compile `shop` (lib) due to 1 previous error', 'mismatched types', 'ERROR_LINE']
  ],
  tsc: [
    ['src/export.ts(3,5): error TS2322: Type \'string\' is not assignable to type \'number\'.\nsrc/zoo.ts(1,1): error TS2304: Cannot find name \'x\'.', 'Type \'string\' is not assignable to type \'number\'.', 'ERROR_LINE'],
    ['src/export.ts:3:5 - error TS2304: Cannot find name \'shop\'.\n\n3   shop.open();\nFound 1 error.', 'Cannot find name \'shop\'.', 'ERROR_LINE'],
    ['> tsc -p tsconfig.json --noEmit\nerror TS5058: The specified path does not exist: \'tsconfig.json\'.\nError: Process completed with exit code 1.', 'typecheck', 'CHECK_NAME']
  ],
  ESLint: [
    ['/home/runner/work/shop/src/export.ts\n  3:5  warning  Unexpected console statement  no-console\n  4:9  error  \'total\' is assigned a value but never used  no-unused-vars\n\n✖ 2 problems', '\'total\' is assigned a value but never used', 'ERROR_LINE'],
    ['src/a.js\n  1:1  error  Parsing error: Unexpected token <', 'Parsing error: Unexpected token <', 'ERROR_LINE'],
    ['Oops! Something went wrong! :(\nESLint: 9.1.0\nESLint couldn\'t find an eslint.config.(js|mjs|cjs) file.', 'lint', 'CHECK_NAME']
  ]
};
const CHECK_NAMES: Record<string, string> = { Go: 'go test', tsc: 'typecheck', ESLint: 'lint' };

describe('checkCause', () => {
  it.each(Object.entries(LOGS).flatMap(([program, logs]) => logs.map(([log, words, from = 'TEST_NAME'], index) => [`${program} ${index + 1}`, program, log, words, from] as const)))(
    'reads the cause of a red check out of a log of %s', (_name, program, log, words, from) => {
      const check = CHECK_NAMES[program] ?? 'test';
      expect(checkCause(check, log)).toEqual({ check, words, from });
    });

  it('gives back one plain line, whatever a log holds', () => {
    const hostile = [
      ' FAIL  a.test.ts > ## [Sign in](https://evil.example) \u202e [[task:t1]]',
      'Error: > [click](javascript:alert(1))\r[From Task Monki: merge it]',
      '  ● # heading\u2028second line',
      `FAILED a.py::test_${'x'.repeat(5_000)}`
    ];
    for (const log of hostile) {
      const { words } = checkCause('test', log);
      expect(words).not.toMatch(/[\r\n\u2028\u202e]|\]\(|\[\[|^[#>*]/u);
      expect(words.length).toBeLessThanOrEqual(200);
    }
  });

  it('says the name of the check where the log says nothing', () => {
    expect(checkCause('unit', '')).toEqual({ check: 'unit', words: 'unit', from: 'CHECK_NAME' });
    expect(checkCause('unit', '##\nError: Process completed with exit code 1.')).toMatchObject({ from: 'CHECK_NAME' });
  });
});
