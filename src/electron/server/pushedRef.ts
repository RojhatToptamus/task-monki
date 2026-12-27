const MAX_START_BYTES = 64 * 1024;
const COMMAND = /^(?:[0-9a-f]{40}|[0-9a-f]{64}) ([0-9a-f]{40}|[0-9a-f]{64}) (refs\/[^\s\0]+)$/u;
const SHALLOW = /^shallow [0-9a-f]{40,64}\n?$/u;

/**
 * What a push asks for, read from its first bytes before any of them goes on (Git's `gitprotocol-pack`):
 * lines for a shallow repository, one command for each ref, and an end. The one ref that it moves;
 * `NOTHING` for the empty list that Git sends first to try its access with a large push; `MORE` while the
 * end is missing; `REFUSED` for every other form: a second command, a deletion, a signed push, options.
 */
export function pushedRef(start: Buffer): { ref: string } | 'NOTHING' | 'MORE' | 'REFUSED' {
  const commands: string[] = [];
  let lines = 0;
  for (let at = 0; ; lines += 1) {
    const head = start.toString('latin1', at, at + 4);
    if (!/^[0-9a-f]*$/iu.test(head)) return 'REFUSED';
    const length = Number.parseInt(head, 16);
    if (head.length < 4 || start.length < at + length) return start.length > MAX_START_BYTES ? 'REFUSED' : 'MORE';
    if (length === 0) break;
    if (length <= 4) return 'REFUSED';
    const line = start.toString('utf8', at + 4, at + length);
    if (!SHALLOW.test(line)) commands.push(line);
    at += length;
  }
  if (!lines) return 'NOTHING';
  const [command, capabilities = ''] = commands[0]?.split('\0') ?? [];
  const [, to, ref] = COMMAND.exec(command ?? '') ?? [];
  // Options would follow the end, where nothing is read any more. Git parts these words by any white space, and
  // takes one with a value as the word itself (`parse_feature_value`).
  if (commands.length !== 1 || !ref || /^0+$/u.test(to!) || /(?:^|\s)push-options(?:[\s=]|$)/u.test(capabilities)) return 'REFUSED';
  return { ref };
}
