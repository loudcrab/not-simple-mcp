/** The one version. The build writes it into the manifest and refuses to run when a package.json disagrees. */
export const VERSION = '3.0.0';

/** A program that has not proved itself says its version too, and the text it goes into is read by an agent. */
export const isVersion = (text: unknown): text is string => typeof text === 'string' && /^\d+\.\d+\.\d+$/.test(text);
