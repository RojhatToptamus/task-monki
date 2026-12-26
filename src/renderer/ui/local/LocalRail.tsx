import type { AppView } from '../../model/taskView';
import { RailItem } from '../AppNavigation';

/** This computer's own pages in the rail, the same while its workspace loads and once it has. */
export function LocalRailItems({ navigation: nav }: {
  navigation: { view: AppView; openTask?: unknown; showView(view: AppView): void };
}) {
  const shows = (view: AppView) => !nav.openTask && nav.view === view;
  return <RailItem label="Previews" icon="previews" active={shows('previews')} onClick={() => nav.showView('previews')} />;
}
