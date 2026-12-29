import { INSPECT_DESIGN_TOOL_NAME } from '../../shared/clientTools';
import { validateDesignEntryPath } from '../../shared/design';
import { safeClientToolFailure, type ClientToolDefinition } from '../agent/clientTools/ClientToolContract';
import type { BrowserOperation } from '../browser/AgentBrowserRuntime';

export { INSPECT_DESIGN_TOOL_NAME };

export const INSPECT_DESIGN_TOOL_DEFINITION: ClientToolDefinition = {
  name: INSPECT_DESIGN_TOOL_NAME,
  description:
    'Open and inspect the exact current Design candidate. Use only the operations needed for this change.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['operation'],
    properties: {
      operation: {
        type: 'string',
        description:
          'Choose one bridge operation. Browser actions use operation "act" plus an action.',
        enum: [
          'open_candidate',
          'observe',
          'navigate',
          'act',
          'set_viewport',
          'set_media',
          'screenshot',
          'accessibility'
        ]
      },
      path: { type: 'string', description: 'For navigate: an absolute path within the selected application, including optional query and fragment.', maxLength: 2048, pattern: '^/(?!/)' },
      action: {
        type: 'string',
        description: 'Required only when operation is "act".',
        enum: [
          'click',
          'double_click',
          'hover',
          'focus',
          'fill',
          'type',
          'key',
          'select',
          'check',
          'uncheck',
          'scroll',
          'scroll_into_view',
          'drag',
          'wait'
        ]
      },
      ref: {
        type: 'string',
        description: 'A current snapshot reference including its @ prefix, for example @e4.',
        pattern: '^@e[1-9][0-9]{0,4}$'
      },
      targetRef: {
        type: 'string',
        description: 'A second current snapshot reference including its @ prefix.',
        pattern: '^@e[1-9][0-9]{0,4}$'
      },
      value: { type: 'string', maxLength: 4096 },
      values: {
        type: 'array',
        minItems: 1,
        maxItems: 20,
        items: { type: 'string', maxLength: 4096 }
      },
      direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
      amount: { type: 'integer', minimum: 1, maximum: 2000 },
      milliseconds: { type: 'integer', minimum: 0, maximum: 2000 },
      width: {
        type: 'integer',
        description: 'Required only for set_viewport.',
        minimum: 320,
        maximum: 2560
      },
      height: {
        type: 'integer',
        description: 'Required only for set_viewport.',
        minimum: 320,
        maximum: 2000
      },
      colorScheme: {
        type: 'string',
        enum: ['light', 'dark']
      },
      reducedMotion: { type: 'boolean' },
      fullPage: { type: 'boolean' }
    },
    oneOf: [
      {
        title: 'Navigate within the selected application',
        properties: { operation: { const: 'navigate' } },
        required: ['operation', 'path']
      },
      {
        title: 'Open the exact current candidate',
        properties: { operation: { const: 'open_candidate' } },
        required: ['operation']
      },
      {
        title: 'Refresh the snapshot, console, and runtime errors',
        properties: { operation: { const: 'observe' } },
        required: ['operation']
      },
      {
        title: 'Perform one browser action, then observe',
        properties: {
          operation: { const: 'act' }
        },
        required: ['operation', 'action']
      },
      {
        title: 'Set the viewport, then observe',
        properties: {
          operation: { const: 'set_viewport' }
        },
        required: ['operation', 'width', 'height']
      },
      {
        title: 'Set color and motion media, then observe',
        properties: {
          operation: { const: 'set_media' }
        },
        required: ['operation', 'colorScheme', 'reducedMotion']
      },
      {
        title: 'Capture a transient screenshot',
        properties: { operation: { const: 'screenshot' } },
        required: ['operation']
      },
      {
        title: 'Run the bounded accessibility audit',
        properties: { operation: { const: 'accessibility' } },
        required: ['operation']
      }
    ]
  }
};

/** Design failures reach the provider as text; paths never do. */
export function safeDesignClientToolFailure(error: unknown): string {
  return safeClientToolFailure(
    error,
    'The Design browser operation failed. Correct the source or open a fresh candidate.'
  );
}

/** What the agent may ask for with the tool: the operations of the browser, and to open the candidate that it made. */
export type InspectDesignOperation = { operation: 'open_candidate' } | BrowserOperation;

