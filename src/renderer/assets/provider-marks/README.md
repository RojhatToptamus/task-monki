# Provider marks

These files are the providers' own marks. `ProviderMark` shows them beside an
agent's name, chosen by the provider the agent's adapter declares
(`billing.provider`). Each file is byte-identical to the owner's download.
Only the file names changed. Do not edit, recolour, crop or redraw them.

| File | Owner's file | SHA-256 |
|---|---|---|
| `openai-blossom-black.svg` | `OpenAI-logos/SVGs/OAI_OpenAI-Blossom_Black.svg` | `75c1e9fffa5e8c437bec1d67197a73992bca45d166c6ff23215185dea8fae92a` |
| `openai-blossom-white.svg` | `OpenAI-logos/SVGs/OAI_OpenAI-Blossom_White.svg` | `01d158767c4eec0e47bd617e67759c33da0accd1438be1a8d29dfdb99ce87285` |
| `grok-logomark-dark.svg` | `SpaceXAI_Grok_Assets/Grok_Logomark_Dark.svg` | `a127a7cd42b0450f7d3827a331b0730aab49fd99c3fe920d172475b9ffc83992` |
| `grok-logomark-light.svg` | `SpaceXAI_Grok_Assets/Grok_Logomark_Light.svg` | `b20648e2f111d7fbc91f58b22d1e76e9885b68a163cb5a1010f7f11bf5840491` |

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
  surface. The adapter declares `billing.provider` `xAI`, and the agent is
  Grok, which the guidelines cover by name.
- Guideline: logos only exactly as provided, only to refer to the company or
  its services, with no implied endorsement or partnership, and nothing placed
  so close that it reads as a new mark. No clear-space rule. The square canvas
  holds the mark edge to edge.

## Adding a provider

An agent whose provider has no mark here shows its name beside the neutral agent
sign, as Claude does: Anthropic asks for its written permission to show its marks.

Add the owner's monochrome pair here with its source, date and guideline, then
add one entry to `PROVIDER_MARKS` in `src/renderer/ui/ProviderMark.tsx`, keyed
by the declared `billing.provider`, with the `scale` that makes it weigh as the
others do in a 16px box: a round mark about 14px across.
