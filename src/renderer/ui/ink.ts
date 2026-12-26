import type { Tone } from '../model/viewTypes';
import type { TextTone } from '../parts/Text';

const INKS: Record<Exclude<Tone, 'neutral'>, TextTone> = { info: 'info', action: 'waiting', success: 'done', error: 'failed' };

/** The ink of a state's tone. A neutral one stays quiet. */
export const inkOf = (tone: Tone | undefined): TextTone => (tone && tone !== 'neutral' ? INKS[tone] : 'quiet');
