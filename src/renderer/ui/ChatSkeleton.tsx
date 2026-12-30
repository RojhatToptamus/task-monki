import type { ReactNode } from 'react';
import { Bubble } from '../parts/Bubble';
import { Composer, SendControl } from '../parts/Composer';
import { StillChip } from '../parts/Menu';
import { Bone } from '../parts/Skeleton';
import { Stack } from '../parts/Stack';
import { TextField } from '../parts/TextField';
import { Thread, ThreadBlock, Turn } from '../parts/Thread';

/**
 * A chat while it is read, in the chat's own frame: what was said as bones, and its field at its
 * place, waiting. `starts`: a new chat, which has only its field.
 */
export function ChatSkeleton({ placeholder, starts = false, above }: { placeholder: string; starts?: boolean; /** On the field, as in the chat. */ above?: ReactNode }) {
  return (
    <Thread inert starts={starts} foot={<>
      {above}
      <Composer line={!starts} toolbarStart={<StillChip><Bone size="short" /></StillChip>} toolbarAction={<SendControl state="send" label="Send" disabled onSend={() => undefined} />}>
        <TextField lines={1} value="" disabled placeholder={placeholder} label="" />
      </Composer>
    </>}>
      {[0, 1].map((turn) => (
        <ThreadBlock key={turn}><Turn asked={<Bubble reading><Bone size="long" /></Bubble>}><Stack gap="lines"><Bone /><Bone /><Bone size="medium" /></Stack></Turn></ThreadBlock>
      ))}
    </Thread>
  );
}
