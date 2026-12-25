interface Preview {
  type: string;
  subtype?: string;
  description?: string;
  overflow?: boolean;
  properties?: { name: string; type: string; value?: string }[];
  entries?: { key?: Preview; value: Preview }[];
}

/** A value of the page as Chrome describes it in an event. */
export interface RemoteObject {
  type?: string;
  subtype?: string;
  value?: unknown;
  description?: string;
  preview?: Preview;
}

/** Their description says more than their properties. */
const DESCRIBED = new Set(['error', 'regexp', 'date', 'node']);

const showPlain = (type: string, value = '') => (type === 'string' ? JSON.stringify(value) : type === 'accessor' ? '(...)' : value || type);

function showPreview({ type, subtype, description = '', overflow, properties = [], entries }: Preview): string {
  if (type !== 'object' || (!entries && !properties.length && !overflow)) {
    return description === 'Object' ? '{}' : description === 'Array(0)' ? '[]' : showPlain(type, description);
  }
  const isArray = subtype === 'array' || subtype === 'typedarray';
  const items = entries
    ? entries.map(({ key, value }) => (key ? `${showPreview(key)} => ` : '') + showPreview(value))
    : properties.map((p) => (isArray && /^\d+$/.test(p.name) ? '' : `${p.name}: `) + showPlain(p.type, p.value));
  if (overflow) items.push('…');
  if (isArray) return `[${items.join(', ')}]`;
  return `${description === 'Object' ? '' : `${description} `}{${items.join(', ')}}`;
}

/** A value the way the console of DevTools prints it: an object with its own properties, one level deep. */
export function showValue({ type, subtype, value, description, preview }: RemoteObject): string {
  if (value !== undefined) return typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (preview && !DESCRIBED.has(subtype || '')) return showPreview(preview);
  return description || type || '';
}
