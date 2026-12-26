import {
  humanizeEnum,
  looksLikeInternalEnum
} from '../model/formatting';
import { Code } from '../parts/Code';
import { Disclosure } from '../parts/Disclosure';
import { Fact, Facts } from '../parts/Facts';
import { Stack } from '../parts/Stack';
import { Text } from '../parts/Text';

export {
  formatStatusValue,
  humanizeEnum,
  looksLikeInternalEnum
} from '../model/formatting';

interface StructuredDataProps {
  value: unknown;
  rawLabel?: string;
  emptyLabel?: string;
}

export function StructuredData({
  value,
  rawLabel = 'View raw JSON',
  emptyLabel = 'No structured details.'
}: StructuredDataProps) {
  if (isEmptyValue(value)) return <Text tone="quiet">{emptyLabel}</Text>;
  return (
    <Stack gap="lines">
      <StructuredValue value={value} depth={0} />
      <Disclosure label={rawLabel}><Code>{stringifyJson(value)}</Code></Disclosure>
    </Stack>
  );
}

function StructuredValue({ value, depth }: { value: unknown; depth: number }) {
  if (Array.isArray(value)) {
    return <Stack gap="lines" list>{value.map((entry, index) => <StructuredValue key={index} value={entry} depth={depth + 1} />)}</Stack>;
  }
  if (isRecord(value)) {
    const entries = Object.entries(value).filter(([, entry]) => entry !== undefined);
    if (entries.length === 0) return <Text tone="quiet">Empty object.</Text>;
    if (depth > 1) return <Text role="code">{stringifyCompact(value)}</Text>;
    return (
      <Facts wraps>
        {entries.map(([key, entry]) => <Fact key={key} label={humanizeEnum(key)}><StructuredValue value={entry} depth={depth + 1} /></Fact>)}
      </Facts>
    );
  }
  return <PrimitiveValue value={value} />;
}

function PrimitiveValue({ value }: { value: unknown }) {
  if (value === null) return <Text tone="quiet">null</Text>;
  if (typeof value === 'boolean') return <Text>{value ? 'true' : 'false'}</Text>;
  if (typeof value === 'number') return <Text>{value.toLocaleString()}</Text>;
  if (typeof value === 'string') return <Text>{looksLikeInternalEnum(value) ? humanizeEnum(value) : value}</Text>;
  return <Text role="code">{String(value)}</Text>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isEmptyValue(value: unknown): boolean {
  if (value === undefined || value === null) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.length === 0;
  }
  if (isRecord(value)) {
    return Object.keys(value).length === 0;
  }
  return false;
}

function stringifyJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function stringifyCompact(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
