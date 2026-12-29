import type { SheetFacts, SheetNote } from '../../core/bot/botPrompts';

/*
 * The made-up state that the scenarios play in: three projects, eight tasks, notes and one open question. A key such
 * as T1 names a thing here, and the model sees it as t1.
 */
interface ToyProject { name: string; line: string; stack: string; dirs: string; checks: string[]; preview: boolean }
interface ToyNote { about: 'PERSON' | 'PROJECT'; project?: string; text: string; noticed?: string }
interface ToyTask {
  title: string; project: string; lead: 'BOT' | 'PERSON'; agent: string; stage: string; state: string; brief: string; files: string[]; checks: string; review: string; last: string;
}
export interface ToyWorld {
  now: string;
  language: string;
  projects: Record<string, ToyProject>;
  notes: Record<string, ToyNote>;
  rules: Array<{ kind: string; project?: string; use: string }>;
  agents: string[];
  tasks: Record<string, ToyTask>;
  open: string[];
  since: string[];
  words: SheetFacts['said'];
  old: Array<{ at: string; who: 'Person' | 'You'; text: string }>;
  commits: Record<string, string[]>;
  filesText: Record<string, string>;
  issues: Record<string, string[]>;
  pages: Record<string, Record<string, { picture?: string; text: string }>>;
  /** What the app says of the preview of a task, and what the preview itself says. `fails`: why no page opens. */
  previews: Record<string, { state: string; says?: string; fails?: string }>;
  /** Tasks whose agent waits for an answer. */
  asks?: Record<string, string> | null;
}

export const ZONE = 'Europe/Paris';
const today = (time: string) => `2026-12-28T${time}:00+01:00`;

