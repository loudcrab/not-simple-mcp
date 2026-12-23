import * as z from 'zod';

// MV3 forbids eval, and zod probes for it unless told not to.
z.config({ jitless: true });

/** 'session' tools need no tab, 'tab' tools act on a confined tab, 'hub' tools never reach the extension. */
export type ToolScope = 'session' | 'tab' | 'hub';
export type RiskTier = 'safe_read' | 'interact' | 'sensitive' | 'blocked';
type BaseRisk = Extract<RiskTier, 'safe_read' | 'interact'>;
type RawArgs = Record<string, unknown>;

export interface ToolDef<
  P extends z.ZodRawShape = z.ZodRawShape,
  H extends z.ZodRawShape = z.ZodRawShape,
  S extends ToolScope = ToolScope,
> {
  name: string;
  description: string;
  scope: S;
  /** Tier when none of the user's confirmation rules applies to the call. */
  risk: BaseRisk | ((args: RawArgs) => BaseRisk);
  /** The call waits for a person, so the hub gives it minutes instead of the default timeout. */
  waitsForUser?: (args: RawArgs) => boolean;
  /** With savePath the hub must ask the extension for base64, which it leaves out by default. */
  savePathNeedsBase64?: boolean;
  /** false when neither the result nor an error can contain anything a page wrote: titles and addresses count. */
  pageContent?: false;
  /** What tools/list publishes. */
  params: P;
  /** Aliases and wider types the handlers accept and tools/list does not mention. Overrides params. */
  hidden?: H;
}

/** Any JSON object; a function because zod keeps metadata per instance. */
export const freeObject = () => z.record(z.string(), z.unknown());

export const overwrite = z.boolean().describe('Replace the file at savePath if it exists (default: false).').optional();

export const defineTool = <
  P extends z.ZodRawShape,
  const S extends ToolScope,
  H extends z.ZodRawShape = Record<never, never>,
>(
  def: ToolDef<P, H, S>
): ToolDef<P, H, S> => def;

type ShapeOf<T> = T extends ToolDef<infer P, infer H, ToolScope> ? Omit<P, keyof H> & H : never;
export type ToolArgsOf<T> = z.infer<z.ZodObject<ShapeOf<T>, z.core.$strip>>;
