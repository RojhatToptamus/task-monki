import { useState, type ComponentProps } from 'react';
import { Row } from '../parts/Row';

/** A row that opens what stands under it, and keeps that itself. `begins`: it starts open. */
export function OpenRow({ begins = false, ...row }: { begins?: boolean } & Omit<ComponentProps<typeof Row>, 'opens' | 'onPress' | 'href'>) {
  const [open, setOpen] = useState(begins);
  return <Row {...row} opens={open} onPress={() => setOpen(!open)} />;
}
