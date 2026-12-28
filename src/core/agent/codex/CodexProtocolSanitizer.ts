import { nameAttachmentPaths, type AttachmentName } from '../AgentAttachmentDelivery';
import { DesignToolProtocolSanitizer } from '../journal/AgentProtocolRedaction';

const MCP_TRANSPORT_OMITTED = '[Task Monki MCP transport omitted]';

export class CodexProtocolSanitizer {
  private readonly designTools = new DesignToolProtocolSanitizer();

  constructor(private readonly nameOf?: AttachmentName) {}

  sanitizeRaw(raw: string, direction: 'INBOUND' | 'OUTBOUND'): string {
    const designSanitized = this.designTools.sanitizeRaw(raw, direction);
    try {
      return JSON.stringify(this.sanitizeValue(JSON.parse(designSanitized)));
    } catch {
      return nameAttachmentPaths(designSanitized, this.nameOf);
    }
  }

  sanitizeValue<T>(value: T): T {
    return sanitizeAttachmentValue(this.designTools.sanitizeValue(value), (text) => nameAttachmentPaths(text, this.nameOf)) as T;
  }
}

function sanitizeAttachmentValue(value: unknown, clean: (text: string) => string): unknown {
  if (typeof value === 'string') {
    return clean(value);
  }
  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeAttachmentValue(entry, clean));
  }
  if (!value || typeof value !== 'object') {
    return value;
  }

  const record = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(record)) {
    const sanitizedKey = clean(key);
    if (key === 'mcp_servers' && entry && typeof entry === 'object') {
      result[sanitizedKey] = Object.fromEntries(
        Object.entries(entry as Record<string, unknown>).map(([name, config]) => [
          name,
          sanitizeMcpTransport(config, clean)
        ])
      );
    } else if (key.startsWith('mcp_servers.')) {
      result[sanitizedKey] = sanitizeMcpTransport(entry, clean);
    } else {
      result[sanitizedKey] = sanitizeAttachmentValue(entry, clean);
    }
  }
  return result;
}

function sanitizeMcpTransport(value: unknown, clean: (text: string) => string): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return sanitizeAttachmentValue(value, clean);
  }
  const config = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(config).map(([key, entry]) => [
      key,
      ['url', 'command', 'args', 'cwd'].includes(key)
        ? MCP_TRANSPORT_OMITTED
        : sanitizeAttachmentValue(entry, clean)
    ])
  );
}
