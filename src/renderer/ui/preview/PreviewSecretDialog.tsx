import { useHost } from '../hostContext';
import { hostWords } from '../../api/hostClient';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject
} from 'react';
import type { RendererOperations } from '../../../shared/host/operations';
import { Checkbox } from '../../parts/Checkbox';
import { TextField } from '../../parts/TextField';
import { Field } from '../../parts/Field';
import { Button } from '../../parts/Button';
import { Dialog, type DialogProps } from '../../parts/Dialog';
import { message } from './previewPresentation';
import { Select } from '../../parts/Select';
import { Columns } from '../../parts/Columns';
import { Line } from '../../parts/Line';
import { Notice } from '../../parts/Notice';
import { Bone, Skeleton } from '../../parts/Skeleton';
import { Stack } from '../../parts/Stack';
import { Steps } from '../../parts/steps';
import { Text } from '../../parts/Text';

type VaultStatus = Awaited<ReturnType<RendererOperations['getPreviewSecretsStatus']>>;

export function PreviewSecretDialog({
  references,
  recipients,
  onClose,
  onSaved,
  onModalOpenChange,
  fallbackReturnFocusRef,
  inPreview = true,
  inline = false,
  sequence = false,
  labels
}: {
  /** Omit to create a reference; an empty list unlocks storage only. */
  references?: string[];
  /** Enter a value for each reference in turn; finishing the last one saves the form. */
  sequence?: boolean;
  /** The value field's label per reference: the environment keys it feeds. */
  labels?: Record<string, string>;
  fallbackReturnFocusRef?: RefObject<HTMLElement | null>;
  inPreview?: boolean;
  inline?: boolean;
  recipients?: Record<string, string[]>;
  onClose(): void;
  onSaved(): void | Promise<void>;
  onModalOpenChange?(open: boolean): void;
}) {
  const host = useHost();
  // The keystore is This computer's alone: absent on the development host.
  const api = host.previewSecrets ? host.ops : undefined;
  const creating = references === undefined;
  const unlockOnly = references?.length === 0;
  const [reference, setReference] = useState(references?.[0] ?? '');
  const position = sequence ? references!.indexOf(reference) : -1;
  // Inline under its own row, the reference is already named; a sequence names it on its progress line.
  const referenceKnown = inline && !!references && (references.length === 1 || sequence);
  const [status, setStatus] = useState<VaultStatus>();
  const [exists, setExists] = useState<boolean>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const password = useRef<HTMLInputElement>(null);
  const confirmation = useRef<HTMLInputElement>(null);
  const value = useRef<HTMLInputElement>(null);
  const pastedValue = useRef<string | undefined>(undefined);
  const [multiline, setMultiline] = useState(false);
  const [remember, setRemember] = useState(false);
  function clearValue() {
    if (value.current) value.current.value = '';
    pastedValue.current = undefined;
    setMultiline(false);
  }
  const attachValue = useCallback((node: HTMLInputElement | null) => {
    value.current = node;
    if (node)
      return () => {
        node.value = '';
        value.current = null;
        pastedValue.current = undefined;
      };
  }, []);
  const attachPassword = useCallback((node: HTMLInputElement | null) => {
    password.current = node;
    if (node)
      return () => {
        node.value = '';
        password.current = null;
      };
  }, []);
  const attachConfirmation = useCallback((node: HTMLInputElement | null) => {
    confirmation.current = node;
    if (node)
      return () => {
        node.value = '';
        confirmation.current = null;
      };
  }, []);
  useEffect(() => {
    let disposed = false;
    setExists(undefined);
    async function read() {
      if (!api) {
        setError('Secrets open only in the desktop app.');
        return;
      }
      try {
        const next = await api.getPreviewSecretsStatus();
        const present = creating
          ? false
          : next.state === 'unlocked' && reference
            ? await api.hasPreviewSecret({ id: reference })
            : undefined;
        if (!disposed) {
          setStatus(next);
          setExists(present);
        }
      } catch (cause) {
        if (!disposed) setError(message(cause));
      }
    }
    void read();
    return () => {
      disposed = true;
    };
  }, [api, creating, reference, refresh]);
  const locked = status && status.state !== 'unlocked';
  const title = !status
    ? 'Secrets'
    : locked
      ? status.state === 'new'
        ? 'Set up secrets'
        : 'Unlock secrets'
      : creating
        ? 'New secret'
        : exists
          ? 'Replace secret'
          : 'Add secret';
  async function submit() {
    if (!api || !status) return;
    setError(undefined);
    if (
      status.state === 'new' &&
      password.current?.value !== confirmation.current?.value
    ) {
      setError('Passwords do not match.');
      confirmation.current?.focus();
      return;
    }
    setBusy(true);
    try {
      if (locked) {
        const input = {
          password: password.current?.value ?? '',
          confirmation: confirmation.current?.value,
          create: status.state === 'new',
          remember
        };
        if (password.current) password.current.value = '';
        if (confirmation.current) confirmation.current.value = '';
        await api.unlockPreviewSecrets(input);
        if (unlockOnly) await onSaved();
        else setRefresh((previous) => previous + 1);
      } else if (unlockOnly) {
        await onSaved();
      } else {
        const input = {
          id: reference,
          value: pastedValue.current ?? value.current?.value ?? ''
        };
        clearValue();
        if (exists) {
          if (!(await api.updatePreviewSecret(input)))
            throw new Error(
              'This secret was deleted. Add it again.'
            );
        } else await api.createPreviewSecret(input);
        if (sequence && position < references!.length - 1) setReference(references![position + 1]!);
        else await onSaved();
      }
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }
  const Container = inline ? InlineSecretForm : Dialog;
  const step = locked ? (status?.state === 'new' ? 'Set up' : 'Unlock') : unlockOnly ? 'Done' : creating ? 'Create secret' : exists ? 'Replace value' : 'Save secret';
  return (
    <Container
      title={title}
      fallbackReturnFocusRef={fallbackReturnFocusRef}
      busy={busy}
      onClose={onClose}
      onOpenChange={onModalOpenChange}
      onSubmit={() => void submit()}
      close={inPreview && !inline ? 'Back to Preview' : 'Cancel'}
      action={<Button look={inline ? 'plain' : 'main'} submits state={{ busy, pending: busy }} busy="Saving…" disabled={!status || (!locked && !unlockOnly && (!reference || exists === undefined))}>{step}</Button>}
    >
      {creating ? (
        <Field label="Name">
          <TextField value={reference} required pattern="[A-Za-z0-9][A-Za-z0-9._/\-]{0,127}" autoComplete="off" disabled={busy} placeholder="project/dev/api"
            onChange={(name) => {
              clearValue();
              setReference(name);
            }} />
        </Field>
      ) : null}
      {sequence && reference ? (
        <Line>
          <Text role="code">{reference}</Text>
          <Text role="note">{position + 1} of {references!.length}</Text>
        </Line>
      ) : null}
      {reference && !creating && !referenceKnown ? (
        <Field label="Name">
          {references!.length > 1 ? (
            <Select
              label="Name"
              fills
              value={reference}
              disabled={busy}
              options={references!.map((id) => ({ value: id, label: id }))}
              onChange={(next) => {
                clearValue();
                setReference(next);
              }}
            />
          ) : (
            <TextField value={reference} readOnly autoComplete="off" />
          )}
        </Field>
      ) : null}
      {recipients?.[reference]?.length && !inline ? (
        <Text block>Used by {recipients[reference].join(', ')}.</Text>
      ) : null}
      <Notice tone="waiting">{status?.warning}</Notice>
      {!status ? <Skeleton><Bone size="medium" /></Skeleton> : locked ? (
        <>
          <Field label="Password" help={status.state === 'new' ? `It encrypts your secrets on ${hostWords(host.facts)}.` : undefined}>
            <TextField ref={attachPassword} type="password" required minLength={status.state === 'new' ? 12 : 1} autoComplete={status.state === 'new' ? 'new-password' : 'current-password'} />
          </Field>
          {status.state === 'new' ? (
            <Field label="Confirm password"><TextField ref={attachConfirmation} type="password" required minLength={12} autoComplete="new-password" /></Field>
          ) : null}
          {status.canRemember ? <Checkbox label="Remember on this computer" checked={remember} onChange={setRemember} /> : null}
        </>
      ) : unlockOnly ? (
        <Text block>Your secrets are unlocked.</Text>
      ) : exists === undefined ? <Skeleton><Bone size="medium" /></Skeleton> : (
        <>
          {exists ? (
            <Text block>Every preview that uses <Text role="code">{reference}</Text> gets the new value when it next starts.</Text>
          ) : null}
          <Field label={labels?.[reference] || (exists ? 'New value' : 'Secret value')} help={multiline ? 'Several lines pasted. Paste again to replace them.' : inline ? undefined : 'You can paste several lines.'}>
            <TextField ref={attachValue} type="password" readOnly={multiline} required autoComplete="off" onPaste={(event) => {
                const text = event.clipboardData.getData('text/plain');
                if (!multiline && !/[\r\n]/.test(text)) return;
                event.preventDefault();
                const hasLines = /[\r\n]/.test(text);
                pastedValue.current = hasLines ? text : undefined;
                event.currentTarget.value = hasLines
                  ? 'Several lines pasted'
                  : text;
                setMultiline(hasLines);
              }} />
          </Field>
          {multiline ? (
            <Steps><Button onPress={() => {
                clearValue();
                value.current?.focus();
              }}>Clear</Button></Steps>
          ) : null}
        </>
      )}
      {error ? (
        <Notice action={<Button disabled={busy} onPress={() => {
          setError(undefined);
          clearValue();
          setRefresh((previous) => previous + 1);
        }}>Try again</Button>}>{error}</Notice>
      ) : null}
    </Container>
  );
}

/** The same form in the page, where one secret is all that is missing. */
function InlineSecretForm({ title, children, action, close, onSubmit, onClose, busy }: DialogProps) {
  return (
    <Stack
      gap="items"
      label={title}
      onSubmit={() => onSubmit?.()}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <Columns kind="grid"><Stack gap="items">{children}</Stack></Columns>
      <Steps>
        {action}
        <Button disabled={busy} onPress={onClose}>{close ?? 'Cancel'}</Button>
      </Steps>
    </Stack>
  );
}
