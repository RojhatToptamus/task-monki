import { describe, expect, it } from 'vitest';
import { CLIENT_TOOL_MAX_IMAGES, CLIENT_TOOL_MAX_IMAGES_BYTES } from '../../../shared/clientTools';
import {
  CLIENT_TOOL_MAX_IMAGE_BYTES,
  CLIENT_TOOL_MAX_TEXT_BYTES,
  clientToolContent,
  safeClientToolFailure
} from './ClientToolContract';
import { CHAT_CLIENT_TOOLS, clientToolSetForMode, DESIGN_CLIENT_TOOLS, PREVIEW_CLIENT_TOOLS } from './ClientToolSets';

describe('ClientToolContract', () => {
  it('maps bounded text and PNG bytes to native MCP content', () => {
    expect(
      clientToolContent({
        text: 'observed',
        images: ['one', 'two'].map((name) => ({ mimeType: 'image/png' as const, bytes: Buffer.from(name), width: 640, height: 480 }))
      })
    ).toEqual([
      { type: 'text', text: 'observed' },
      ...['one', 'two'].map((name) => ({ type: 'image', data: Buffer.from(name).toString('base64'), mimeType: 'image/png' }))
    ]);
  });

  it('rejects oversized tool output and redacts path-bearing failures', () => {
    expect(() => clientToolContent({ text: 'x'.repeat(CLIENT_TOOL_MAX_TEXT_BYTES + 1) })).toThrow('text result is too large');
    const images = (count: number, size: number) => Array.from({ length: count }, () => ({ mimeType: 'image/png' as const, bytes: Buffer.alloc(size), width: 1, height: 1 }));
    // One that is too large, too many, and some that are too large together.
    for (const given of [images(1, CLIENT_TOOL_MAX_IMAGE_BYTES + 1), images(CLIENT_TOOL_MAX_IMAGES + 1, 1), images(3, CLIENT_TOOL_MAX_IMAGES_BYTES / 3 + 1)]) {
      expect(() => clientToolContent({ text: 'observed', images: given })).toThrow('image result is invalid');
    }
    expect(safeClientToolFailure(new Error('/private/tmp/evidence.png failed'))).toBe('The tool operation failed.');
    expect(safeClientToolFailure(new Error('Choose one supported operation.'))).toBe('Choose one supported operation.');
  });

  it('grants each agent mode only its own tool set', () => {
    expect(clientToolSetForMode('DESIGN')).toBe(DESIGN_CLIENT_TOOLS);
    expect(clientToolSetForMode('PREVIEW')).toBe(PREVIEW_CLIENT_TOOLS);
    for (const mode of ['IMPLEMENTATION', 'FOLLOW_UP', 'ANALYSIS'] as const) expect(clientToolSetForMode(mode)).toBe(CHAT_CLIENT_TOOLS);
    // What only answers or judges reaches no other chat.
    for (const mode of ['SIDE_QUESTION', 'REVIEW', 'SUBAGENT'] as const) expect(clientToolSetForMode(mode)).toBeUndefined();
    expect(PREVIEW_CLIENT_TOOLS.tools).toEqual(['inspect_preview', 'propose_preview_configuration']);
    expect(new Set([DESIGN_CLIENT_TOOLS, PREVIEW_CLIENT_TOOLS, CHAT_CLIENT_TOOLS].map((set) => set.mcpServerName)).size).toBe(3);
  });
});
