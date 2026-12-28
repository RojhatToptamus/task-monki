import { useEffect, useEffectEvent, useRef, useState, type ChangeEvent, type DragEvent, type ReactNode, type Ref, type RefObject } from 'react';
import { Icon } from './Icon';
import { IconButton } from './IconButton';
import type { AttachmentComposerItem } from '../model/taskAttachmentComposer';
import { ATTACHMENT_FAULT_WORDS, type AttachmentContent, type AttachmentDescriptor, type AttachmentFault, type AttachmentKind } from '../../shared/attachments';
import { attachmentWords } from '../model/attachmentWords';
import { Dialog } from './Dialog';
import { Presence } from './presence';
import { failureMessage } from '../model/failureMessage';
import { Bone, Skeleton } from './Skeleton';
import { Tooltip } from './Tooltip';
import { Notice } from './Notice';

/** The files of a message that is being written, and how they come and go. */
export interface ComposerFiles {
  items: readonly AttachmentComposerItem[];
  isDragging: boolean;
  interactionBlocked: boolean;
  removeBlocked: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  selectFiles(event: ChangeEvent<HTMLInputElement>): void;
  dragEnter(event: DragEvent<HTMLElement>): void;
  dragOver(event: DragEvent<HTMLElement>): void;
  dragLeave(event: DragEvent<HTMLElement>): void;
  drop(event: DragEvent<HTMLElement>): void;
  remove(clientId: string): unknown;
}

/** The files of one message, side by side. */
export function Attachments({ label, children }: { label?: string | undefined; children: ReactNode }) {
  return <ul className="p-attachments" aria-label={label}>{children}</ul>;
}

/** Where files are chosen or dropped, where no message is written. `note` says how many there are, and what else can be done. */
export function AddFiles({ ref, files, note }: { ref?: Ref<HTMLButtonElement>; files: Pick<ComposerFiles, 'inputRef' | 'isDragging' | 'interactionBlocked' | 'selectFiles'>; note: string }) {
  return <>
    <input ref={files.inputRef} type="file" multiple hidden disabled={files.interactionBlocked} onChange={files.selectFiles} />
    <button ref={ref} type="button" className="p-addfiles" data-dragging={files.isDragging || undefined} disabled={files.interactionBlocked} onClick={() => files.inputRef.current?.click()}><Icon name="plus" />Choose files<small>{note}</small></button>
  </>;
}

/** One file as a tile: its sign, its name and one fact of it, or the picture itself. A press opens it. This one is of a message that is being written, and `StoredAttachment` is one that its host keeps. */
export function Attachment({ item, disabled, onRemove, onPreviewOpenChange }: {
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

/** A file that its host keeps. One that is missing or damaged says so in place of its size, and opens nothing. */
export function StoredAttachment({ attachment, label, disabled = false, onRemove, onRead, onPreviewOpenChange }: {
  attachment: AttachmentDescriptor & { fault?: AttachmentFault };
  label?: string;
  disabled?: boolean;
  onRemove?(): void;
  onRead?(): Promise<AttachmentContent>;
  onPreviewOpenChange?(open: boolean): void;
}) {
  const { displayName, kind, byteCount, fault } = attachment;
  return <FileTile name={displayName} byteCount={byteCount} kind={kind} {...(label ? { label } : {})} {...(fault ? { fault: ATTACHMENT_FAULT_WORDS[fault] } : {})}
    {...(onRead && !fault && kind === 'image' ? { picture: <StoredPicture read={onRead} /> } : {})}
    {...(onRead && !fault && kind !== 'file' ? { preview: { read: onRead, onOpenChange: onPreviewOpenChange } } : {})}
    {...(onRemove ? { remove: { label: `Remove ${displayName} from this message`, disabled, onClick: onRemove } } : {})} />;
}

interface PreviewProps {
  read(): Promise<AttachmentContent>;
  disabled?: boolean;
  onOpenChange?: ((open: boolean) => void) | undefined;
}

/** One file as a tile. A picture is the picture itself; another file says its name and one fact of it. */
function FileTile({ name, byteCount, kind, label, error, fault, picture, preview, remove }: {
  name: string;
  byteCount: number;
  kind: AttachmentKind | undefined;
  /** What the file is here, such as a reference. */
  label?: string;
  /** Why it cannot be sent, said as it happens. */
  error?: string;
  /** What is wrong with a file that was sent before. */
  fault?: string;
  picture?: ReactNode;
  preview?: PreviewProps;
  remove?: { label: string; disabled: boolean; onClick(): void };
}) {
  const words = attachmentWords(name, byteCount);
  return (
    <li className="p-attachment" data-picture={picture ? '' : undefined} data-failed={error || fault ? '' : undefined}>
      {picture && preview ? <AttachmentPreview {...preview} name={name} picture={picture} />
        : <>
          <Icon name={kind === 'image' ? 'picture' : 'file-text'} />
          <span className="p-attachment__body">
            {preview ? <AttachmentPreview {...preview} name={words.name} /> : <span className="p-attachment__name" title={name}>{words.name}</span>}
            <span className="p-attachment__meta" {...(error ? { role: 'alert', 'aria-live': 'assertive' as const, 'aria-atomic': true } : {})}>
              {error ?? fault ?? <>{label ? <span className="p-attachment__label">{label}</span> : null}{words.facts}</>}
            </span>
          </span>
        </>}
      {remove ? <span className="p-attachment__remove p-tight"><IconButton icon="close" label={remove.label} disabled={remove.disabled} onPress={remove.onClick} /></span> : null}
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
    {picture ? <Tooltip label={name}><button type="button" className="p-attachment__picture" aria-label={`Preview ${name}`} disabled={disabled} onClick={() => void open()}>{picture}</button></Tooltip>
      : <Tooltip label={`Preview ${name}`}><button type="button" className="p-attachment__name p-attachment__open" disabled={disabled} onClick={(event) => {
        const selection = window.getSelection();
        if (event.detail && selection?.toString() && event.currentTarget.contains(selection.anchorNode)) return;
        void open();
      }}>{name}</button></Tooltip>}
    <Presence>{preview ? <Dialog title={name} width="file" close={null} onClose={close} onOpenChange={onOpenChange}><div className="p-attachment-preview">
      {preview.loading ? <Skeleton><Bone size="long" /><Bone size="medium" /></Skeleton> : null}
      <Notice>{preview.error}</Notice>
      {preview.image ? <img className="p-attachment-preview__image" src={preview.image} alt={name} /> : null}
      {preview.text !== undefined ? <pre className="p-attachment-preview__text">{preview.text}</pre> : null}
    </div></Dialog> : null}</Presence>
  </>;
}
