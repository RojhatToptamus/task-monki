import { fail, record } from './host/validation';

/** Checks a value and gives it back as what it is. `at` names its place in a refusal. */
export type Shape<T> = (value: unknown, at: string) => T;

/** Several lines of text that say something. */
export function words(max: number): Shape<string> {
  return (value, at) => {
    if (typeof value !== 'string' || !value.trim()) fail(`${at} must be text`);
    if (value.length > max) fail(`${at} has more than ${max} characters`);
    if (/\p{Cs}/u.test(value)) fail(`${at} must be well-formed text`);
    return value;
  };
}

/** One line of text, as a name or a sentence in a list. */
export function line(max: number): Shape<string> {
  const text = words(max);
  return (value, at) => {
    const checked = text(value, at);
    if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(checked) || checked !== checked.trim()) fail(`${at} must be one line`);
    return checked;
  };
}

export const id: Shape<string> = (value, at) => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(value)) fail(`${at} must be an id`);
  return value;
};

/** A time as the app writes it, so that two of them compare as text. */
export const time: Shape<string> = (value, at) => {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value)) || new Date(value).toISOString() !== value) fail(`${at} must be a time`);
  return value;
};

export function whole(min: number, max = Number.MAX_SAFE_INTEGER): Shape<number> {
  return (value, at) => {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) fail(`${at} must be a whole number from ${min} to ${max}`);
    return value;
  };
}

export const amount: Shape<number> = (value, at) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${at} must be a number`);
  return value;
};

export const flag: Shape<boolean> = (value, at) => {
  if (typeof value !== 'boolean') fail(`${at} must be true or false`);
  return value;
};

/** A mark that is there or not. */
export const mark: Shape<true> = (value, at) => {
  if (value !== true) fail(`${at} can only be true`);
  return value;
};

export function oneOf<const T extends string>(...allowed: readonly T[]): Shape<T> {
  return (value, at) => {
    if (!(allowed as readonly unknown[]).includes(value)) fail(`${at} must be one of ${allowed.join(', ')}`);
    return value as T;
  };
}

export function list<T>(item: Shape<T>, max: number): Shape<T[]> {
  return (value, at) => {
    if (!Array.isArray(value)) fail(`${at} must be a list`);
    if (value.length > max) fail(`${at} has more than ${max} entries`);
    return value.map((entry, index) => item(entry, `${at}[${index}]`));
  };
}

export function optional<T>(shape: Shape<T>): Shape<T | undefined> {
  return (value, at) => (value === undefined ? undefined : shape(value, at));
}

/** Names each field of `T`, those that can be missing too, so a new field without a check does not compile. */
type Fields<T> = { readonly [K in keyof T]-?: Shape<T[K]> };

/** An object with these fields and no other. */
export function object<T extends object>(fields: Fields<T>): Shape<T> {
  const entries = Object.entries(fields) as Array<[string, Shape<unknown>]>;
  return (value, at) => {
    const given = record(value, at);
    for (const key of Object.keys(given)) if (!Object.hasOwn(fields, key)) fail(`${at} has an unexpected field ${JSON.stringify(key)}`);
    return Object.fromEntries(entries.flatMap(([key, shape]) => {
      const checked = shape(given[key], `${at}.${key}`);
      return checked === undefined ? [] : [[key, checked]];
    })) as T;
  };
}

/** Values by an id. */
export function byId<T>(shape: Shape<T>): Shape<Record<string, T>> {
  return (value, at) => Object.fromEntries(Object.entries(record(value, at)).map(([key, entry]) => [id(key, at), shape(entry, `${at}.${key}`)]));
}

/** One of several objects, told apart by one field. */
export function either<T extends object, K extends keyof T & string>(key: K, kinds: { readonly [V in T[K] & string]: Shape<Extract<T, Record<K, V>>> }): Shape<T> {
  const which = oneOf(...(Object.keys(kinds) as Array<T[K] & string>));
  return (value, at) => kinds[which(record(value, at)[key], `${at}.${key}`)](value, at) as T;
}
