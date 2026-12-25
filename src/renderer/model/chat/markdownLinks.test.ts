import { expect, it } from 'vitest';
import { codeLanguagePath, fileReference } from './markdownLinks';

it.each([
  ['src/parser.ts', { path: 'src/parser.ts' }],
  ['./src/parser.ts:12', { path: 'src/parser.ts', line: 12 }],
  ['src/parser.ts:12:4', { path: 'src/parser.ts', line: 12 }],
  ['src/parser.ts:12-20', { path: 'src/parser.ts', line: 12 }],
  ['src/parser.ts#L12-L20', { path: 'src/parser.ts', line: 12 }],
  ['/Users/me/repo/README.md', { path: '/Users/me/repo/README.md' }],
  ['app/[id]/page.tsx', { path: 'app/[id]/page.tsx' }],
  ['src/%5Bid%5D.ts', { path: 'src/[id].ts' }],
  ['package.json', { path: 'package.json' }]
])('reads %s as a file where it is one', (text, file) => {
  expect(fileReference(text)).toEqual(file);
});

it.each([
  'npm test', 'v1.2.3', '1.5.md', 'example.com', 'www.example.dev', 'Array.map', 'user.name', 'https://example.com/a.ts', '../secrets.env', 'src/../../a.ts', 'src/', ''
])('leaves %j as words: a click on it would open nothing, or a file outside the folder', (text) => {
  expect(fileReference(text)).toBeUndefined();
});

it('colors a code block by its language and leaves an unknown one plain', () => {
  expect([codeLanguagePath('TypeScript'), codeLanguagePath('bash'), codeLanguagePath('brainfuck'), codeLanguagePath(undefined)])
    .toEqual(['code.ts', 'code.sh', 'code', 'code']);
});
