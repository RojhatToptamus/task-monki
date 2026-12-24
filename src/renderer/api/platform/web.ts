import { isTeamId } from '../../../shared/teamAdmin';
import { teamHubPageUrl } from '../../../shared/teamHub';
import { createHubClient } from '../hubClient';
import { browserLocation } from './browserLocation';
import { storedPreferencesCache } from './preferencesCache';
import type { HubAccount, HubAccountState, Platform } from './platform';

/**
 * The app as a team's hub serves it to the browser: no This computer; the hub's own
 * client on its origin, with the person's web session, which keeps their saved views and
 * appearance; the last appearance for the next page's first frame, and its address,
 * which names the open task or view.
 */
export function createWebPlatform(win: Window = window): Platform {
  const designId = linkedDesign(win);
  const initialSettings = linkedSettings(win);
  return {
    hub: webHubAccount(win),
    native: { openExternal: (url) => void win.open(url, '_blank', 'noopener,noreferrer') },
    preferencesCache: storedPreferencesCache(win),
    designFrames: {
      ...(designId ? { designId } : {}),
      load: (id) => win.location.assign(`/app/?design=${encodeURIComponent(id)}`)
    },
    location: browserLocation(win),
    ...(initialSettings ? { initialSettings } : {})
  };
}

/** The team settings a link to the app names (`/app/?settings=team:<id>`, or `team` for the first team's). */
function linkedSettings(win: Window): Platform['initialSettings'] {
  const section = new URLSearchParams(win.location.search).get('settings');
  if (section === 'team') return 'team';
  const id = section?.startsWith('team:') ? section.slice('team:'.length) : undefined;
  return id && isTeamId(id) ? `team:${id}` : undefined;
}

/** The runner's Design the page was loaded to frame (`/app/?design=<id>`). */
function linkedDesign(win: Window): string | undefined {
  const id = new URLSearchParams(win.location.search).get('design') ?? undefined;
  return id && /^[0-9a-f-]{36}$/u.test(id) ? id : undefined;
}

/**
 * The browser's account is the hub's own page: signed in by its web session, which only
 * signs out here. Sent to sign in again, the person comes back to the page they were on.
 */
function webHubAccount(win: Window): HubAccount {
  const state: HubAccountState = { status: { state: 'SIGNED_IN', hubUrl: win.location.origin }, client: createHubClient() };
  const signIn = () => win.location.assign(`/sign-in?next=${encodeURIComponent(`/app/${win.location.search}`)}`);
  return {
    state: () => state,
    subscribe: () => () => undefined,
    // Signing out is the hub's own: it ends the web session and shows its sign-in page.
    signOut() {
      const form = win.document.createElement('form');
      form.method = 'post';
      form.action = '/sign-out';
      win.document.body.append(form);
      form.submit();
    },
    onSignedOut: signIn,
    // Linking and Connect GitHub go there, to GitHub, and back to the app, in this tab, in place of
    // this page: Back from the app they return to never shows the app as it was before.
    openHubPage(page, organizationId) {
      const url = new URL(teamHubPageUrl(page, win.location.origin, organizationId));
      if (page === 'github-link') url.searchParams.set('next', '/app/');
      win.location.replace(url.toString());
    },
    openPreview: { kind: 'window' }
  };
}
