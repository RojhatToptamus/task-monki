import { PreviewError, type Failure } from 'previewhost';
import { UserFacingError } from '../../shared/userFacingError';

/** Previewhost's own refusal or failure as Task Monki carries it: its code, and its words for the person. */
export class PreviewFailure extends UserFacingError {
  override readonly name = 'PreviewFailure';
  readonly code: Failure['code'];

  constructor(readonly failure: Failure) {
    super(failure.message);
    this.code = failure.code;
  }
}

/** An error of a Previewhost function called in this process, as `PreviewFailure` where it is Previewhost's own. */
export function asPreviewFailure(error: unknown): unknown {
  return error instanceof PreviewError ? new PreviewFailure(error.toJSON()) : error;
}
