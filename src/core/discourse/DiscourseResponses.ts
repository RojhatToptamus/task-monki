import { DISCOURSE_LIMITS, type DiscourseResponseWaveRecord } from '../../shared/discourse';

export function discourseDeadline(wave: DiscourseResponseWaveRecord): number | undefined {
  return wave.startedAt ? Date.parse(wave.startedAt) + DISCOURSE_LIMITS.maxChatDurationMs : undefined;
}

export function discourseTimeExpired(wave: DiscourseResponseWaveRecord, now: string): boolean {
  const deadline = discourseDeadline(wave);
  return deadline !== undefined && Date.parse(now) >= deadline;
}
