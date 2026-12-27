import { expect, it } from 'vitest';
import { pushFailure, pushProblem } from './pushProblem';

it('gives the person one sentence of a failed push, and keeps what Git printed apart, also from an older record', () => {
  const printed = 'Command failed with exit code 1: git\nerror: RPC failed; HTTP 403';
  expect(pushProblem(printed)).toEqual({ said: 'Push again, or see what Git said.', output: printed });
  expect(pushFailure(pushProblem(printed))).toBe('The push failed. Push again, or see what Git said.');
  const unclear = pushProblem(`It is not clear whether the last push arrived: ${printed} Original push error: ${printed}`);
  expect(unclear).toEqual({ said: 'It is not clear whether the last push arrived. Push again to find out.', output: `${printed} Original push error: ${printed}`, unclear: true });
  expect(pushFailure(unclear)).toBe(unclear.said);
  // A sentence that is Task Monki's own already says what helps.
  expect(pushProblem('Remote branch has newer commits')).toEqual({ said: 'Remote branch has newer commits' });
  expect(pushFailure(pushProblem('Remote branch has newer commits'))).toBe('Remote branch has newer commits');
});
