import { Icon } from './Icon';
import { personInitials } from '../model/formatting';

/**
 * Who wrote something, beside their name: their initials on the avatar
 * fallback plane, or a person when the account is not known. The name beside
 * it is what assistive technology reads.
 */
export function Avatar({ name }: { name: string | undefined }) {
  return (
    <span className="tm-avatar" aria-hidden="true">
      {name?.trim() ? personInitials(name) : <Icon name="person" size={13} />}
    </span>
  );
}