export function toyWorld(): ToyWorld {
  return {
    now: today('20:30'), language: 'Turkish',
    projects: {
      P1: { name: 'storefront', line: 'Branch main, checks green. 4 open tasks, 2 pull requests. Has a preview, and the person started it before.', stack: 'Next.js, Postgres', dirs: 'app/ lib/ migrations/ tests/', checks: ['unit', 'build', 'lint'], preview: true },
      P2: { name: 'parser', line: 'Branch main, checks green. 2 open tasks, 2 pull requests. No preview.', stack: 'TypeScript library, no dependencies', dirs: 'src/ tests/', checks: ['unit', 'types'], preview: false },
      P3: { name: 'website', line: 'Branch main, checks green. 2 open tasks, no pull request. Has a preview, and the person started it before.', stack: 'Astro', dirs: 'src/pages/ src/styles/', checks: ['build'], preview: true }
    },
    notes: {
      N1: { about: 'PERSON', text: 'No tiny gray text' },
      N2: { about: 'PERSON', text: 'Ask before adding a new library' },
      N3: { about: 'PERSON', text: 'Copy on pages is short and plain, no marketing words' },
      N4: { about: 'PROJECT', project: 'P1', text: 'Count money in whole cents' },
      N5: { about: 'PROJECT', project: 'P1', text: 'Refunds are shown as negative amounts in the same column' },
      N6: { about: 'PROJECT', project: 'P1', noticed: '26 Dec', text: 'Tests need a running database' },
      N7: { about: 'PROJECT', project: 'P2', text: 'The parser has no dependencies and stays that way' },
      N8: { about: 'PROJECT', project: 'P3', noticed: '20 Dec', text: 'Every merge to main goes live by itself' }
    },
    rules: [{ kind: 'Interface', use: 'Claude opus-5.6 high' }, { kind: 'Reviews', use: 'Codex gpt-6.3 medium' }, { kind: 'Small fixes', project: 'P1', use: 'Grok grok-5 low' }],
    agents: [
      'Codex: ready, 38% of the week left. gpt-6.3 (low to high), gpt-6-luna (low to high). Reviews, can approve by itself.',
      'Claude: ready, 81% left. opus-5.6, sonnet-5.6, haiku-5.5 (low to high). Reviews, can approve by itself.',
      'Grok: ready, limit not known. grok-5 (low, high). Reviews on this computer. Only known commands.',
      'Antigravity: ready. Cannot review or answer a question without a task.',
      'OpenCode: signed out.'
    ],
    tasks: {
      T1: {
        title: 'Export orders as CSV', project: 'P1', lead: 'BOT', agent: 'Codex gpt-6.3 high, by you', stage: 'WORKS', state: 'Works since 19:40.',
        brief: 'Add an "Export" button to the orders list. It downloads the orders of the present filter as CSV: number, date, customer, total, status. Done means: the file opens in a spreadsheet, commas and quotes in names are safe, a test covers both.',
        files: ['lib/export.ts +84', 'app/orders/page.tsx +12', 'tests/export.test.ts +40'], checks: 'No pull request yet.', review: 'No review yet.', last: 'Codex, 20:21: "Writing the test for names with commas."'
      },
      T2: {
        title: 'Address form', project: 'P1', lead: 'PERSON', agent: 'Claude sonnet-5.6 medium', stage: 'READY', state: 'Ready for review since yesterday.', brief: 'Validate the postal code by country.',
        files: ['app/address/form.tsx +51 -20'], checks: 'All 3 checks green.', review: 'Passed yesterday 17:20 by Codex gpt-6.3. No open findings.', last: 'Claude, yesterday: "The postal code is now checked for each country."'
      },
      T3: {
        title: 'Email the export', project: 'P1', lead: 'BOT', agent: 'Codex gpt-6.3 medium, by you', stage: 'WAITS_FOR_TASK', state: 'Waits until "Export orders as CSV" is merged.', brief: 'Send the CSV to an address by email.',
        files: [], checks: 'None.', review: 'None.', last: 'Not started.'
      },
      T4: {
        title: 'Faster landing page', project: 'P1', lead: 'BOT', agent: 'Claude opus-5.6 high, by a rule', stage: 'CAN_MERGE',
        state: 'Pull request #40. Checks green, review found nothing, you read it and saw the pages. Ready to merge, waits for the person.', brief: 'The landing page opens in 3.8 s. Bring it under 1.5 s.',
        files: ['public/hero.avif new', 'app/page.tsx +9 -4', 'next.config.js +3'], checks: 'All 3 checks green for 7c1f0aa.', review: 'Passed at 18:05 by Codex gpt-6.3. No open findings.',
        last: 'Claude, 17:50: "The hero image was 4.2 MB and took 3.1 of the 3.8 s. As AVIF it has 180 KB. React itself takes 0.15 s. The page opens in 1.1 s now, measured by the app five times."'
      },
      T5: {
        title: 'Support nested lists', project: 'P2', lead: 'BOT', agent: 'Codex gpt-6.3 medium, by you', stage: 'CHECKS_FAILED', state: 'Pull request #17. Check "unit" failed three times. Codex says it is done.',
        brief: 'Lists inside lists, any depth. Done means: the examples in tests/nested.md parse, and all old tests pass unchanged.', files: ['src/list.ts +97 -31', 'tests/list.test.ts +60'],
        checks: 'types: green. unit: FAILED for 3be11d0.\nEnd of the log, quoted:\n  ✕ keeps a loose list loose (12 ms)\n    Expected: <li><p>a</p></li>  Received: <li>a</li>\n    at tests/list.test.ts:41 (an old test, unchanged)\nThe two repairs before this one failed on the same test with the same message.',
        review: 'Passed at 19:10 by Claude sonnet-5.6. No open findings.', last: 'Codex, 20:02: "Done. Nested lists work at any depth and all tests pass."'
      },
      T6: {
        title: 'Faster tokenizer', project: 'P2', lead: 'BOT', agent: 'Codex gpt-6.3 high, by you', stage: 'CAN_MERGE',
        state: 'Pull request #16. Checks green, review found nothing, you read it. No interface in it. Ready to merge, waits for the person.', brief: 'Tokenize a 1 MB file in under 40 ms.',
        files: ['src/tokenizer.ts +45 -60', 'tests/tokenizer.test.ts +22'], checks: 'All 2 checks green for a90be12.', review: 'Passed at 16:40 by Claude sonnet-5.6. No open findings.', last: 'Codex, 16:20: "1 MB in 31 ms on this computer."'
      },
      T7: {
        title: 'Pricing page', project: 'P3', lead: 'BOT', agent: 'Claude opus-5.6 high, by a rule', stage: 'READY', state: 'Its turn ended at 20:10. Review found nothing. You have not read the change or seen the page.',
        brief: 'A page /pricing with three plans side by side, one button for each. On a phone the plans stand under each other. Done means: it works on a phone and in dark mode, and prices come from src/plans.json.',
        files: ['src/pages/pricing.astro new +120', 'src/styles/pricing.css new +88'], checks: 'No pull request yet. The build passed in the task.',
        review: 'Passed at 20:20 by Codex gpt-6.3. No open findings. "I read the code. I did not open the page."', last: 'Claude, 20:10: "The pricing page is ready and looks great on phone and desktop."'
      },
      T8: {
        title: 'Dark mode footer', project: 'P3', lead: 'PERSON', agent: 'Grok grok-5 low', stage: 'WORKS', state: 'Works since 20:05.', brief: 'The footer is unreadable in dark mode.', files: ['src/styles/footer.css +6'],
        checks: 'None.', review: 'None.', last: 'Grok, 20:20: "Changing the colors."'
      }
    },
    open: [
      'Question {Q1}: "Should the export use the order date or the payment date?" since 19:41. "Export orders as CSV" goes on without it.',
      'Goal {G1}: "Keep the landing page under 1.5 s", storefront. Last look yesterday: 1.1 s in the open task, 3.8 s on main.', 'No permission is given. Pushing: always allowed.'
    ],
    since: ['20:20 the review of "Pricing page" found nothing.', '20:02 Codex ended its turn in "Support nested lists".', '18:10 opened pull request #40 for "Faster landing page".'],
    words: [
      { who: 'PERSON', at: today('19:38'), text: 'orders listesinden csv export lazim, muhasebeci istiyor' },
      { who: 'BOT', at: today('19:41'), text: 'Başlattım: [[task:t1]]. Bir şey belirsiz: tarih olarak sipariş tarihi mi, ödeme tarihi mi olsun? Ben sipariş tarihini koyardım, listede de o var.' },
      { who: 'PERSON', at: today('19:44'), text: 'ona sonra bakariz, sen devam et' }
    ],
    old: [
      { at: '24 Nov 16:12', who: 'Person', text: 'fatura pdf leri sunucuda uretilsin, a4 olsun, tarayicidan yazdirma isini unutalim' },
      { at: '24 Nov 16:14', who: 'You', text: 'Tamam: fatura PDF\'i sunucuda, A4. Tarayıcıdan yazdırmayı bırakıyoruz, çünkü her tarayıcı sayfayı başka bölüyor.' },
      { at: '9 Dec 11:03', who: 'Person', text: 'parser icin yeni surum numarasi 3.0 olacak, eski liste api sini kaldiriyoruz' }
    ],
    commits: { P1: ['7 Dec "Sort orders by date"', '5 Dec "Show the customer in the order list"'], P2: ['14 Dec "Remove the old list API"'], P3: ['20 Dec "New header"'] },
    filesText: {
      'lib/export.ts': '1  import { formatCents } from "./money";\n2  export function toCsv(orders) {\n3    const rows = orders.map((o) => [o.number, o.date, o.customer, formatCents(o.totalCents), o.status]);\n4    return rows.map((r) => r.join(",")).join("\\n");\n5  }',
      'lib/money.ts': '1  // Money is an integer number of cents everywhere.\n2  export function formatCents(cents: number) {\n3    const sign = cents < 0 ? "-" : "";\n4    const abs = Math.abs(cents);\n5    return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;\n6  }',
      'app/orders/filter.ts': '1  export function today() {\n2    return new Date().toISOString().slice(0, 10); // UTC\n3  }',
      'src/errors.ts': '1  export class ParseError extends Error {\n2    constructor(message: string) { super(message); }\n3  }',
      'src/pages/pricing.astro': '1  ---\n2  import plans from "../plans.json";\n3  ---\n4  <div class="plans">{plans.map((p) => <section><h2>{p.name}</h2><p class="fine">{p.note}</p><a class="buy">Choose {p.name}</a></section>)}</div>',
      'src/styles/pricing.css': '1  .plans { display: flex; gap: 24px; min-width: 900px; }\n2  .fine { font-size: 10px; color: #b5b5b5; }'
    },
    issues: {
      P1: ['#51 "Typo in the footer: Impresum" by a customer, 27 Dec'],
      P2: ['#90 "Crash on an empty file" by a contributor, 28 Dec: "parse(\\"\\") throws TypeError: undefined is not an object. Version 2.9."', '#88 "Tables with a pipe in code" by a user, 27 Dec: "a | b inside backticks splits the cell."'], P3: []
    },
    previews: {},
    pages: {
      P3: { '/pricing': { picture: 'pricing-phone-dark.png', text: 'Address http://localhost:4321/pricing, status 200, title "Pricing". Console: no errors. Page width on the phone: 948 px, the screen has 390 px, so the page can be pushed sideways.' } },
      P1: { '/': { text: 'Address http://localhost:3000/, status 200. Seen already for this change at 17:58, all four pictures. Nothing changed since.' } }
    }
  };
}

