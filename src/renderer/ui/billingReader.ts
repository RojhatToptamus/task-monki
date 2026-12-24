import { createContext, useContext } from 'react';
import type { ConnectionBilling } from '../../shared/connections';
import { billedTo, sameBilling, type DeclaredAgent } from '../model/connections';

/**
 * The agents a runner's task declares, for whom its turns billed. None on This computer,
 * where every turn is its owner's and so never says whom it billed.
 */
export const BillingReaderContext = createContext<{ agents: readonly DeclaredAgent[] } | undefined>(undefined);

/**
 * Whom a turn billed, said once: on a runner only, on the first turn and then only where the
 * account differs from the turn `before` it.
 */
export function useBilledTo(): (billing: ConnectionBilling | undefined, before?: ConnectionBilling) => string | undefined {
  const reader = useContext(BillingReaderContext);
  return (billing, before) => (reader && billing && !sameBilling(billing, before) ? billedTo(billing, reader.agents) : undefined);
}
