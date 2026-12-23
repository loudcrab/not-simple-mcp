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

/** The handlers convert these themselves, so a number in quotes is not an error. */
function isConvertible(issue: z.core.$ZodIssue, args: unknown): boolean {
  if (issue.code !== 'invalid_type') return false;
  const value = valueAt(args, issue.path);
  if (issue.expected === 'number') return typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value));
  return issue.expected === 'string' && typeof value === 'number';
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
