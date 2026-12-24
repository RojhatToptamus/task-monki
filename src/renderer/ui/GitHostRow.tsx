import { MoreHorizontal } from 'lucide-react';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { GitHostLinkStatus } from '../../shared/gitHost';
import type { GitLabLinkBridge } from '../api/platform/platform';
import { gitLabRowView, type GitLabAction, type GitLabLine } from '../model/gitHostLink';
import { ActionMenu } from './ActionMenu';
import { KeyForm } from './KeyForm';
import { SettingsItem, SettingsState } from './SettingsPane';
import { ActionButton, useAction } from './useAction';
import { useNextStepFocus } from './useNextStepFocus';

/** This computer's GitLab link as it stands, from main: read once, then as main says it changed. Undefined until first read. */
function useGitLabLink(bridge: GitLabLinkBridge): GitHostLinkStatus | undefined {
  const [store] = useState(() => linkStore(bridge));
  useEffect(() => store.start(), [store]);
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

function linkStore(bridge: GitLabLinkBridge) {
  let status: GitHostLinkStatus | undefined;
  const listeners = new Set<() => void>();
  const set = (next: GitHostLinkStatus) => {
    status = next;
    for (const listener of listeners) listener();
  };
  return {
    get: () => status,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Follows main's link while the page shows it; stops with it. */
    start() {
      let live = true;
      const stop = bridge.onStatus(set);
      void bridge.status().then((first) => { if (live) set(first); }, () => undefined);
      return () => {
        live = false;
        stop();
      };
    }
  };
}

/** GitHub's row: this build has no GitHub link yet, so it says so and offers nothing. */
export function GitHubRow() {
  return <SettingsItem name="GitHub" label="GitHub" aside={<SettingsState text="Not in this build yet" />} />;
}

/**
 * GitLab's row in Settings › Repositories' Hosts: its name, its state at the right and its one step.
 * Main holds the link. Connect opens the field for an access token in the row, which goes to main
 * alone. Disconnect deletes the link here, and GitLab's own page ends the token. The line under the
 * row is a polite live region.
 */
export function GitLabRow({ bridge }: { bridge: GitLabLinkBridge }) {
  const status = useGitLabLink(bridge);
  const lineId = useId();
  const rowRef = useRef<HTMLDivElement>(null);
  // One step at a time; why the last failed stands in the line until another runs.
  const steps = useAction<GitLabAction>();
  const pending = steps.running;
  const failure = steps.error?.message;
  // The token's field, opened by Connect.
  const [asked, setAsked] = useState(false);
  const view = status ? gitLabRowView(status) : undefined;
  const field = view?.tokenField === 'OPEN' || (view?.tokenField === 'ASKED' && asked);
  // As the link's step changes, or ends, its next step takes the focus the control that started it gave up.
  useNextStepFocus(rowRef, `${status?.state ?? ''}:${field ? 'field' : ''}:${pending ? 'busy' : ''}`);
  const tone = failure ? 'blocked' : view?.tone;
  // The line stands under the row while a step needs it; a token's scopes, only beside its field.
  const lineShown = failure ?? (view?.line && (view.tokenField !== 'ASKED' || field || view.lineLink) ? view.line : undefined);
  return (
    <SettingsItem ref={rowRef} name="GitLab" label="GitLab"
      aside={view ? (
        <div className="tm-settings__steps">
          <SettingsState text={view.state} tone={view.tone} />
          {view.disconnects ? (
            <ActionButton action={steps} step="DISCONNECT" className="outline-button" label="Disconnect" busyLabel="Disconnecting…"
              disabled={Boolean(pending)} onRun={() => bridge.disconnect()} />
          ) : null}
          {view.tokenField === 'ASKED' && !asked ? (
            <button type="button" className="outline-button" data-next-step="" onClick={() => setAsked(true)}>Connect</button>
          ) : null}
          {view.manage ? (
            <ActionMenu className="tm-settings__more" label="More for GitLab" tooltip="More" side="bottom"
              trigger={<MoreHorizontal size={16} aria-hidden="true" />}
              items={[{ label: 'Manage on GitLab', onSelect: () => void window.open(view.manage, '_blank', 'noopener,noreferrer') }]} />
          ) : null}
        </div>
      ) : null}>
      {lineShown || field ? (
        <div className="tm-settings__open-line">
          <p id={lineId} className={tone ? `tm-settings__line tm-settings__line--${tone}` : 'tm-settings__line'} role="status">
            {lineShown ? (failure ? failure : view?.lineLink
              ? <a className="tm-osection__link" href={view.lineLink} target="_blank" rel="noopener noreferrer"><LineWords line={lineShown} /></a>
              : <LineWords line={lineShown} />) : null}
          </p>
          {field ? (
            <div className="tm-settings__steps">
              <KeyForm label="GitLab access token" placeholder="Access token" submit={['Connect', 'Checking…']}
                invalid={tone === 'blocked'} describedBy={lineId} state={steps.state('CONNECT')} disabled={Boolean(pending) && pending !== 'CONNECT'}
                onSave={(token) => steps.run(() => bridge.connect(token), 'CONNECT')} />
            </div>
          ) : null}
        </div>
      ) : null}
    </SettingsItem>
  );
}

/** A line's words, with the identifiers it names (a token's scopes) set as code. */
function LineWords({ line }: { line: GitLabLine }) {
  if (typeof line === 'string') return <>{line}</>;
  return <>{line.map((part, index) => (typeof part === 'string' ? part : <code key={index}>{part.code}</code>))}</>;
}
