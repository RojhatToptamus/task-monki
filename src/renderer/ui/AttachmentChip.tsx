import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';
import type { AttachmentComposerItem } from '../model/taskAttachmentComposer';
import type { AttachmentContent, AttachmentDescriptor, AttachmentKind } from '../../shared/attachments';
import { attachmentWords } from '../model/attachmentWords';
import { useDialogFocusBoundary } from './dialogFocus';
import { Presence, usePresenceProps } from './presence';
import { failureMessage } from './ErrorDetail';
import { Bone, Skeleton } from './Skeleton';
import { Tooltip } from './Tooltip';

/** A file of a message that is being written. */
export function AttachmentChip({ item, disabled, onRemove, onPreviewOpenChange }: {
  item: AttachmentComposerItem;
  disabled: boolean;
  onRemove(): void;
  onPreviewOpenChange?(open: boolean): void;
}) {
  const { file, kind, previewUrl } = item;
  const failed = item.status === 'error' || Boolean(item.error);
  return <FileTile name={file.name} byteCount={file.size} kind={kind} {...(failed ? { error: item.error ?? 'This file cannot be sent' } : {})}
    {...(previewUrl && !failed ? { picture: <img src={previewUrl} alt="" loading="lazy" decoding="async" /> } : {})}
    {...(kind === 'file' || kind === undefined ? {} : { preview: { disabled: item.status === 'error', onOpenChange: onPreviewOpenChange, read: async () => ({
      attachmentId: item.clientId, displayName: file.name, kind, mediaType: file.type, byteCount: file.size, bytes: await file.arrayBuffer()
    }) } })}
    remove={{ label: `Remove ${file.name}`, disabled, onClick: onRemove }} />;
}

/** A file that its host keeps. */
export function StoredAttachmentChip({ attachment, label, disabled = false, onRemove, onRead, onPreviewOpenChange }: {
  attachment: AttachmentDescriptor;
  label?: string;
  disabled?: boolean;
  onRemove?(): void;
  onRead?(): Promise<AttachmentContent>;
  onPreviewOpenChange?(open: boolean): void;
}) {
  const { displayName, kind, byteCount } = attachment;
  return <FileTile name={displayName} byteCount={byteCount} kind={kind} {...(label ? { label } : {})}
    {...(onRead && kind === 'image' ? { picture: <StoredPicture read={onRead} /> } : {})}
    {...(onRead && kind !== 'file' ? { preview: { read: onRead, onOpenChange: onPreviewOpenChange } } : {})}
    {...(onRemove ? { remove: { label: `Remove ${displayName} from this message`, disabled, onClick: onRemove } } : {})} />;
}

interface PreviewProps {
  read(): Promise<AttachmentContent>;
  disabled?: boolean;
  onOpenChange?: ((open: boolean) => void) | undefined;
}

/** One file as a tile. A picture is the picture itself; another file says its name and one fact of it. */
function FileTile({ name, byteCount, kind, label, error, picture, preview, remove }: {
  name: string;
  byteCount: number;
  kind: AttachmentKind | undefined;
  /** What the file is here, such as a reference. */
  label?: string;
  error?: string;
  picture?: ReactNode;
  preview?: PreviewProps;
  remove?: { label: string; disabled: boolean; onClick(): void };
}) {
  const words = attachmentWords(name, byteCount);
  return (
    <li className="task-attachment" data-picture={picture ? '' : undefined} data-failed={error ? '' : undefined}>
      {picture && preview ? <AttachmentPreview {...preview} name={name} picture={picture} />
        : <>
          <Icon name={kind === 'image' ? 'picture' : 'file-text'} />
          <span className="task-attachment__body">
            {preview ? <AttachmentPreview {...preview} name={words.name} /> : <span className="task-attachment__name" title={name}>{words.name}</span>}
            <span className="task-attachment__meta" {...(error ? { role: 'alert', 'aria-live': 'assertive' as const, 'aria-atomic': true } : {})}>
              {error ?? <>{label ? <span className="task-attachment__label">{label}</span> : null}{words.facts}</>}
            </span>
          </span>
        </>}
      {remove ? <button type="button" className="tm-iconbtn tm-iconbtn--sm task-attachment__remove" aria-label={remove.label} disabled={remove.disabled} onClick={remove.onClick}><Icon name="close" /></button> : null}
    </li>
  );
}

/** A stored picture, read when it comes near the view and kept as small as it shows, so a long chat holds no large ones. */
function StoredPicture({ read }: { read(): Promise<AttachmentContent> }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false);
  const readNow = useEffectEvent(read);
  useEffect(() => {
    const element = canvas.current;
    if (!element || typeof IntersectionObserver === 'undefined') return undefined;
    let shown = true;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      // Where it cannot be read, the sign of a picture stays, and the press on it says why.
      inTurn(async () => {
        if (!shown) return;
        await drawPicture(element, await readNow());
        if (shown) setDrawn(true);
      });
    }, { rootMargin: '200px' });
    observer.observe(element);
    return () => {
      shown = false;
      observer.disconnect();
    };
  }, []);
  return <><canvas ref={canvas} />{drawn ? null : <Icon name="picture" />}</>;
}

