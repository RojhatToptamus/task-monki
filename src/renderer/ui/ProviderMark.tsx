import type { CSSProperties } from 'react';
import type { AgentId } from '../../shared/agent';
import antigravityDark from '../assets/provider-marks/antigravity-symbol-one-color-reverse.svg';
import antigravityLight from '../assets/provider-marks/antigravity-symbol-one-color.svg';
import claude from '../assets/provider-marks/claude-symbol.svg';
import grokDark from '../assets/provider-marks/grok-logomark-light.svg';
import grokLight from '../assets/provider-marks/grok-logomark-dark.svg';
import openaiDark from '../assets/provider-marks/openai-blossom-white.svg';
import openaiLight from '../assets/provider-marks/openai-blossom-black.svg';
import opencodeDark from '../assets/provider-marks/opencode-logo-dark.svg';
import opencodeLight from '../assets/provider-marks/opencode-logo-light.svg';

/**
 * Each agent's mark, as its owner publishes it: a file for a light surface and one for a dark one
 * (`assets/provider-marks/README.md` says where each came from). `scale` is the width the file is drawn
 * at, as a share of the icon's box, so that the marks weigh the same, about 14 of 16px.
 * An agent without a mark does not compile.
 */
const PROVIDER_MARKS: Readonly<Record<AgentId, { light: string; dark: string; scale: number }>> = {
  // The Blossom spans 354.7 of its 716-unit canvas.
  codex: { light: openaiLight, dark: openaiDark, scale: 1.77 },
  'claude-agent-acp': { light: claude, dark: claude, scale: 0.875 },
  // Four by five: 12 by 15px keeps each of its edges on a whole pixel.
  opencode: { light: opencodeLight, dark: opencodeDark, scale: 0.75 },
  'grok-acp': { light: grokLight, dark: grokDark, scale: 0.875 },
  // The arch spans 177 of its 207-unit canvas.
  'antigravity-acp': { light: antigravityLight, dark: antigravityDark, scale: 1.02 }
};

/** The mark of an agent, in the list of agents alone (DESIGN.md 8.3). It takes an icon's box. */
export function ProviderMark({ agentId }: { agentId: AgentId }) {
  const mark = PROVIDER_MARKS[agentId];
  const style = {
    '--provider-mark-light': `url("${mark.light}")`,
    '--provider-mark-dark': `url("${mark.dark}")`,
    '--provider-mark-scale': `${mark.scale * 100}%`
  } as CSSProperties;
  return <span className="tm-provider-mark" style={style} aria-hidden="true" />;
}
