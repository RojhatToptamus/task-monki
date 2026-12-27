/** The development helpers start turns the same way, and take nothing from the tests. */
export { sendTurn, settledMessage } from '../dev/chatTurn';

/**
 * What the look at a side chat's files found after the next turn of `chatId` ended. It comes after the turn's end, and
 * nothing that a reader sees tells when. To be called before that turn.
 */
export function sideChatFilesLookedAt(service: object, chatId: string): Promise<string | undefined> {
  const { agents, store } = service as { agents: { verifySideChatFiles(runId: string): Promise<string | undefined> }; store: { getRun(id: string): Promise<{ chatId?: string } | undefined> } };
  const verify = agents.verifySideChatFiles.bind(agents);
  return new Promise((resolve, reject) => {
    agents.verifySideChatFiles = async (runId) => {
      const found = verify(runId);
      if ((await store.getRun(runId))?.chatId === chatId) found.then(resolve, reject);
      return found;
    };
  });
}
