import { createContext, useContext, type ReactNode } from 'react';
import { errorDetail } from '../api/hostTransports';
import { Disclosure } from './Disclosure';

/**
 * What went wrong, or what the person must know now, where it matters (DESIGN.md §10): one sentence, and at most one
 * step at its end. It stands in its container's own gap. `page` is a page's own, on its text edge; `edge` runs from
 * edge to edge under a bar. Nothing to say draws nothing.
 */
export function Notice({ tone = 'blocked', place, action, detail, id, children }: {
  tone?: 'blocked' | 'waiting';
  place?: 'page' | 'edge';
  /** The one step that resolves it. */
  action?: ReactNode;
  /** The words behind it, for the person who wants them. */
  detail?: string | undefined;
  id?: string;
  children: ReactNode;
}) {
  if (!children) return null;
  return (
    <div id={id} className="p-notice p-quiet" data-tone={tone} data-place={place} role={tone === 'blocked' ? 'alert' : 'status'}>
      <div className="p-notice__words" data-words="">{children}{detail ? <ErrorDetail text={detail} /> : null}</div>
      {action}
    </div>
  );
}

/** The engine's own words behind a failure, for the person who wants them. */
export function ErrorDetail({ text }: { text: string }) {
  return (
    <Disclosure label="Details">
      <pre>{text}</pre>
    </Disclosure>
  );
}

/** The step that resolves a failure wherever it shows, such as linking an account again. The app provides it. */
export const FailureStep = createContext<(error: Error) => ReactNode>(() => undefined);

/** A step's failure, where the step was taken, with the one step that resolves it beside it: `action`, such as Retry, or the app's own for this failure. */
export function ActionError({ error, place, action }: { error: Error | undefined; place?: 'page' | 'edge'; action?: ReactNode }) {
  const resolves = useContext(FailureStep);
  if (!error) return null;
  return <Notice {...(place ? { place } : {})} action={resolves(error) ?? action} detail={errorDetail(error)}>{error.message}</Notice>;
}