export function parseInspectDesignOperation(value: unknown): InspectDesignOperation {
  if (!isRecord(value) || typeof value.operation !== 'string') {
    throw new Error('inspect_design requires one supported operation.');
  }
  switch (value.operation) {
    case 'navigate':
      assertOnlyKeys(value, ['operation', 'path']);
      validateDesignEntryPath(value.path);
      return { operation: 'navigate', path: value.path };
    case 'open_candidate':
    case 'observe':
    case 'accessibility':
      assertOnlyKeys(value, ['operation']);
      return { operation: value.operation };
    case 'set_viewport':
      assertOnlyKeys(value, ['operation', 'width', 'height']);
      if (typeof value.width !== 'number' || typeof value.height !== 'number') {
        throw new Error('inspect_design viewport values must be numbers.');
      }
      return { operation: 'set_viewport', width: value.width, height: value.height };
    case 'set_media':
      assertOnlyKeys(value, ['operation', 'colorScheme', 'reducedMotion']);
      if (
        !['light', 'dark'].includes(String(value.colorScheme)) ||
        typeof value.reducedMotion !== 'boolean'
      ) {
        throw new Error('inspect_design media values are invalid.');
      }
      return {
        operation: 'set_media',
        colorScheme: value.colorScheme as 'light' | 'dark',
        reducedMotion: value.reducedMotion
      };
    case 'screenshot':
      assertOnlyKeys(value, ['operation', 'ref', 'fullPage']);
      if (
        (value.ref !== undefined && typeof value.ref !== 'string') ||
        (value.fullPage !== undefined && typeof value.fullPage !== 'boolean')
      ) {
        throw new Error('inspect_design screenshot values are invalid.');
      }
      return {
        operation: 'screenshot',
        ...(value.ref === undefined ? {} : { ref: value.ref }),
        ...(value.fullPage === undefined ? {} : { fullPage: value.fullPage })
      };
    case 'act':
      return parseActionOperation(value);
    default:
      throw new Error('inspect_design operation is not supported.');
  }
}

function parseActionOperation(
  value: Record<string, unknown>
): Extract<BrowserOperation, { operation: 'act' }> {
  assertOnlyKeys(value, [
    'operation',
    'action',
    'ref',
    'targetRef',
    'value',
    'values',
    'direction',
    'amount',
    'milliseconds'
  ]);
  const allowedActions = [
    'click',
    'double_click',
    'hover',
    'focus',
    'fill',
    'type',
    'key',
    'select',
    'check',
    'uncheck',
    'scroll',
    'scroll_into_view',
    'drag',
    'wait'
  ] as const;
  if (!allowedActions.includes(value.action as (typeof allowedActions)[number])) {
    throw new Error('inspect_design action is not supported.');
  }
  if (
    (value.ref !== undefined && typeof value.ref !== 'string') ||
    (value.targetRef !== undefined && typeof value.targetRef !== 'string') ||
    (value.value !== undefined && typeof value.value !== 'string') ||
    (value.values !== undefined &&
      (!Array.isArray(value.values) ||
        value.values.some((entry) => typeof entry !== 'string'))) ||
    (value.direction !== undefined &&
      !['up', 'down', 'left', 'right'].includes(String(value.direction))) ||
    (value.amount !== undefined && typeof value.amount !== 'number') ||
    (value.milliseconds !== undefined && typeof value.milliseconds !== 'number')
  ) {
    throw new Error('inspect_design action values are invalid.');
  }
  return {
    operation: 'act',
    action: value.action as (typeof allowedActions)[number],
    ...(value.ref === undefined ? {} : { ref: value.ref }),
    ...(value.targetRef === undefined ? {} : { targetRef: value.targetRef }),
    ...(value.value === undefined ? {} : { value: value.value }),
    ...(value.values === undefined ? {} : { values: value.values as string[] }),
    ...(value.direction === undefined
      ? {}
      : { direction: value.direction as 'up' | 'down' | 'left' | 'right' }),
    ...(value.amount === undefined ? {} : { amount: value.amount }),
    ...(value.milliseconds === undefined
      ? {}
      : { milliseconds: value.milliseconds })
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function assertOnlyKeys(
  value: Record<string, unknown>,
  allowed: readonly string[]
): void {
  const keys = new Set(allowed);
  if (Object.keys(value).some((key) => !keys.has(key))) {
    throw new Error('inspect_design received an unsupported argument.');
  }
}
