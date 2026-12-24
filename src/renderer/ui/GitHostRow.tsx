import { MoreHorizontal } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { remoteProviderName, type RemoteProvider } from '../../shared/remoteWork';
import { gitHostRowView, type GitHostLine, type GitHostLinkAction } from '../model/gitHostLink';
import { ActionMenu } from './ActionMenu';
import type { GitHostLinks } from './gitHostLinks';
import { KeyForm } from './KeyForm';
import { SettingsItem, SettingsState } from './SettingsPane';
import { ActionButton, useAction } from './useAction';
import { useNextStepFocus } from './useNextStepFocus';

/**
 * A Git host's row in Settings › Repositories' Hosts: its name, its state at the right and its one
 * step. Main holds the link. The step opens the field for an access token in the row, which goes to
 * main alone. Disconnect deletes the token here, and the host's own page ends it. GitHub CLI's
 * sign-in is the person's to end in a terminal. The line under the row is a polite live region.
 */
export function GitHostRow({ provider, links }: { provider: RemoteProvider; links: GitHostLinks }) {
  const host = remoteProviderName(provider);
  const status = links.statuses[provider];
  const lineId = useId();
  const rowRef = useRef<HTMLDivElement>(null);
  // One step at a time; why the last failed stands in the line until another runs.
  const steps = useAction<GitHostLinkAction>();
  const pending = steps.running;
  const failure = steps.error?.message;
  // The token's field, opened by its step.
  const [asked, setAsked] = useState(false);
  const view = status ? gitHostRowView(provider, status) : undefined;
  const field = view?.tokenField === 'OPEN' || (Boolean(view?.tokenField) && asked);
  // As the link's step changes, or ends, its next step takes the focus the control that started it gave up.
  useNextStepFocus(rowRef, `${status?.state ?? ''}:${status?.cli ?? ''}:${field ? 'field' : ''}:${pending ? 'busy' : ''}`);
  const tone = failure ? 'blocked' : view?.tone;
  // The line stands under the row while a step needs it; how to connect, only beside the field.
  const line: GitHostLine | undefined = failure ? [failure] : field || view?.standing ? view?.line : undefined;
  return (
    <SettingsItem ref={rowRef} name={host} label={host}
      aside={view ? (
        <div className="tm-settings__steps">
          <SettingsState text={view.state} tone={view.tone} />
          {view.disconnects ? (
            <ActionButton action={steps} step="DISCONNECT" className="outline-button" label="Disconnect" busyLabel="Disconnecting…"
              disabled={Boolean(pending)} onRun={() => { setAsked(false); return links.disconnect(provider); }} />
          ) : null}
          {view.tokenField && !field ? (
            <button type="button" className="outline-button" data-next-step="" onClick={() => setAsked(true)}>{view.tokenField}</button>
          ) : null}
          {view.manage ? (
            <ActionMenu className="tm-settings__more" label={`More for ${host}`} tooltip="More" side="bottom"
              trigger={<MoreHorizontal size={16} aria-hidden="true" />}
              items={[{ label: `Manage on ${host}`, onSelect: () => void window.open(view.manage, '_blank', 'noopener,noreferrer') }]} />
          ) : null}
        </div>
      ) : null}>
      {line || field ? (
        <div className="tm-settings__open-line">
          <p id={lineId} className={tone ? `tm-settings__line tm-settings__line--${tone}` : 'tm-settings__line'} role="status">
            {line?.map((part, index) => (typeof part === 'string' ? part : 'code' in part ? <code key={index}>{part.code}</code>
              : <a key={index} className="tm-osection__link" href={part.url} target="_blank" rel="noopener noreferrer">{part.text}</a>))}
          </p>
          {field ? (
            <div className="tm-settings__steps">
              <KeyForm label={`${host} access token`} placeholder="Access token" submit={['Connect', 'Checking…']}
                invalid={tone === 'blocked'} describedBy={lineId} state={steps.state('CONNECT')} disabled={Boolean(pending) && pending !== 'CONNECT'}
                onSave={(token) => steps.run(() => links.connect(provider, token), 'CONNECT')} />
            </div>
          ) : null}
        </div>
      ) : null}
    </SettingsItem>
  );
}
