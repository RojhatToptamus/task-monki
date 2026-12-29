/** Why a tool did not do what it was asked for: one sentence that tells the model what to do instead. */
export class Refusal extends Error {
  override name = 'Refusal';
}
