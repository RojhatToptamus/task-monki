import { Icon } from './Icon';

export function DisclosureChevron({ className }: { className?: string }) {
  return (
    <Icon name="chevron-right" className={['tm-disclosure__chevron', className].filter(Boolean).join(' ')} size={13} />
  );
}
