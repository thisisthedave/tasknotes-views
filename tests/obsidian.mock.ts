import moment from 'moment';

export { moment };

/** Supplies the path fields cycle tests use while preserving runtime instance checks. */
export class TFile {
	constructor(public path = '') {}

	get basename(): string {
		return this.path.split('/').at(-1)?.replace(/\.md$/i, '') ?? '';
	}
}

/** Provides the slash normalization needed by cycle naming tests. */
export function normalizePath(path: string): string {
	return path.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^\//, '').replace(/\/$/, '');
}

/** Reads JSON-backed frontmatter in close-operation fixtures. */
export function getFrontMatterInfo(content: string) {
	return { exists: true, frontmatter: content };
}

/** Parses the JSON subset of YAML used by the close-operation fixture. */
export function parseYaml(content: string): unknown {
	return JSON.parse(content) as unknown;
}

/** Supplies project detector tags for fixtures. */
export function parseFrontMatterTags(): string[] {
	return [];
}