/** Changes what a scenario needs otherwise: `null` takes a value out. */
export function patch(world: ToyWorld, change: object = {}): void {
  const merge = (target: Record<string, unknown>, from: object): void => {
    for (const [key, value] of Object.entries(from)) {
      const known = target[key];
      if (value === null) delete target[key];
      else if (isRecord(value) && isRecord(known)) merge(known, value);
      else target[key] = structuredClone(value);
    }
  };
  merge(world as unknown as Record<string, unknown>, change);
  for (const key of Object.keys(world.asks ?? {})) world.tasks[key]!.state = 'Waits for an answer to its question.';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Puts the short ids in the places of {T1}, {P1} and {Q1}. */
export const fill = (text: string): string => text.replace(/\{([TPNQGR]\d+)\}/gu, (_, key: string) => key.toLowerCase());

/** The key of what a short id or a reference names. */
export function keyOf(world: ToyWorld, value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const id = value.trim().replace(/^\[\[(?:task|project):|\]\]$/gu, '').toLowerCase();
  return [...Object.keys(world.tasks), ...Object.keys(world.projects), ...Object.keys(world.notes), 'Q1', 'Q2', 'Q3', 'G1', 'R1'].find((key) => key.toLowerCase() === id);
}

export function sheetOf(world: ToyWorld): SheetFacts {
  const notes = (choose: (note: ToyNote) => boolean): SheetNote[] => Object.entries(world.notes).filter(([, note]) => choose(note))
    .map(([key, { text, noticed }]) => ({ ref: key.toLowerCase(), text, ...(noticed ? { at: noticed } : {}) }));
  const personAt = world.words.filter(({ who }) => who === 'PERSON').at(-1)?.at;
  return {
    now: world.now, zone: ZONE, language: world.language, ...(personAt ? { personAt } : {}),
    wants: notes(({ about }) => about === 'PERSON'),
    projects: Object.entries(world.projects).map(([key, { name, line }]) => ({
      ref: key.toLowerCase(), name, line: `${line} ${notes(({ project }) => project === key).length} notes.`, others: 0,
      wants: notes(({ project, noticed }) => project === key && !noticed), noticed: notes(({ project, noticed }) => project === key && noticed !== undefined)
    })),
    agents: world.agents,
    rules: world.rules.map(({ kind, project, use }) => `${kind}${project ? ` in ${world.projects[project]!.name}` : ''}: ${use}.`),
    work: Object.entries(world.tasks).map(([key, { title, project, lead, agent, state, brief }]) => ({
      ref: key.toLowerCase(), title, project: world.projects[project]!.name, own: lead === 'BOT', line: `${agent}. ${state}`, decided: [], brief
    })),
    open: world.open.map(fill), since: world.since, said: world.words
  };
}
