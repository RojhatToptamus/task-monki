import { useState } from 'react';
import type { OpenTargetRef } from '../../../shared/contracts';
import { repositoryName } from '../../model/repositories';
import { Button } from '../../parts/Button';
import { Menu } from '../../parts/Menu';
import { useOpenTargetMenuItems } from '../OpenTargetMenu';
import { useHost } from '../hostContext';
import { FieldError } from '../../parts/Field';

/** Open a run's source folder on the desktop, or pick the app from the shared open-target menu. */
export function SourceFolderActions({ source, target }: { source: string; target: OpenTargetRef }) {
  const { ops } = useHost();
  const name = repositoryName(source);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string>();
  const [menuOpen, setMenuOpen] = useState(false);
  const items = useOpenTargetMenuItems(target, menuOpen, setError);

  async function openFolder() {
    if (opening) return;
    setOpening(true);
    setError(undefined);
    try {
      const result = await ops.executeOpenTargetAction({ target, action: 'open', appId: 'default' });
      if (!result.ok) throw new Error(result.message ?? 'Could not open folder.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not open folder.');
    } finally {
      setOpening(false);
    }
  }

  return (
    <>
      <FieldError>{error}</FieldError>
      <Button label={`Open folder ${name}`} state={{ busy: opening, pending: false }} onPress={() => void openFolder()}>Open folder</Button>
      <Menu
        label={`Folder actions for ${name}`}
        tooltip="Folder actions"
        side="bottom"
        open={menuOpen}
        onOpenChange={setMenuOpen}
        items={items}
      />
    </>
  );
}
