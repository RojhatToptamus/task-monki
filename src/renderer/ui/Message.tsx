export function MessageTime({ value }: { value: string }) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return <time dateTime={value} title={date.toLocaleString()}>
    {new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(date)}
  </time>;
}
