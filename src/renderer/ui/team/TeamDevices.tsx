import { useState } from 'react';
import type { SignedInDevice } from '../../../shared/teamAdmin';
import type { HubClient } from '../../api/hubClient';
import { clockOrDay } from '../../model/formatting';
import { deviceLabel, orderedDevices, ownDeviceWord } from '../../model/teamAdmin';
import { Menu } from '../../parts/Menu';
import { Notice } from '../../parts/Notice';
import { Card } from '../../parts/Card';
import { Section } from '../../parts/Section';
import { Table } from '../../parts/Table';
import { Text } from '../../parts/Text';

/**
 * The person's own sessions at the hub: this app's first, named This computer or This browser
 * under its device, then the newest. Another device signs out here; this one from Signed in.
 */
export function TeamDevices({ devices, change }: {
  devices: readonly SignedInDevice[];
  change(work: (client: HubClient) => Promise<unknown>): Promise<void>;
}) {
  const [error, setError] = useState<string>();
  const signOut = (device: SignedInDevice) => {
    setError(undefined);
    void change((client) => client.signOutDevice(device.id))
      .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : 'That device was not signed out.'));
  };
  return (
    <Section title="Signed-in devices">
      <Card>
        <Table label="Signed-in devices" columns={['Device', 'Signed in', { label: 'Actions', kind: 'steps' }]} rows={orderedDevices(devices).map((device) => ({
          key: device.id, note: device.current ? ownDeviceWord(device.userAgent) : undefined,
          cells: [deviceLabel(device.userAgent), <Text key="time" tone="quiet" title={new Date(device.createdAt).toLocaleString()}>{clockOrDay(device.createdAt)?.text}</Text>, device.current ? null : (
            <Menu key="menu" label={`Actions for ${deviceLabel(device.userAgent)}`} tooltip="More actions" side="bottom"
              items={[{ label: 'Sign out', danger: true, onSelect: () => signOut(device) }]} />
          )]
        }))} />
      </Card>
      <Notice>{error}</Notice>
    </Section>
  );
}
