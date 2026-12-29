import { useEffect, useEffectEvent, useId, useState, type ReactNode, type Ref } from 'react';
import { Dialog } from './Dialog';
import { piece, unseen } from './piece';
import { Presence } from './presence';
import { Segmented } from './Segmented';
import { Text } from './Text';

/**
 * Another page inside this one, at the width of a device, or the whole window drawn small (`window`). `note`: what it says
 * while it has no page to show, where the page would begin.
 */
export function Frame({ label, device, note, children }: { label: string; device: 'desktop' | 'tablet' | 'phone' | 'window'; note?: ReactNode; children?: ReactNode }) {
  return (
    <section className="p-frame" data-device={device} aria-label={label}>
      <div className="p-frame__page" data-device={device} {...(device === 'window' ? { inert: true, 'aria-hidden': true } : {})}>
        {children}
        {note ? <div className="p-frame__note">{note}</div> : null}
      </div>
    </section>
  );
}

/** Where the desktop lays a page of its own over this one. While something of this page stands over it, its last picture (`still`) stands there. */
export function FrameView({ ref, label, still }: { ref: Ref<HTMLDivElement>; label: string; still?: { ref: Ref<HTMLImageElement>; address: string } | undefined }) {
  return (
    <div ref={ref} className="p-frame__view" aria-label={label}>
      <span {...unseen}>The preview is shown in the canvas.</span>
      {still ? <img ref={still.ref} {...piece('still')} src={still.address} alt="" /> : null}
    </div>
  );
}

/** A page of another origin: its scripts, its own storage and its forms, and nothing else (no popups, no way to the top, no downloads or permissions). Without an address it is on its way. */
export function FramePage({ ref, title, address, held }: {
  ref: Ref<HTMLIFrameElement>;
  title: string;
  address?: string | undefined;
  /** Something of this page lies over it, and it takes no input. */
  held?: boolean;
}) {
  return address === undefined ? <div className="p-frame__view" aria-busy="true" />
    : <iframe key={address} ref={ref} className="p-frame__view" inert={held || undefined} title={title} src={address} sandbox="allow-scripts allow-same-origin allow-forms" allow="" referrerPolicy="no-referrer" />;
}

export interface PageShot { id: string; width: number; height: number; read(): Promise<ArrayBuffer> }
/** What one press shows of the page: one picture, or the two of a phone beside each other. */
export interface ShotView { value: string; label: string; shots: readonly PageShot[] }

/**
 * Pictures of one page, from edge to edge of the card that holds them. One view shows, dot for dot from its top, and
 * the others stand at the same place, so a change between them is seen as a change. A press opens it whole, with the same
 * choice. The card has the choice in its own head (`Segmented`, with this `id` as its panel).
 */
export function PageShots({ id, label, views, value, onChange }: {
  id: string;
  label: string;
  views: readonly ShotView[];
  value: string;
  onChange(value: string): void;
}) {
  const large = useId();
  const [open, setOpen] = useState(false);
  const pictures = usePictures(views.flatMap(({ shots }) => shots));
  const view = views.find((one) => one.value === value) ?? views[0]!;
  const drawn = (whole: boolean) => views.map((one) => (
    <span key={one.value} className="p-shots__view" data-shown={one === view || undefined} aria-hidden={one !== view || undefined}>
      {one.shots.map((shot) => {
        const picture = pictures[shot.id];
        return picture ? <img key={shot.id} src={picture} width={whole ? shot.width : shot.width / 2} height={whole ? shot.height : shot.height / 2} alt={`${label}, ${one.label}`} /> : picture === null ? <Text key={shot.id} role="note">This picture could not be read</Text> : null;
      })}
    </span>
  ));
  return (
    <div id={id} className="p-shots">
      <button type="button" className="p-shots__stage" aria-label={`Open the picture: ${view.label}`} aria-busy={view.shots.some((shot) => pictures[shot.id] === undefined) || undefined} onClick={() => setOpen(true)}>{drawn(false)}</button>
      <Presence>{open ? (
        <Dialog title={label} width="file" close={null} onClose={() => setOpen(false)} views={<Segmented label={label} value={view.value} options={views} panel={large} onChange={onChange} />}>
          <div id={large} className="p-shots__large">{drawn(true)}</div>
        </Dialog>
      ) : null}</Presence>
    </div>
  );
}

/** The pictures by their ids, read one after the other, with null for one that could not be. */
function usePictures(shots: readonly PageShot[]): Readonly<Record<string, string | null>> {
  const [pictures, setPictures] = useState<Readonly<Record<string, string | null>>>({});
  const read = useEffectEvent((id: string) => shots.find((shot) => shot.id === id)!.read());
  const ids = shots.map(({ id }) => id).join(' ');
  useEffect(() => {
    let wanted = true;
    const made: string[] = [];
    const next = async (id: string) => {
      const picture = await read(id).then((bytes) => URL.createObjectURL(new Blob([bytes], { type: 'image/png' })), () => null);
      if (picture) made.push(picture);
      if (wanted) setPictures((known) => ({ ...known, [id]: picture }));
      else if (picture) URL.revokeObjectURL(picture);
    };
    void ids.split(' ').reduce((before, id) => before.then(() => (wanted ? next(id) : undefined)), Promise.resolve());
    return () => {
      wanted = false;
      for (const picture of made) URL.revokeObjectURL(picture);
    };
  }, [ids]);
  return pictures;
}
