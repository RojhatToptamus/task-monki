import { ATTACHMENT_PATH_OMITTED } from '../../../shared/attachments';
import { MANAGED_ATTACHMENT_PATH, omitAttachmentPaths } from '../AgentAttachmentDelivery';
import { DesignToolProtocolSanitizer } from '../journal/AgentProtocolRedaction';

const MCP_TRANSPORT_OMITTED = '[Task Monki MCP transport omitted]';

export class CodexProtocolSanitizer {
  private readonly designTools = new DesignToolProtocolSanitizer();

  sanitizeRaw(raw: string, direction: 'INBOUND' | 'OUTBOUND'): string {
    const designSanitized = this.designTools.sanitizeRaw(raw, direction);
    try {
      return JSON.stringify(this.sanitizeValue(JSON.parse(designSanitized)));
    } catch {
      return omitAttachmentPaths(designSanitized);
    }
  }

  sanitizeValue<T>(value: T): T {
    return sanitizeAttachmentValue(this.designTools.sanitizeValue(value)) as T;
  }
}

function sanitizeAttachmentValue(value: unknown): unknown {
  if (typeof value === 'string') {
    return omitAttachmentPaths(value);
  }
  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeAttachmentValue(entry));
  }
  if (!value || typeof value !== 'object') {
    return value;
  }

  const record = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(record)) {
    const sanitizedKey = MANAGED_ATTACHMENT_PATH.test(key) ? ATTACHMENT_PATH_OMITTED : key;
    if (record.type === 'localImage' && key === 'path') {
      result[sanitizedKey] = ATTACHMENT_PATH_OMITTED;
    } else if (key === 'mcp_servers' && entry && typeof entry === 'object') {
      result[sanitizedKey] = Object.fromEntries(
        Object.entries(entry as Record<string, unknown>).map(([name, config]) => [
          name,
          sanitizeMcpTransport(config)
        ])
      );
    } else if (key.startsWith('mcp_servers.')) {
      result[sanitizedKey] = sanitizeMcpTransport(entry);
    } else {
      result[sanitizedKey] = sanitizeAttachmentValue(entry);
    }
  }
  return result;
}

function sanitizeMcpTransport(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return sanitizeAttachmentValue(value);
  }
  const config = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(config).map(([key, entry]) => [
      key,
      ['url', 'command', 'args', 'cwd'].includes(key)
        ? MCP_TRANSPORT_OMITTED
        : sanitizeAttachmentValue(entry)
    ])
  );
}
