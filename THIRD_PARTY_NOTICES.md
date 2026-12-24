# Third-Party Notices

Task Monki includes and depends on third-party software. Those components
remain subject to their original licenses and copyright notices; the Task
Monki MIT License does not replace or modify those terms.

## OpenAI Codex protocol bindings

Files under `src/core/agent/codex/protocol/generated/` are generated from
OpenAI Codex App Server schemas. They remain subject to the applicable
Apache License 2.0 terms for the upstream Codex material. The full license is
provided at `THIRD_PARTY_LICENSES/OpenAI-Codex-Apache-2.0.txt` in the source
repository and at `legal/third-party/OpenAI-Codex-Apache-2.0.txt` in desktop
packages.

OpenAI Codex

Copyright 2025 OpenAI

## Claude Design System prompt and skills

Task Monki's Design instructions and Design skill pack adapt substantial
parts of the open-source Claude Design System prompt and skills. The source
material is available under the MIT License. The full license is provided at
`THIRD_PARTY_LICENSES/Claude-Design-System-MIT.txt` in the source repository
and at `legal/third-party/Claude-Design-System-MIT.txt` in desktop packages.

Claude Design System prompt and skills

Copyright 2026 Trystan Sarrade

## Instrument Sans and Geist Mono

Task Monki's interface is set in Instrument Sans and its code in Geist Mono.
Both fonts are bundled with the app and licensed under the SIL Open Font
License 1.1. The full licenses are provided at
`THIRD_PARTY_LICENSES/Instrument-Sans-OFL-1.1.txt` and
`THIRD_PARTY_LICENSES/Geist-Mono-OFL-1.1.txt` in the source repository and at
`legal/third-party/` in desktop packages.

Instrument Sans

Copyright 2022 The Instrument Sans Project Authors

Geist Mono

Copyright 2024 The Geist Project Authors

## Electron and Chromium

Task Monki desktop builds include Electron and Chromium components. Packaged
applications include Electron's `LICENSE` and `LICENSES.chromium.html`, which
contain the applicable Electron, Chromium, and bundled component notices.

## Claude Agent ACP

Desktop packages include `claude-agent-acp`, which is licensed under the Apache
License 2.0, in one file with the open source packages that it uses. Their
licenses are at `legal/third-party/claude-agent-acp-licenses.txt` in desktop
packages.

## Programs that Task Monki downloads

Desktop packages do not include Codex, the Claude Agent SDK, Claude Code, Grok,
OpenCode, Google Antigravity, `agent-browser` or Chrome for Testing. When a person
asks for one of them, Task Monki downloads the unchanged file from its publisher's
address. The publisher's terms apply.

## Main runtime dependencies

Task Monki's direct open-source runtime dependencies are React and React DOM,
Radix UI, Lucide React, CodeMirror stream modes, the Lezer parsers,
`use-stick-to-bottom`, `electron-updater`, Previewhost, and `yaml`. Previewhost
uses node-postgres (`pg`), node-redis (`redis`), Koffi, and the Model Context
Protocol SDK. These packages, and their transitive dependencies, remain
licensed by their respective authors under the terms shipped with each package
or source distribution.

## Trademarks and non-endorsement

Task Monki is an independent project and is not affiliated with, sponsored by,
or endorsed by OpenAI, Anthropic, xAI, Electron, GitHub, GitLab, Docker, Google,
or the authors of other third-party products it supports. Third-party names and
marks belong to their respective owners and are used only to identify
compatible products, services, or upstream software. The OpenAI Blossom and the Grok logomark
appear beside the agents they identify, as their owners publish them; their
sources and usage terms are recorded in
`src/renderer/assets/provider-marks/README.md`.
