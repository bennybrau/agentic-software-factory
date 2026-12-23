import { z } from 'zod';

/**
 * Zod issues as plain sentences for a person (#186). Zod 4's English defaults
 * read like "Invalid input: expected string, received undefined"; these read
 * "title is required". A message a schema wrote by hand (a `.refine`, a regex
 * hint) is kept as written, after the field it is about.
 *
 * Browser-safe: no node built-ins here.
 */

export type PlainIssueOptions = {
  /**
   * What the parsed value is called. Put before the issue's path, and used alone
   * when the issue is about the whole value. Unset: the path alone, or `body`.
   */
  name?: string;
  /** What the whole value is called when there is no name and no path. Default `body`. */
  whole?: string;
};

const zodDefault = z.locales.en().localeError as (issue: unknown) => string | { message: string } | undefined | null;
const DEFAULT_INVALID_TYPE = /^Invalid input: expected \S+, received (\S+)$/;

const TYPE_TEXT: Record<string, string> = {
  string: 'text',
  number: 'a number',
  int: 'a whole number',
  bigint: 'a whole number',
  boolean: 'true or false',
  array: 'a list',
  object: 'an object',
  date: 'a date',
  null: 'empty',
};

const UNITS: Record<string, [string, string]> = {
  string: ['character', 'characters'], array: ['item', 'items'], set: ['item', 'items'], map: ['entry', 'entries'], file: ['byte', 'bytes'],
};
const count = (n: number, unit: [string, string]) => `${n} ${unit[n === 1 ? 0 : 1]}`;

/** `schedule.kind`, `roles item 2`, `files item 1 path`; a list index counts from 1. */
function field(path: readonly PropertyKey[], { name, whole = 'body' }: PlainIssueOptions): string {
  let text = name ?? '';
  let afterKey = false;
  for (const seg of path) {
    const isItem = typeof seg === 'number';
    const s = isItem ? `item ${seg + 1}` : String(seg);
    text = !text ? s : `${text}${!isItem && afterKey ? '.' : ' '}${s}`;
    afterKey = !isItem;
  }
  return text || whole;
}

function isDefaultMessage(issue: z.core.$ZodIssue): boolean {
  if (issue.code === 'invalid_type') return DEFAULT_INVALID_TYPE.test(issue.message);
  const d = zodDefault(issue);
  return (typeof d === 'string' ? d : d?.message) === issue.message;
}

/** One issue as a sentence, e.g. `schedule.kind must be one of daily, weekly`. */
export function plainIssue(issue: z.core.$ZodIssue, opts: PlainIssueOptions = {}): string {
  const f = field(issue.path, opts);
  if (!isDefaultMessage(issue)) return `${f}: ${issue.message}`;
  switch (issue.code) {
    case 'invalid_type': {
      if (issue.message.match(DEFAULT_INVALID_TYPE)?.[1] === 'undefined') return `${f} is required`;
      return `${f} must be ${TYPE_TEXT[issue.expected] ?? issue.expected}`;
    }
    case 'too_small': {
      const min = Number(issue.minimum);
      const unit = UNITS[issue.origin];
      if (issue.exact) return unit ? `${f} must have exactly ${count(min, unit)}` : `${f} must be exactly ${min}`;
      const least = issue.inclusive ? min : min + 1;
      if (issue.origin === 'string' && least <= 1) return `${f} is required`;
      if (unit) return `${f} needs at least ${count(least, unit)}`;
      return issue.inclusive ? `${f} must be at least ${min}` : `${f} must be more than ${min}`;
    }
    case 'too_big': {
      const max = Number(issue.maximum);
      const unit = UNITS[issue.origin];
      if (issue.exact) return unit ? `${f} must have exactly ${count(max, unit)}` : `${f} must be exactly ${max}`;
      if (unit) return `${f} can have at most ${count(issue.inclusive ? max : max - 1, unit)}`;
      return issue.inclusive ? `${f} must be at most ${max}` : `${f} must be less than ${max}`;
    }
    case 'invalid_value':
      return issue.values.length === 1 ? `${f} must be ${String(issue.values[0])}` : `${f} must be one of ${issue.values.map(String).join(', ')}`;
    case 'unrecognized_keys':
      return `${f} has ${issue.keys.length === 1 ? 'an unknown field' : 'unknown fields'}: ${issue.keys.join(', ')}`;
    case 'invalid_union': {
      // A discriminated union names the values its key may take.
      const options = (issue as { options?: unknown[] }).options;
      if (options?.length) return `${f} must be one of ${options.map(String).join(', ')}`;
      return `${f} is not valid`;
    }
    default:
      return `${f} is not valid`;
  }
}

/** Every issue as a sentence, joined with `; `. */
export function plainIssues(issues: readonly z.core.$ZodIssue[], opts: PlainIssueOptions = {}): string {
  return issues.map((i) => plainIssue(i, opts)).join('; ');
}
