import { useEffect, useRef, useState } from 'react';
import { useHost } from './hostContext';
import { keep, kept } from './kept';

/**
 * An immutable artifact of a task, read and parsed once: opened again, the page has it at once.
 * While a newer one of the same task loads, the last reading stays, so what it shows never blinks
 * out under the reader; a reading for another task is ignored. `reading`: none was read yet.
 */
export function useArtifactReading<T>(
  taskId: string | undefined,
  artifactId: string | undefined,
  read: ((artifactId: string) => Promise<string>) | undefined,
  parse: (text: string) => T | undefined
): { value?: T; reading: boolean } {
  const host = useHost();
  const key = taskId && artifactId && read ? `artifact ${taskId} ${artifactId}` : undefined;
  const known = key ? kept<{ value?: T }>(host, key) : undefined;
  const [loaded, setLoaded] = useState<{ taskId: string; value?: T }>();
  // The reader's and parser's identities can change every render; only the artifact decides when to read.
  const readRef = useRef(read);
  readRef.current = read;
  const parseRef = useRef(parse);
  parseRef.current = parse;
  useEffect(() => {
    const reader = readRef.current;
    if (!key || !taskId || !artifactId || !reader) return;
    const held = kept<{ value?: T }>(host, key);
    if (held) {
      setLoaded({ taskId, ...held });
      return;
    }
    let canceled = false;
    void reader(artifactId).then(
      (text) => {
        const reading = { value: parseRef.current(text) };
        keep(host, key, reading);
        if (!canceled) setLoaded({ taskId, ...reading });
      },
      () => { if (!canceled) setLoaded({ taskId }); }
    );
    return () => { canceled = true; };
  }, [host, key, taskId, artifactId]);
  const shown = known ?? (key && loaded?.taskId === taskId ? loaded : undefined);
  return { ...(shown?.value !== undefined ? { value: shown.value } : {}), reading: Boolean(key) && !shown };
}
