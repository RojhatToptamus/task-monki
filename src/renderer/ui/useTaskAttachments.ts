import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type RefObject
} from 'react';
import { ensurePastedFileName, shouldPreventDefaultAttachmentPaste } from '../model/taskAttachmentComposer';
import { AttachmentSelection, type AttachmentSelectionState, type AttachmentSelectionOptions } from './attachmentSelection';

export type { AttachmentStaging } from './attachmentSelection';
export type UseTaskAttachmentsOptions = AttachmentSelectionOptions;

export interface TaskAttachmentController extends AttachmentSelectionState,
  Pick<AttachmentSelection, 'flushDraft' | 'remove' | 'prepareForCreate' | 'markCreateFailed' | 'finishAdoption' | 'close' | 'isClosed'> {
  isDragging: boolean;
  interactionBlocked: boolean;
  /** Removing a file waits only on the draft itself, never on adding being off. */
  removeBlocked: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  selectFiles(event: ChangeEvent<HTMLInputElement>): void;
  paste(event: ClipboardEvent<HTMLElement>): void;
  dragEnter(event: DragEvent<HTMLElement>): void;
  dragOver(event: DragEvent<HTMLElement>): void;
  dragLeave(event: DragEvent<HTMLElement>): void;
  drop(event: DragEvent<HTMLElement>): void;
}

/**
 * The files that a control on the page takes, by its button, a paste and a drop. They are in a selection
 * of the control's own, which goes with it, or in `kept`, which outlives it.
 */
export function useTaskAttachments(options: UseTaskAttachmentsOptions, kept?: AttachmentSelection): TaskAttachmentController {
  const [own] = useState(() => (kept ? undefined : new AttachmentSelection()));
  const selection = kept ?? own!;
  selection.use(options);
  const state = useSyncExternalStore(selection.subscribe, selection.read, selection.read);
  const [isDragging, setIsDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  useEffect(() => {
    if (!own) return undefined;
    own.open();
    return () => own.close();
  }, [own]);
  const { initialDraft } = options;
  useEffect(() => { if (initialDraft) selection.restore(initialDraft); }, [selection, initialDraft]);

  const selectFiles = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    selection.add(Array.from(event.target.files ?? []));
    event.target.value = '';
  }, [selection]);
  const { enabled } = options;
  const readsClipboard = Boolean(options.onReadClipboardImage);
  const paste = useCallback((event: ClipboardEvent<HTMLElement>) => {
    const plainText = event.clipboardData.getData('text/plain');
    const files = Array.from(event.clipboardData.items)
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null)
      .map(ensurePastedFileName);
    if (!enabled) {
      if (files.length > 0 && plainText.length === 0) event.preventDefault();
      return;
    }
    if (files.length > 0) {
      if (shouldPreventDefaultAttachmentPaste(files.length, plainText, false)) event.preventDefault();
      selection.add(files);
      return;
    }
    if (plainText.length > 0 || !readsClipboard) return;
    event.preventDefault();
    selection.addFromClipboard();
  }, [enabled, readsClipboard, selection]);

  const removeBlocked = options.blocked || state.isRestoringDraft;
  const interactionBlocked = removeBlocked || !enabled;
  const dragEnter = useCallback((event: DragEvent<HTMLElement>) => {
    if (!dragContainsFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = interactionBlocked ? 'none' : 'copy';
    if (!interactionBlocked) {
      dragDepthRef.current += 1;
      setIsDragging(true);
    }
  }, [interactionBlocked]);
  const dragOver = useCallback((event: DragEvent<HTMLElement>) => {
    if (!dragContainsFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = interactionBlocked ? 'none' : 'copy';
  }, [interactionBlocked]);
  const dragLeave = useCallback((event: DragEvent<HTMLElement>) => {
    if (dragDepthRef.current === 0) return;
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragging(false);
  }, []);
  const drop = useCallback((event: DragEvent<HTMLElement>) => {
    if (!dragContainsFiles(event)) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    if (!interactionBlocked) selection.add(Array.from(event.dataTransfer.files));
  }, [interactionBlocked, selection]);

  return {
    ...state, isDragging, interactionBlocked, removeBlocked, inputRef, selectFiles, paste, dragEnter, dragOver, dragLeave, drop,
    flushDraft: selection.flushDraft, remove: selection.remove, prepareForCreate: selection.prepareForCreate,
    markCreateFailed: selection.markCreateFailed, finishAdoption: selection.finishAdoption, close: selection.close, isClosed: selection.isClosed
  };
}

function dragContainsFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes('Files');
}
