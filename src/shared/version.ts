import packageJson from '../../package.json';

/**
 * Single source of truth for the Picalu version (extension and website),
 * sourced directly from package.json and mirrored into manifest.json by scripts/build.mjs.
 */
export const APP_VERSION: string = packageJson.version;
