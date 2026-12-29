import { useContext, useId, useState, type ReactNode } from 'react';
import type { ChatMessage } from '../../../shared/chat';
import { sourceLine } from '../../model/bot/botNotes';
import { pluralize } from '../../model/formatting';
import { Link } from '../../parts/Link';
import { List } from '../../parts/List';
import { Row } from '../../parts/Row';
import { Text } from '../../parts/Text';
import { HostContext } from '../hostContext';
import { useAllBotNotes } from './useBots';

/** Who wrote a brief, and which of the person's notes went with it. They open in their place. */
export function useBriefFrom(message: ChatMessage): { from?: ReactNode; notes?: ReactNode } {
  const client = useContext(HostContext);
  const [open, setOpen] = useState(false);
  const id = useId();
  const { fromBot } = message;
  const notes = useAllBotNotes(open ? client : undefined).value;
  if (!fromBot) return {};
  const count = fromBot.noteIds.length;
  // A note can be gone with its project.
  const known = fromBot.noteIds.flatMap((noteId) => notes?.find((note) => note.id === noteId) ?? []);
  return {
    from: count ? <>From {fromBot.name}, with <Link opens={open} controls={id} onPress={() => setOpen(!open)}>{pluralize(count, 'note')} of yours</Link></> : `From ${fromBot.name}`,
    ...(open && notes ? { notes: known.length ? <List id={id} label="Notes that went with it">{known.map((note) => <Row key={note.id} whole name={note.text} note={sourceLine(note.source, fromBot.name)} />)}</List> : <Text role="note">These notes are gone.</Text> } : {})
  };
}
