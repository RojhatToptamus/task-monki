import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { TaskActivityViewModel } from '../model/taskActivity';
import { TaskActivityPanel, formatTaskActivityTimestamp } from './TaskActivityPanel';

describe('Activity Timeline timestamp formatting', () => {
  it('does not describe invalid timestamps as recent activity', () => {
    expect(formatTaskActivityTimestamp('not-a-date')).toEqual({
      date: 'Unknown',
      day: 'Unknown date',
      time: '',
      full: 'Unknown time',
      label: 'Unknown time'
    });
  });

  it('keeps evidence in the full ledger, collapsed', () => {
    const view: TaskActivityViewModel = {
      totalCount: 1,
      items: [
        {
          id: 'item-1',
          at: '2026-07-02T10:05:00.000Z',
          actor: 'GitHub',
          title: 'Checks failed',
          tone: 'error',
          category: 'delivery',
          evidence: {
            summary: '1 failed check blocks PR readiness.',
            rows: [
              {
                label: 'CI / lint-and-test',
                value: 'Blocks PR readiness',
                href: 'https://github.com/example/repo/actions/runs/1'
              }
            ]
          }
        }
      ]
    };
    const ledger = renderToStaticMarkup(<TaskActivityPanel variant="debug" view={view} />);
    expect(ledger).toContain('<details');
    expect(ledger).toContain('1 failed check blocks PR readiness.');
    expect(ledger).toContain('CI / lint-and-test');
    expect(ledger).not.toContain('<summary>Details</summary>');
  });

  it('shows the Overview history as one line until the person opens it', () => {
    const html = renderToStaticMarkup(
      <TaskActivityPanel
        variant="overview"
        view={{
          totalCount: 4,
          items: [
            {
              id: 'older',
              at: '2026-07-02T10:04:00.000Z',
              actor: 'Task Monki',
              title: 'Worktree ready',
              tone: 'success',
              category: 'workflow'
            },
            {
              id: 'latest',
              at: '2026-07-02T10:05:00.000Z',
              actor: 'Reviewer',
              title: 'Review completed',
              tone: 'action',
              category: 'review'
            }
          ]
        }}
      />
    );

    // One line, which opens to everything.
    expect(html).toContain('History');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('Worktree ready');
  });

  it('omits the Overview activity surface when there are no items', () => {
    const html = renderToStaticMarkup(
      <TaskActivityPanel
        variant="overview"
        view={{ totalCount: 0, items: [] }}
      />
    );

    expect(html).toBe('');
  });

  it('renders debug task activity with the same evidence rows and a separate raw audit', () => {
    const html = renderToStaticMarkup(
      <TaskActivityPanel
        variant="debug"
        view={{
          totalCount: 1,
          items: [
            {
              id: 'item-1',
              at: '2026-07-02T10:05:00.000Z',
              actor: 'GitHub',
              title: 'Checks failed',
              tone: 'error',
              category: 'delivery',
              evidence: {
                summary: '1 failed check blocks PR readiness.',
                rows: [{ label: 'CI / lint-and-test', value: 'Blocks PR readiness' }]
              }
            }
          ]
        }}
        rawEvents={[
          {
            id: 'event-1',
            type: 'TASK_CREATED',
            taskId: 'task-1',
            source: 'ui',
            sourceEventId: 'event-1',
            occurredAt: '2026-07-02T10:04:00.000Z',
            receivedAt: '2026-07-02T10:04:00.000Z',
            payload: { title: 'Add task activity' }
          },
          {
            id: 'event-2',
            type: 'CI_ROLLUP_CAPTURED',
            taskId: 'task-1',
            source: 'github',
            sourceEventId: 'event-2',
            occurredAt: '2026-07-02T10:05:00.000Z',
            receivedAt: '2026-07-02T10:05:00.000Z',
            payload: { status: 'FAILING' }
          }
        ]}
      />
    );

    expect(html).toMatch(/<h3[^>]*>(?:<[^>]+>)*Task activity</u);
    expect(html).toContain('CI / lint-and-test');
    expect(html).toContain('Blocks PR readiness');
    expect(html).toContain('Full event audit');
    expect(html).toContain('>2 events</span>');
    expect(html).toContain('Task created');
    expect(html).toContain('Checks synced');
  });
});
