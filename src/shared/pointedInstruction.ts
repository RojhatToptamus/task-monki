import type { PointedElement } from './collab/previewMessages';
import { quotedLines } from './quotedText';

/**
 * What was pointed at, as a message to the agent carries it: the element, then the page's console
 * errors and failed requests, each quoted line by line, because the application's page wrote them
 * and none of its lines may stand outside the quote and read as an instruction. `who` pointed:
 * "They" for a teammate's request, "I" for the driver's own message.
 */
export function pointedElementLines(context: PointedElement, who: 'They' | 'I'): string[] {
  const lines = ['', `${who} pointed at this element of the running application:`, ...quotedLines([
    `Page: ${context.path}`,
    `Element: ${context.tag} ${context.selector}`,
    ...(context.text ? [`Text: ${context.text}`] : [])
  ].join('\n'))];
  if (context.consoleErrors.length > 0) {
    lines.push('', 'Console errors on that page:', ...quotedLines(context.consoleErrors.map((entry) => entry.message).join('\n')));
  }
  if (context.failedRequests.length > 0) {
    lines.push('', 'Failed requests on that page:', ...quotedLines(
      context.failedRequests.map((entry) => `${entry.method} ${entry.url} ${entry.status || 'no response'}`).join('\n')
    ));
  }
  return lines;
}

/** The driver's own message with what they pointed at in the preview after it (`pointedElementLines`). */
export function withPointedElement(text: string, context: PointedElement): string {
  return [text, ...pointedElementLines(context, 'I')].join('\n');
}
