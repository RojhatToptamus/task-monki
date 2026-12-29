import type { JsonValue } from './protocol/generated/serde_json/JsonValue';

type Config = Record<string, JsonValue>;

/** Everything that Codex adds to a request for itself: tools, skills, memories, rules of the folder. A chat's name needs none. */
export const NOTHING_ELSE: Config = {
  web_search: 'disabled',
  project_doc_max_bytes: 0,
  features: { shell_tool: false, apps: false, plugins: false, multi_agent: false, skills: false, memories: false },
  'skills.include_instructions': false,
  include_permissions_instructions: false,
  include_apps_instructions: false,
  include_environment_context: false
};

/** What a thread besides leaves out that has tools of the app: Codex then offers its own for agents, notes, pictures and questions too. */
export const BARE_THREAD: Config = joinThreadConfig(NOTHING_ELSE, {
  'agents.enabled': false,
  features: { context_management: false, view_image: false },
  'tools.experimental_request_user_input.enabled': false
});

/** One configuration out of several. Codex reads `features` beside a `features.x` in no fixed order, so they are one object. */
export function joinThreadConfig(...parts: readonly Config[]): Config {
  return { ...Object.assign({}, ...parts), features: Object.assign({}, ...parts.map(({ features }) => features)) };
}
