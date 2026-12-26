import type { SoftwareUpdateState } from '../../shared/softwareUpdate';
import type { IconName } from '../parts/Icon';
import { RailItem } from '../parts/Window';

export interface SoftwareUpdateNoticeProps {
  state: SoftwareUpdateState;
  onDownload(): void;
  onInstall(): void;
}

/** The rail's update control: one sign, a dot while it needs the user, and the state in its tooltip. */
export function SoftwareUpdateNotice({ state, onDownload, onInstall }: SoftwareUpdateNoticeProps) {
  const notice = buildSoftwareUpdateNotice(state);
  if (!notice) return null;
  if (notice.action === 'none') return <RailDownload label={`${notice.label}, ${notice.percent}%`} progressLabel="Update download progress" percent={notice.percent} />;
  return <RailItem icon={SIGNS[notice.tone]} label={notice.label} tooltip={notice.title} dot={notice.showDot} failed={notice.tone === 'failed'}
    onPress={notice.action === 'install' ? onInstall : onDownload} />;
}

/** A download under way, in the rail: its sign with a dot, and what and how far in its tooltip. */
export function RailDownload({ label, progressLabel, percent }: { label: string; progressLabel: string; percent: number }) {
  return <RailItem icon="update" label={label} dot progress={percent} progressLabel={progressLabel} />;
}

const SIGNS: Record<'available' | 'downloading' | 'ready' | 'failed', IconName> = { available: 'update', downloading: 'update', ready: 'again', failed: 'failed' };

export function buildSoftwareUpdateNotice(state: SoftwareUpdateState): {
  tone: 'available' | 'downloading' | 'ready' | 'failed';
  label: string;
  title: string;
  action: 'download' | 'install' | 'none';
  percent: number;
  showDot: boolean;
} | null {
  const version = state.availableVersion;
  if (state.status === 'available' && version) {
    return {
      tone: 'available',
      label: `Update to ${version}`,
      title: `Download Task Monki ${version}`,
      action: 'download',
      percent: 0,
      showDot: true
    };
  }
  if (state.status === 'downloading' && version) {
    const percent = Math.round(state.progress?.percent ?? 0);
    return {
      tone: 'downloading',
      label: `Downloading ${version}`,
      title: `Downloading Task Monki ${version}`,
      action: 'none',
      percent,
      showDot: true
    };
  }
  if (state.status === 'downloaded') {
    return {
      tone: 'ready',
      label: 'Restart to update',
      title: 'Restart Task Monki and install the update',
      action: 'install',
      percent: 100,
      showDot: false
    };
  }
  if (state.status === 'error' && version) {
    return {
      tone: 'failed',
      label: 'Update failed',
      title: 'Try downloading the update again',
      action: 'download',
      percent: 0,
      showDot: true
    };
  }
  return null;
}
