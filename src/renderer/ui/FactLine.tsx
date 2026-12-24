/**
 * Short facts on one line, each its own span 8px apart, never joined by a
 * separator glyph (DESIGN.md §5). The gap is a generated space, so assistive
 * technology reads the facts as separate words. The surrounding element sets
 * the type and colour; `owed` sets the last fact in the waiting ink, a step
 * the person owes.
 */
export function FactLine({ facts, owed = false }: { facts: readonly string[]; owed?: boolean }) {
  return (
    <span className="tm-fact-line">
      {facts.map((fact, index) => <span key={index} {...(owed && index === facts.length - 1 ? { className: 'tm-fact-line__owed' } : {})}>{fact}</span>)}
    </span>
  );
}
