import type { ShortKind } from '../../shared/bot';
import { shortName } from '../../shared/botReferences';
import type { BotStore } from './BotStore';

/** The short ids of one bot, for a text to its model. One that a text needs for the first time is made. */
export class ShortNames {
  private constructor(private readonly store: BotStore, private readonly botId: string, private readonly known: Map<string, string>) {}

  static async of(store: BotStore, botId: string): Promise<ShortNames> {
    return new ShortNames(store, botId, new Map((await store.shortIds(botId)).map((ref) => [`${ref.kind}:${ref.targetId}`, shortName(ref)])));
  }

  async name(kind: ShortKind, targetId: string): Promise<string> {
    const key = `${kind}:${targetId}`;
    const known = this.known.get(key) ?? shortName(await this.store.shortId(this.botId, kind, targetId));
    this.known.set(key, known);
    return known;
  }

  async names(kind: ShortKind, targetIds: readonly string[]): Promise<string[]> {
    const names: string[] = [];
    for (const id of targetIds) names.push(await this.name(kind, id));
    return names;
  }
}
