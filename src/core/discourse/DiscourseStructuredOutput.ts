/** Only the continuation decision is structured; the conversation remains normal prose. */
export function parseDiscoursePeerOutput(value: string): { message: string; requestAuthorResponse: boolean } {
  const record = parseRecord(value);
  if (Object.keys(record).some((key) => key !== 'message' && key !== 'requestAuthorResponse') ||
      typeof record.requestAuthorResponse !== 'boolean') throw new Error('The peer response format is invalid.');
  return { message: requireMessage(record.message), requestAuthorResponse: record.requestAuthorResponse };
}

function parseRecord(value: string): Record<string, unknown> {
  const trimmed = value.trim().replace(/^```(?:json)?\s*/iu, '').replace(/\s*```$/u, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error('Discourse peer output is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Discourse peer output must be a JSON object.');
  }
  return parsed as Record<string, unknown>;
}

function requireMessage(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value, 'utf8') > 64 * 1024) {
    throw new Error('Discourse peer message is invalid.');
  }
  return value.trim();
}
