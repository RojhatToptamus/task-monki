# Provider marks

These files are the marks of the agents' owners. `ProviderMark` shows them in the
list of agents, each keyed by its agent. Each file is as its owner publishes it.
Only the file names changed. Do not edit, recolour, crop or redraw them.

| File | Owner's file | SHA-256 |
|---|---|---|
| `openai-blossom-black.svg` | `OpenAI-logos/SVGs/OAI_OpenAI-Blossom_Black.svg` | `75c1e9fffa5e8c437bec1d67197a73992bca45d166c6ff23215185dea8fae92a` |
| `openai-blossom-white.svg` | `OpenAI-logos/SVGs/OAI_OpenAI-Blossom_White.svg` | `01d158767c4eec0e47bd617e67759c33da0accd1438be1a8d29dfdb99ce87285` |
| `grok-logomark-dark.svg` | `SpaceXAI_Grok_Assets/Grok_Logomark_Dark.svg` | `a127a7cd42b0450f7d3827a331b0730aab49fd99c3fe920d172475b9ffc83992` |
| `grok-logomark-light.svg` | `SpaceXAI_Grok_Assets/Grok_Logomark_Light.svg` | `b20648e2f111d7fbc91f58b22d1e76e9885b68a163cb5a1010f7f11bf5840491` |
| `opencode-logo-light.svg` | `opencode-logo-transparent-light.svg` | `8fb1cffb7171c85d4c12a8219250f31a397e316b53e94ca14c171452eb3efed7` |
| `opencode-logo-dark.svg` | `opencode-logo-transparent-dark.svg` | `502ff18efbef0432d8a702481669767c0738d744d18c45d6c3bd3b776d2d6a8e` |
| `antigravity-symbol-one-color.svg` | `antigravity-symbol-one-color.svg` | `b647daaf2b074ecb05b552e7cc3bd60f6dbf8311f8b9e29a91b916295d24ff5e` |
| `antigravity-symbol-one-color-reverse.svg` | `antigravity-symbol-one-color-reverse.svg` | `3c56bf027c6278db6dea6755b656fb1e0b76f59220d99c697d3d0e137b2600ce` |
| `claude-symbol.svg` | `resources/claude-logo.svg` | `a3101f3047a119aa11825ad9369510f0c472428c8c52d420e31bc62db44a8364` |

## OpenAI: the Blossom, for Codex

- Source: `https://cdn.openai.com/brand/openai-logos.zip`, the "Download
  logos" pack on `https://openai.com/brand/`. Downloaded 21 November 2026.
- Guideline: OpenAI's Design Guidelines and Marks usage terms on the same
  page. The Blossom is shown only in its black and white files, with no added
  colour, effect or element, and never as Task Monki's own branding.
- Clear space: the file's 716-unit canvas holds the prescribed clear space
  around the 354.7-unit mark, which is centred in it. `ProviderMark` draws
  the mark 14px across in a 16px box, and its clear space falls in the gap
  and padding around it.

## xAI: the Grok logomark, for Grok

- Source: `https://data.x.ai/logos/SpaceXAI_Grok_Assets.zip` (SHA-256
  `db9129acd4efc4c2202d25afe31b70281a79f8507f75520ab5e6b3356895a7e9`), the
  download on `https://x.ai/legal/brand-guidelines` (dated 14 February 2025).
  Read 23 November 2026. The site refuses plain downloads, so the two files
  came from the zip in a browser; their hashes match the zip's entries.
- Files: the Grok logomark. xAI names each file by its ink: `Dark` is the
  near-black mark for a light surface, `Light` the white one for a dark
  surface. The guidelines cover the agent, Grok, by name.
- Guideline: logos only exactly as provided, only to refer to the company or
  its services, with no implied endorsement or partnership, and nothing placed
  so close that it reads as a new mark. No clear-space rule. The square canvas
  holds the mark edge to edge.

## OpenCode: the logo

- Source: `https://opencode.ai/brand`, the "Default" files for light and for dark
  backgrounds, from `services/site/public/brand/files` in `anomalyco/opencode` (MIT)
  at `e8252515`. Read 26 December 2026.
- Guideline: the light file on light surfaces and the dark file on dark ones, no
  other colours, never with the wordmark beside it, and scaled in steps of 4 by 5px,
  so that each edge lands on a whole pixel. `ProviderMark` draws it at 12 by 15px.
  The page asks for at least 16 by 20px, more than an icon's box holds.

## Google: the Antigravity icon

- Source: `https://antigravity.google/press`, "Icon - one color" and "Icon - white".
  Read 26 December 2026. The page states no rules for use.

## Anthropic: the Claude symbol, for Claude

- Source: Anthropic's extension `anthropic.claude-code` 2.1.358 for Visual Studio
  Code. Read 26 December 2026.
- Guideline: `https://www.anthropic.com/legal/trademark-guidelines`. Anthropic allows
  its marks only in material that it approved before, and no change of colour. The
  symbol alone exists in one colour, so both modes show the same file.

## Adding an agent

`ProviderMark` does not compile without a mark for each agent in `AGENT_NAMES`. Add
the owner's one-colour pair here with its source, date and guideline, then its entry in
`src/renderer/ui/ProviderMark.tsx`, with the `scale` that makes it weigh as the others
do in a 16px box: a round mark about 14px across.
