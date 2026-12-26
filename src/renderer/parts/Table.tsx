import type { ReactNode } from 'react';
import { unseen } from './piece';

/** A column by its name, or with its kind: numbers stand under each other by their last digit, and steps need no name in view. */
export type TableColumn = string | { label: string; kind: 'number' | 'steps' };

/** One thing of a table: its name in the first cell, and what it is compared by in the others. */
export interface TableRow {
  key: string;
  /** A sign before its name. */
  lead?: ReactNode;
  /** A quiet line under its name. */
  note?: ReactNode;
  cells: readonly ReactNode[];
  /** It opens as a whole. */
  onOpen?(): void;
}

/** Things compared in columns: the first takes the room that the others leave. A state in it has a ground. A menu at the end of a row shows with the pointer or the focus. */
export function Table({ label, columns, rows }: { label: string; columns: readonly TableColumn[]; rows: readonly TableRow[] }) {
  const kinds = columns.map((column) => (typeof column === 'string' ? undefined : column.kind));
  const name = (row: TableRow, cell: ReactNode) => {
    const words = row.note || row.lead ? (
      <span className="p-table__name">{row.lead}<span className="p-table__words"><span className="p-table__cut" title={typeof cell === 'string' ? cell : undefined}>{cell}</span>
        {row.note ? <span className="p-table__cut p-table__note" title={typeof row.note === 'string' ? row.note : undefined}>{row.note}</span> : null}</span></span>
    ) : <span className="p-table__cut" title={typeof cell === 'string' ? cell : undefined}>{cell}</span>;
    return row.onOpen ? <button type="button" onClick={(event) => { event.stopPropagation(); row.onOpen?.(); }}>{words}</button> : words;
  };
  return (
    <div className="p-table p-states p-low">
      <table aria-label={label}>
        <thead><tr>{columns.map((column, index) => {
          const words = typeof column === 'string' ? column : column.label;
          return <th key={words} scope="col" data-kind={kinds[index]}>{kinds[index] === 'steps' ? <span {...unseen}>{words}</span> : words}</th>;
        })}</tr></thead>
        <tbody>{rows.map((row) => (
          <tr key={row.key} data-opens={row.onOpen ? '' : undefined} onClick={row.onOpen}>{row.cells.map((cell, index) => (
            index ? <td key={index} data-kind={kinds[index]}>{kinds[index] === 'steps' ? <span className="p-table__steps">{cell}</span> : cell}</td> : <th key={index} scope="row">{name(row, cell)}</th>
          ))}</tr>
        ))}</tbody>
      </table>
    </div>
  );
}
