import { MoreHorizontal } from 'lucide-react';
import { useState } from 'react';
import type { SignedInDevice } from '../../../shared/teamAdmin';
import type { HubClient } from '../../api/hubClient';
import { clockOrDay } from '../../model/formatting';
import { deviceLabel, orderedDevices, ownDeviceWord } from '../../model/teamAdmin';
import { ActionMenu } from '../ActionMenu';
import { SettingsSubsection } from '../SettingsPane';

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
    <SettingsSubsection title="Signed-in devices">
      <div className="tm-table tm-team-table">
        <table>
          <colgroup>
            <col />
            <col className="tm-team-table__signed-in" />
            <col className="tm-team-table__actions" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Device</th>
              <th scope="col">Signed in</th>
              <th scope="col"><span className="tm-visually-hidden">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {orderedDevices(devices).map((device) => (
              <tr key={device.id} className={device.current ? 'tm-table__row--static' : undefined}>
                <td>
                  <span className="tm-team-person tm-team-person--plain">
                    <span className="tm-table__primary">{deviceLabel(device.userAgent)}</span>
                    {device.current ? <span className="tm-team-person__sub">{ownDeviceWord(device.userAgent)}</span> : null}
                  </span>
                </td>
                <td><span className="tm-team-word" title={new Date(device.createdAt).toLocaleString()}>{clockOrDay(device.createdAt)?.text}</span></td>
                <td className="tm-table__actions">
                  {device.current ? null : (
                    <ActionMenu className="tm-table__menu" label={`Actions for ${deviceLabel(device.userAgent)}`} tooltip="More actions" side="bottom"
                      trigger={<MoreHorizontal size={16} aria-hidden="true" />}
                      items={[{ label: 'Sign out', danger: true, onSelect: () => signOut(device) }]} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {error ? <p className="tm-error" role="alert">{error}</p> : null}
    </SettingsSubsection>
  );
}