const READ_TRIES = 3;
const READ_AGAIN_MS = 300;
let reading: Promise<void> = Promise.resolve();

/**
 * One picture after another: the host lets few reads of files run at once, and one whole picture is in
 * memory at a time. A read that the host refused, because the person's own files were on their way, comes again.
 */
function inTurn(work: () => Promise<void>): void {
  reading = reading.then(async () => {
    for (let left = READ_TRIES; left > 0; left -= 1) {
      if (await work().then(() => true, () => false)) return;
      await new Promise((resolve) => { window.setTimeout(resolve, READ_AGAIN_MS); });
    }
  });
}

async function drawPicture(canvas: HTMLCanvasElement, { bytes, mediaType }: AttachmentContent): Promise<void> {
  const picture = await createImageBitmap(new Blob([bytes], { type: mediaType }));
  canvas.width = Math.round(canvas.clientWidth * window.devicePixelRatio);
  canvas.height = Math.round(canvas.clientHeight * window.devicePixelRatio);
  // The whole tile is covered, from the picture's middle.
  const scale = Math.max(canvas.width / picture.width, canvas.height / picture.height);
  const drawing = canvas.getContext('2d')!;
  drawing.imageSmoothingQuality = 'high';
  drawing.drawImage(picture, (canvas.width - picture.width * scale) / 2, (canvas.height - picture.height * scale) / 2, picture.width * scale, picture.height * scale);
  picture.close();
}

function AttachmentPreview({ name, picture, read, disabled, onOpenChange }: PreviewProps & { name: string; picture?: ReactNode }) {
  const [preview, setPreview] = useState<{ loading?: boolean; image?: string; text?: string; error?: string }>();
  const request = useRef(0);
  const close = () => { request.current += 1; setPreview(undefined); };
  const open = async () => {
    const id = ++request.current;
    setPreview({ loading: true });
    try {
      const content = await read();
      if (id !== request.current) return;
      if (content.kind === 'image') {
        const reader = new FileReader();
        reader.onload = () => { if (id === request.current) setPreview({ image: String(reader.result) }); };
        reader.onerror = () => { if (id === request.current) setPreview({ error: 'This image could not be previewed.' }); };
        reader.readAsDataURL(new Blob([content.bytes], { type: content.mediaType }));
      } else {
        const limit = 64 * 1024;
        setPreview({ text: new TextDecoder().decode(content.bytes.slice(0, limit)) + (content.byteCount > limit ? '\n… Preview truncated' : '') });
      }
    } catch (error) {
      if (id === request.current) setPreview({ error: failureMessage(error, 'This file could not be previewed.') });
    }
  };
  return <>
    {picture ? <Tooltip label={name}><button type="button" className="task-attachment__picture" aria-label={`Preview ${name}`} disabled={disabled} onClick={() => void open()}>{picture}</button></Tooltip>
      : <button type="button" className="task-attachment__name task-attachment__open" title={`Preview ${name}`} disabled={disabled} onClick={(event) => {
        const selection = window.getSelection();
        if (event.detail && selection?.toString() && event.currentTarget.contains(selection.anchorNode)) return;
        void open();
      }}>{name}</button>}
    <Presence>{preview ? <AttachmentPreviewDialog name={name} onClose={close} onOpenChange={onOpenChange}>
      {preview.loading ? <Skeleton><Bone size="long" /><Bone size="medium" /></Skeleton> : null}
      {preview.error ? <p role="alert" className="tm-error">{preview.error}</p> : null}
      {preview.image ? <img className="task-attachment-preview__image" src={preview.image} alt={name} /> : null}
      {preview.text !== undefined ? <pre className="task-attachment-preview__text">{preview.text}</pre> : null}
    </AttachmentPreviewDialog> : null}</Presence>
  </>;
}

function AttachmentPreviewDialog({ name, onClose, onOpenChange, children }: {
  name: string;
  onClose(): void;
  onOpenChange?(open: boolean): void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    onOpenChange?.(true);
    return () => onOpenChange?.(false);
  }, [onOpenChange]);
  const presence = usePresenceProps();
  useDialogFocusBoundary({ dialogRef: ref, busy: false, onClose });
  return createPortal(<div {...presence} className="tm-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
    <div className="tm-modal__scrim" onClick={onClose} />
    <section ref={ref} tabIndex={-1} className="tm-modal__panel task-attachment-preview">
      <header className="task-attachment-preview__header"><h3 id={titleId}>{name}</h3><button type="button" className="ghost-button button--sm" aria-label="Close preview" onClick={onClose}><Icon name="close" /></button></header>
      <div className="task-attachment-preview__content">{children}</div>
    </section>
  </div>, document.body);
}
