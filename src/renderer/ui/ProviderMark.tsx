import type { CSSProperties } from 'react';
import type { AgentRuntimeDescriptor } from '../../shared/agent';
import grokDark from '../assets/provider-marks/grok-logomark-dark.svg';
import grokLight from '../assets/provider-marks/grok-logomark-light.svg';
import openaiBlack from '../assets/provider-marks/openai-blossom-black.svg';
import openaiWhite from '../assets/provider-marks/openai-blossom-white.svg';

/**
 * Each provider's official mark, unmodified, in the monochrome pair its owner publishes: one for a
 * light surface, one for a dark one (`assets/provider-marks/README.md` says where each came from).
 * `scale` is the width the file is drawn at, as a share of the icon's box, so the marks weigh the
 * same, about 14 of 16px across, centred in it. Each file keeps its own clear space inside its canvas.
 */
const PROVIDER_MARKS: Readonly<Record<string, { light: string; dark: string; scale: number }>> = {
  // The Blossom spans 354.7 of its 716-unit canvas: 1.77 draws it 14px across in a 16px box.
  OpenAI: { light: openaiBlack, dark: openaiWhite, scale: 1.77 },
  // xAI's Grok logomark, for the Grok agent: xAI names a file by its ink, `Dark` for a light surface.
  xAI: { light: grokDark, dark: grokLight, scale: 0.875 }
};

/**
 * The mark of the provider an agent's adapter declares (`billing.provider`): OpenAI's Blossom for
 * Codex, the Grok logomark for Grok. An agent whose provider has no mark here has its name alone. Size and placement are an icon's (DESIGN.md 8.3).
 */
export function ProviderMark({ agent, size = 16, className, keepsPlace }: {
  agent: Pick<AgentRuntimeDescriptor, 'billing'> | undefined;
  size?: 13 | 16;
  className?: string;
  /** In a list of agents every name starts at one edge, with or without a mark. */
  keepsPlace?: true;
}) {
  const mark = agent?.billing ? PROVIDER_MARKS[agent.billing.provider] : undefined;
  if (!mark) return keepsPlace ? <span className="tm-provider-mark" style={{ '--provider-mark-size': `${size}px` } as CSSProperties} aria-hidden="true" /> : null;
  const style = {
    '--provider-mark-size': `${size}px`,
    '--provider-mark-light': `url("${mark.light}")`,
    '--provider-mark-dark': `url("${mark.dark}")`,
    '--provider-mark-scale': `${mark.scale * 100}%`
  } as CSSProperties;
  return <span className={`tm-provider-mark${className ? ` ${className}` : ''}`} style={style} aria-hidden="true" />;
}
