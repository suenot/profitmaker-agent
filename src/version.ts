import pkg from '../package.json' with { type: 'json' };

/** The one version source is package.json. */
export const VERSION: string = pkg.version;
