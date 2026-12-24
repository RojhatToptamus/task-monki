import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { NextActionModel } from '../model/nextAction';
import { NextActionPanel } from './TaskDetail';

const moveToReview: NextActionModel = {
  title: 'Completed',
  primary: { id: 'move-to-review', label: 'Move to review' },
  secondaries: []
};

describe('NextActionPanel', () => {
  it('keeps a disabled task-level action visible with an accessible reason', () => {
    const html = renderToStaticMarkup(
      <NextActionPanel
        placement="task"
        model={moveToReview}
        requirements={[]}
        onAction={() => {}}
        actionState={() => ({
          disabled: true,
          title: 'Another task action is in progress.'
        })}
      />
    );
    const describedBy = html.match(/aria-describedby="([^"]+)"/)?.[1];

    expect(html).toContain('Move to review');
    expect(html).toContain('Another task action is in progress.');
    expect(describedBy).toBeTruthy();
    expect(html).toContain(`id="${describedBy}"`);
  });
});
