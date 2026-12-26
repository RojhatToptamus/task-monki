import type { ReactNode } from 'react';

/** One thing of a table: its name in the first cell, and what it is compared by in the others. */
export interface TableRow {
  key: string;
  cells: readonly ReactNode[];
  /** It opens as a whole. */
  onOpen?(): void;
}

/** Things compared in columns, each as wide as it needs. A state in it has a ground. */
export function Table({ label, columns, rows }: { label: string; columns: readonly string[]; rows: readonly TableRow[] }) {
  return (
    <div className="p-table p-states">
      <table aria-label={label}>
        <thead><tr>{columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr></thead>
        <tbody>{rows.map((row) => (
          <tr key={row.key} data-opens={row.onOpen ? '' : undefined} onClick={row.onOpen}>{row.cells.map((cell, index) => (
            index ? <td key={index}>{cell}</td> : <th key={index} scope="row">{row.onOpen ? <button type="button" onClick={(event) => { event.stopPropagation(); row.onOpen?.(); }}>{cell}</button> : cell}</th>
          ))}</tr>
        ))}</tbody>
      </table>
    </div>
  );
}
