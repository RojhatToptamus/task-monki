/**
 * An error whose message was written for the person who meets it. The host passes that message on as
 * it is; every other error reaches the page as "That did not work." with its own words under Details
 * (`hostErrorShape`). A more specific error extends this class when its message is always one.
 */
export class UserFacingError extends Error {
  override name = 'UserFacingError';
  /** The words behind the message, such as Git's own output, for Details. */
  readonly detail?: string;

  constructor(message: string, options: ErrorOptions & { detail?: string | undefined } = {}) {
    super(message, options);
    if (options.detail) this.detail = options.detail;
  }
}
