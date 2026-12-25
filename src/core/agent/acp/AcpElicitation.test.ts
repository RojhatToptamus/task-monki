import { describe, expect, it } from 'vitest';
import {
  mapAcpElicitationResponse,
  mapAcpFormElicitation
} from './AcpElicitation';

describe('ACP form elicitation mapping', () => {
  it('maps the shared AskUserQuestion form shape to native question UI and back', () => {
    const mapped = mapAcpFormElicitation({
      sessionId: 'session-1',
      toolCallId: 'question-tool-1',
      mode: 'form',
      message: 'Which direction should the Design use?',
      requestedSchema: {
        type: 'object',
        properties: {
          question_0: {
            type: 'string',
            title: 'Direction',
            oneOf: [
              {
                const: 'Marketplace',
                title: 'Marketplace',
                description: 'Let visitors browse and order.'
              },
              {
                const: 'Directory',
                title: 'Directory',
                description: 'Focus on vendors, hours, and location.'
              }
            ]
          },
          question_0_custom: {
            type: 'string',
            title: 'Other',
            _meta: {
              _askUserQuestionCustomAnswer: {
                questionId: 'question_0',
                isCustomAnswer: true
              }
            }
          }
        }
      }
    }, 'Claude Agent ACP');

    expect(mapped).toEqual({
      type: 'USER_INPUT',
      request: {
        questions: [
          {
            id: 'question_0',
            header: 'Direction',
            question: 'Which direction should the Design use?',
            isOther: true,
            isSecret: false,
            options: [
              {
                label: 'Marketplace',
                description: 'Let visitors browse and order.'
              },
              {
                label: 'Directory',
                description: 'Focus on vendors, hours, and location.'
              }
            ]
          }
        ]
      }
    });
    expect(
      mapAcpElicitationResponse(mapped.type, mapped.request, {
        interactionType: 'USER_INPUT',
        action: 'ANSWER',
        answers: { question_0: ['Decide for me'] }
      })
    ).toEqual({
      action: 'accept',
      content: { question_0_custom: 'Decide for me' }
    });
  });

  it('maps the questions that OpenCode asks, with its field for a typed answer', () => {
    const options = [{ const: 'Bun', title: 'Bun', description: 'Fast' }, { const: 'Node', title: 'Node', description: 'Stable' }];
    const mapped = mapAcpFormElicitation({
      sessionId: 'ses_1', toolCallId: 'call_1', mode: 'form', message: 'Questions',
      requestedSchema: { type: 'object', required: [], properties: {
        q0: { type: 'string', title: 'Runtime', description: 'Which runtime?', oneOf: options },
        q0_custom: { type: 'string', title: 'Runtime (other)', description: 'Type your own answer' },
        // Without a field for a typed answer: OpenCode leaves it out where a choice is worded like a secret.
        q1: { type: 'array', title: 'Goals', description: 'What matters?', items: { anyOf: options }, minItems: 1 }
      } }
    }, 'OpenCode');
    const labels = [{ label: 'Bun', description: 'Fast' }, { label: 'Node', description: 'Stable' }];
    expect(mapped).toEqual({ type: 'USER_INPUT', request: { questions: [
      { id: 'q0', header: 'Runtime', question: 'Which runtime?', isOther: true, isSecret: false, options: labels },
      { id: 'q1', header: 'Goals', question: 'What matters?', isOther: false, isSecret: false, allowsMultiple: true, options: labels }
    ] } });
    expect(mapAcpElicitationResponse(mapped.type, mapped.request, { interactionType: 'USER_INPUT', action: 'ANSWER', answers: { q0: ['Deno'], q1: ['Bun'] } }))
      .toEqual({ action: 'accept', content: { q0_custom: 'Deno', q1: ['Bun'] } });
  });

  it('delivers selected choices and custom text together through the ACP answer fields', () => {
    expect(mapAcpElicitationResponse('USER_INPUT', { questions: [{
      id: 'question_0', header: 'Services', question: 'Which services?', isOther: true, isSecret: false, allowsMultiple: true,
      options: [{ label: 'Pickup', description: '' }, { label: 'Delivery', description: '' }]
    }] }, { interactionType: 'USER_INPUT', action: 'ANSWER', answers: { question_0: ['Pickup', 'Prescription enquiry'] } })).toEqual({
      action: 'accept', content: { question_0: ['Pickup'], question_0_custom: 'Prescription enquiry' }
    });
  });

  it('keeps unrelated ACP forms on the existing generic elicitation path', () => {
    const mapped = mapAcpFormElicitation({
      sessionId: 'session-1',
      mode: 'form',
      message: 'Provide release details.',
      requestedSchema: {
        type: 'object',
        properties: {
          releaseName: { type: 'string', title: 'Release name' }
        }
      }
    }, 'ACP Agent');

    expect(mapped).toEqual({
      type: 'MCP_ELICITATION',
      request: {
        mode: 'form',
        serverName: 'ACP Agent',
        message: 'Provide release details.',
        requestedSchema: {
          type: 'object',
          properties: {
            releaseName: { type: 'string', title: 'Release name' }
          }
        }
      }
    });
  });
});
