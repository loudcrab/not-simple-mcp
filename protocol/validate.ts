import * as z from 'zod';
import type { ToolDef } from './define.ts';

const schemas = new WeakMap<ToolDef, z.ZodType>();

function schemaOf(def: ToolDef): z.ZodType {
  let schema = schemas.get(def);
  if (!schema) {
    schema = z.looseObject({ ...def.params, ...def.hidden });
    schemas.set(def, schema);
  }
  return schema;
}

/** Agents send null for "not set" and the handlers read it that way. */
function withoutNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutNulls);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== null && v !== undefined)
      .map(([k, v]) => [k, withoutNulls(v)])
  );
}

const valueAt = (root: unknown, path: PropertyKey[]) =>
  path.reduce<unknown>((node, key) => (node as Record<PropertyKey, unknown> | undefined)?.[key], root);

/** Agents send a number in quotes, or a text without them: `converted` puts that right, so it is not an error. */
function isConvertible(issue: z.core.$ZodIssue, args: unknown): boolean {
  if (issue.code !== 'invalid_type') return false;
  const value = valueAt(args, issue.path);
  if (issue.expected === 'number') return typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value));
  return issue.expected === 'string' && typeof value === 'number';
}

/** The arguments with every value that `isConvertible` lets through in the type the contract names. */
export function converted<T extends Record<string, unknown>>(def: ToolDef, args: T): T {
  const issues = schemaOf(def).safeParse(withoutNulls(args)).error?.issues.filter((issue) => isConvertible(issue, args));
  if (!issues?.length) return args;
  const out = structuredClone(args);
  for (const { path, expected } of issues as z.core.$ZodIssueInvalidType[]) {
    const holder = valueAt(out, path.slice(0, -1)) as Record<PropertyKey, unknown>;
    const key = path.at(-1) as PropertyKey;
    holder[key] = expected === 'number' ? Number(holder[key]) : String(holder[key]);
  }
  return out;
}

/** Problems with the arguments of a call, empty when it may run. Never converts or strips anything. */
export function findArgProblems(def: ToolDef, args: unknown): string[] {
  const candidate = withoutNulls(args);
  const parsed = schemaOf(def).safeParse(candidate);
  if (parsed.success) return [];
  return parsed.error.issues
    .filter((issue) => !isConvertible(issue, candidate))
    .map((issue) => {
      const name = issue.path.join('.') || 'arguments';
      return valueAt(candidate, issue.path) === undefined ? `${name} is required` : `${name}: ${issue.message}`;
    });
}
