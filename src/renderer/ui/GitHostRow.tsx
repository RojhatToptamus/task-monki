import { useId, useRef, useState } from 'react';
import { remoteProviderName, type RemoteProvider } from '../../shared/remoteWork';
import { gitHostRowView, type GitHostLine, type GitHostLinkAction } from '../model/gitHostLink';
import { Link } from '../parts/Link';
import { Button } from '../parts/Button';
import { Menu } from '../parts/Menu';
import type { GitHostLinks } from './gitHostLinks';
import { KeyForm } from './KeyForm';
import { useAction } from '../parts/useAction';
import { useNextStepFocus } from './useNextStepFocus';
import { Line } from '../parts/Line';
import { Row } from '../parts/Row';
import { State } from '../parts/State';
import { Text } from '../parts/Text';
import { settingTone } from './settingsList';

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
  const rowRef = useRef<HTMLLIElement>(null);
  // One step at a time; why the last failed stands in the line until another runs.
  const steps = useAction<GitHostLinkAction>();
  const pending = steps.running;
  const failure = steps.error?.message;
  // The token's field, opened by its step.
  const [asked, setAsked] = useState(false);
  const view = status ? gitHostRowView(provider, status) : undefined;
  const field = view?.tokenField === 'OPEN' || (Boolean(view?.tokenField) && asked);
  // As the link's step changes, or ends, its next step takes the focus the control that started it gave up.
  const next = useNextStepFocus(rowRef, `${status?.state ?? ''}:${status?.cli ?? ''}:${field ? 'field' : ''}:${pending ? 'busy' : ''}`);
  const tone = failure ? 'blocked' : view?.tone;
  // The line stands under the row while a step needs it; how to connect, only beside the field.
  const line: GitHostLine | undefined = failure ? [failure] : field || view?.standing ? view?.line : undefined;
  return (
    <Row ref={rowRef} group={host} name={host} {...(view ? { end: <State tone={settingTone(view.tone)}>{view.state}</State> } : {})}
      steps={view ? <>
        {view.disconnects ? (
          <Button state={steps.state('DISCONNECT')} busy="Disconnecting…" disabled={Boolean(pending)} onPress={() => void steps.run(() => { setAsked(false); return links.disconnect(provider); }, 'DISCONNECT')}>Disconnect</Button>
        ) : null}
        {view.tokenField && !field ? <Button ref={next} onPress={() => setAsked(true)}>{view.tokenField}</Button> : null}
        {view.manage ? (
          <Menu label={`More for ${host}`} tooltip="More" side="bottom"
            items={[{ label: `Manage on ${host}`, onSelect: () => void window.open(view.manage, '_blank', 'noopener,noreferrer') }]} />
        ) : null}
      </> : null}>
      {line || field ? (
        <Line live wraps {...(field ? { end: (
          <KeyForm label={`${host} access token`} placeholder="Access token" submit={['Connect', 'Checking…']}
            invalid={tone === 'blocked'} describedBy={lineId} state={steps.state('CONNECT')} disabled={Boolean(pending) && pending !== 'CONNECT'}
            fieldRef={next} onSave={(token) => steps.run(() => links.connect(provider, token), 'CONNECT')} />
        ) } : {})}>
          <Text id={lineId} role="note" tone={tone ? settingTone(tone) : 'soft'}>
            {line?.map((part, index) => (typeof part === 'string' ? part : 'code' in part ? <Text key={index} role="code">{part.code}</Text>
              : <Link key={index} href={part.url}>{part.text}</Link>))}
          </Text>
        </Line>
      ) : null}
    </Row>
  );
}
