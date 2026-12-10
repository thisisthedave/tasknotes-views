import { App, moment as obsidianMoment, normalizePath, TFile } from 'obsidian';
import type Moment from 'moment';
import TaskNotesViewsPlugin from '../main';
import type { CycleNoteOpenMode } from '../settings';
import { getTaskNotesApi } from '../tasknotes/TaskNotesApi';
import { getCycleNumber, renderCycleRelativePath } from './CycleNaming';
import { CycleDateRange, getCycleDateRange, getNextCycleDateRange, isDateInCycleRange } from './CycleSchedule';

// Obsidian exposes Moment at runtime; this explicit type preserves the safe API boundary for ESLint.
const moment: typeof Moment = obsidianMoment;

interface TemplaterPluginShape {
	templater?: { overwrite_file_commands(file: TFile): Promise<void> };
}

export interface CreateCycleOptions {
	range?: CycleDateRange;
	cycleNumber?: number;
	openIn?: CycleNoteOpenMode;
}

/** Describes the existing or not-yet-created cycle that contains a target calendar date. */
export interface CycleDestination {
	file: TFile | null;
	range: CycleDateRange;
	cycleNumber: number;
	name: string;
	renameTo?: string;
}

/** Captures the next-cycle defaults used when opening the creation dialog. */
export interface NextCycle {
	range: CycleDateRange;
	cycleNumber: number;
	previousProject: TFile | null;
}

/** Describes the exact file and changes shown by a cycle creation preview. */
export interface CycleCreationPlan extends NextCycle {
	file: TFile | null;
	sourcePath: string | null;
	path: string;
	action: 'create' | 'rename' | 'renameAndUpdate' | 'update' | 'open';
}

/** Owns cycle path inference and note creation while keeping command orchestration small. */
export class CycleProjectService {
	constructor(private readonly app: App, private readonly plugin: TaskNotesViewsPlugin) {}

	/** Returns the explicit cycle folder or inherits TaskNotes' public default task folder snapshot. */
	getCycleFolder(): string {
		const configured = this.plugin.settings.cycleProjectFolder.trim();
		if (configured) return normalizePath(configured);
		const api = getTaskNotesApi(this.app);
		const inherited = api?.hasCapability('settings.snapshot') ? api.settings?.snapshot().tasksFolder?.trim() : '';
		return inherited ? normalizePath(inherited) : '';
	}

	/** Lists cycle-like Markdown files under the configured root. */
	listCycleFiles(): TFile[] {
		const folder = this.getCycleFolder();
		return this.app.vault.getMarkdownFiles().filter((file) => {
			if (folder && !file.path.startsWith(`${folder}/`)) return false;
			if (getCycleNumber(file.path) !== null) return true;
			const range = this.getStoredCycleRange(file);
			return Boolean(range && file.path === this.getCyclePath(range, 1));
		});
	}

	/** Reads a cycle's configured dates when both properties contain calendar dates. */
	getStoredCycleRange(file: TFile): CycleDateRange | null {
		const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
		const startDate = String(frontmatter?.[this.plugin.settings.projectStartProperty] ?? '');
		const endDate = String(frontmatter?.[this.plugin.settings.projectEndProperty] ?? '');
		return /^\d{4}-\d{2}-\d{2}$/.test(startDate) && /^\d{4}-\d{2}-\d{2}$/.test(endDate)
			? { startDate, endDate } : null;
	}

	/** Finds the existing cycle whose configured project dates inclusively contain an ISO calendar date. */
	findCycleContainingDate(date: string): TFile | null {
		return this.getCyclesContainingDate(date)[0]?.file ?? null;
	}

	/** Reads each stored cycle whose frontmatter dates contain the requested day. */
	private getCyclesContainingDate(date: string): Array<{ file: TFile; range: CycleDateRange }> {
		return this.listCycleFiles().flatMap((file) => {
			const range = this.getStoredCycleRange(file);
			return range && isDateInCycleRange(date, range) ? [{ file, range }] : [];
		});
	}

	/** Plans an assignment without renaming an existing cycle or reusing a numbered note for another range. */
	planAssignment(date: string): CycleDestination {
		const range = getCycleDateRange(date, this.plugin.settings.cycleStartDay, this.plugin.settings.cycleDurationWeeks);
		const existing = this.findCycleNoteForDate(date, range);
		const cycleNumber = existing ? getCycleNumber(existing.path) ?? 1 : this.getAvailableCycleNumber(range);
		const path = this.getCyclePath(range, cycleNumber);
		return { file: existing, range, cycleNumber, name: existing?.basename ?? path.split('/').at(-1)?.replace(/\.md$/i, '') ?? path };
	}

	/** Allocates a sequence number after the known annual cycles, skipping occupied paths. */
	getAvailableCycleNumber(range: CycleDateRange): number {
		if (!this.plugin.settings.cycleNameFormat.includes('{cycle}')) return 1;
		const year = range.startDate.slice(0, 4);
		let number = this.listCycleFiles().reduce((next, file) => {
			const stored = this.getStoredCycleRange(file);
			return stored?.startDate.startsWith(`${year}-`) ? Math.max(next, (getCycleNumber(file.path) ?? 0) + 1) : next;
		}, 1);
		while (this.app.vault.getAbstractFileByPath(this.getCyclePath(range, number))) number += 1;
		return number;
	}

	/** Previews the configured cycle for a selected day, including repairs to an existing note. */
	planCycleCreation(date: string, initial: NextCycle): CycleCreationPlan {
		const { cycleStartDay, cycleDurationWeeks, cycleNameFormat } = this.plugin.settings;
		const containing = this.getExistingCycleDestination(date);
		const selected = moment(date, 'YYYY-MM-DD', true);
		const anchor = moment(initial.range.startDate, 'YYYY-MM-DD', true);
		const length = Math.max(1, Math.floor(cycleDurationWeeks)) * 7;
		const days = selected.diff(anchor, 'days');
		// Anchor multi-week selections to the inferred schedule so adjacent dates stay in the same cycle.
		const start = cycleStartDay === 'current' ? containing?.range.startDate ?? date : anchor
			.add(Math.floor(days / length) * length, 'days').format('YYYY-MM-DD');
		const storedStartRange = containing && getCycleDateRange(containing.range.startDate, cycleStartDay, cycleDurationWeeks);
		const range = isDateInCycleRange(date, initial.range) ? initial.range
			: storedStartRange && storedStartRange.startDate === containing?.range.startDate && isDateInCycleRange(date, storedStartRange)
				? storedStartRange : getCycleDateRange(start, 'current', cycleDurationWeeks);
		const numbered = cycleNameFormat.includes('{cycle}');
		const defaultRange = range === initial.range;
		const files = this.listCycleFiles();
		const withSameStart = files.find((file) => this.getStoredCycleRange(file)?.startDate === range.startDate);
		const namedForDate = numbered ? this.findDatedNumberedCycle(range, files, length) : undefined;
		const candidate = namedForDate ?? containing?.file ?? withSameStart;
		const cycleNumber = numbered ? (candidate && getCycleNumber(candidate.path)) ||
			(defaultRange ? initial.cycleNumber : this.getAvailableCycleNumber(range)) : 1;
		const path = this.getCyclePath(range, cycleNumber);
		const configured = this.app.vault.getAbstractFileByPath(path);
		const file = configured instanceof TFile ? configured : candidate ?? null;
		const stored = file && this.getStoredCycleRange(file);
		const datesMatch = stored?.startDate === range.startDate && stored.endDate === range.endDate;
		const action = !file ? 'create' : file.path !== path ? (datesMatch ? 'rename' : 'renameAndUpdate') : datesMatch ? 'open' : 'update';
		const dayBefore = moment(range.startDate, 'YYYY-MM-DD', true).subtract(1, 'day').format('YYYY-MM-DD');
		const previous = defaultRange ? initial.previousProject : this.getExistingCycleDestination(dayBefore)?.file;
		const previousProject = previous && (defaultRange || this.getStoredCycleRange(previous)?.endDate === dayBefore) ? previous : null;
		return { range, cycleNumber, previousProject, file, sourcePath: file?.path ?? null, path, action };
	}

	/** Matches a numbered filename with enough date detail to distinguish it from neighboring cycles. */
	private findDatedNumberedCycle(range: CycleDateRange, files: TFile[], durationDays: number): TFile | undefined {
		const start = moment(range.startDate, 'YYYY-MM-DD', true);
		const before = { ...range, startDate: start.clone().subtract(durationDays, 'days').format('YYYY-MM-DD') };
		const after = { ...range, startDate: start.add(durationDays, 'days').format('YYYY-MM-DD') };
		return files.find((file) => {
			const number = getCycleNumber(file.path);
			return number !== null && file.path === this.getCyclePath(range, number) &&
				file.path !== this.getCyclePath(before, number) && file.path !== this.getCyclePath(after, number);
		});
	}

	/** Renames or stamps a confirmed existing cycle using Obsidian's link-aware file manager. */
	async repairCycle(plan: CycleCreationPlan): Promise<void> {
		const { file, path, range, action } = plan;
		if (!file) return;
		if (file.path !== path) {
			await this.ensureParentFolders(path);
			if (this.app.vault.getAbstractFileByPath(path)) throw new Error(`Cycle rename destination already exists: ${path}`);
			await this.app.fileManager.renameFile(file, path);
		}
		if (action === 'update' || action === 'renameAndUpdate') await this.writeCycleDates(file, range);
	}

	/** Resolves today's configured note before falling back to a dated legacy cycle. */
	findCycleNoteForDate(date: string, range: CycleDateRange): TFile | null {
		if (!this.plugin.settings.cycleNameFormat.includes('{cycle}')) {
			// A date-only format identifies one exact note; prefer it when old cycles overlap its dates.
			const configured = this.app.vault.getAbstractFileByPath(this.getCyclePath(range, 1));
			if (configured instanceof TFile) return configured;
		}
		return this.findCycleContainingDate(date);
	}

	/** Plans the scheduled cycle containing a future date, preserving an already-created custom cycle when present. */
	getCycleDestinationForDate(date: string, currentCycle?: TFile): CycleDestination {
		const existing = this.getExistingCycleDestination(date);
		if (existing) return existing;
		const frontmatter = currentCycle && this.app.metadataCache.getFileCache(currentCycle)?.frontmatter;
		const currentRange = {
			startDate: String(frontmatter?.[this.plugin.settings.projectStartProperty] ?? ''),
			endDate: String(frontmatter?.[this.plugin.settings.projectEndProperty] ?? ''),
		};
		let range = /^\d{4}-\d{2}-\d{2}$/.test(currentRange.startDate) && /^\d{4}-\d{2}-\d{2}$/.test(currentRange.endDate) && date >= currentRange.startDate
			? currentRange : getCycleDateRange(date, this.plugin.settings.cycleStartDay, this.plugin.settings.cycleDurationWeeks);
		let cycleNumber = currentCycle ? getCycleNumber(currentCycle.path) ?? 1 : 1;
		while (!isDateInCycleRange(date, range)) {
			range = getNextCycleDateRange(range, this.plugin.settings.cycleDurationWeeks);
			cycleNumber += 1;
		}
		const path = this.getCyclePath(range, cycleNumber);
		return { file: null, range, cycleNumber, name: path.replace(/\.md$/i, '').split('/').at(-1) ?? path };
	}

	/** Prefers a configured date-based note and identifies existing paths generated with the old calendar year. */
	getExistingCycleDestination(date: string): CycleDestination | null {
		const matching = this.getCyclesContainingDate(date);
		const first = matching[0];
		if (!first) return null;
		const fallback = { ...first, cycleNumber: getCycleNumber(first.file.path) ?? 1, name: first.file.basename };
		if (this.plugin.settings.cycleNameFormat.includes('{cycle}')) return fallback;

		const configured = matching.find(({ file, range }) => file.path === this.getCyclePath(range, 1));
		if (configured) return { ...configured, cycleNumber: getCycleNumber(configured.file.path) ?? 1, name: configured.file.basename };

		// Reuse the legacy note's contents and links when the old formatter produced its exact path.
		const legacy = matching.find(({ file, range }) => file.path === this.getCyclePath(range, 1, true));
		if (!legacy) return fallback;
		const renameTo = this.getCyclePath(legacy.range, 1);
		if (this.app.vault.getAbstractFileByPath(renameTo)) return fallback;
		return { ...legacy, cycleNumber: 1, name: renameTo.split('/').at(-1)?.replace(/\.md$/i, '') ?? renameTo, renameTo };
	}

	/** Resolves a confirmed destination, repairing a legacy filename through Obsidian's link-aware rename. */
	async resolveCycleDestination(destination: CycleDestination): Promise<TFile> {
		const { file, renameTo, range, cycleNumber } = destination;
		if (!file) return this.createCycle({ range, cycleNumber, openIn: this.plugin.settings.openCycleAfterRollover });
		if (renameTo && file.path !== renameTo) {
			await this.ensureParentFolders(renameTo);
			if (this.app.vault.getAbstractFileByPath(renameTo)) throw new Error(`Cycle rename destination already exists: ${renameTo}`);
			await this.app.fileManager.renameFile(file, renameTo);
		}
		return file;
	}

	/**
	 * Infers the next unoccupied range and annual counter from existing cycle metadata.
	 *
	 * When today belongs to a stored cycle, the next range follows that cycle rather
	 * than the nominal weekday schedule. Consecutive future cycles are skipped so a
	 * newly created note never begins inside an existing cycle.
	 */
	inferNextCycle(today = moment().format('YYYY-MM-DD')): NextCycle {
		const baseRange = getCycleDateRange(today, this.plugin.settings.cycleStartDay, this.plugin.settings.cycleDurationWeeks);
		const datedCycles = this.listCycleFiles().map((file) => {
			const frontmatter = this.app.metadataCache.getFileCache(file)?.frontmatter;
			const startDate = String(frontmatter?.[this.plugin.settings.projectStartProperty] ?? '');
			const endDate = String(frontmatter?.[this.plugin.settings.projectEndProperty] ?? '');
			return { file, startDate, endDate, cycleNumber: getCycleNumber(file.path) ?? 0 };
		}).filter((cycle) => /^\d{4}-\d{2}-\d{2}$/.test(cycle.startDate) && /^\d{4}-\d{2}-\d{2}$/.test(cycle.endDate))
			.sort((left, right) => left.startDate.localeCompare(right.startDate));
		let previous = datedCycles.find((cycle) => isDateInCycleRange(today, cycle)) ?? null;
		let range = previous
			? getNextCycleDateRange(previous, this.plugin.settings.cycleDurationWeeks)
			: null;
		// Stored ranges are authoritative: follow each immediately occupied range before creating a gap-free successor.
		while (range) {
			const candidateRange = range;
			const occupied = datedCycles.find((cycle) => isDateInCycleRange(candidateRange.startDate, cycle));
			if (!occupied) break;
			previous = occupied;
			range = getNextCycleDateRange(occupied, this.plugin.settings.cycleDurationWeeks);
		}
		const latest = datedCycles.at(-1);
		const resolvedRange = range ?? (latest && latest.startDate >= baseRange.startDate
			? getNextCycleDateRange({ startDate: latest.startDate, endDate: latest.endDate }, this.plugin.settings.cycleDurationWeeks)
			: baseRange);
		const numberedPrevious = previous ?? latest;
		const sameYear = numberedPrevious?.startDate.slice(0, 4) === resolvedRange.startDate.slice(0, 4);
		return { range: resolvedRange, cycleNumber: sameYear ? (numberedPrevious?.cycleNumber ?? 0) + 1 : 1, previousProject: numberedPrevious?.file ?? null };
	}

	/** Builds the vault-relative Markdown path for a scheduled cycle. */
	getCyclePath(range: CycleDateRange, cycleNumber: number, legacyCalendarYear = false): string {
		const relative = renderCycleRelativePath(this.plugin.settings.cycleNameFormat, range.startDate, cycleNumber, legacyCalendarYear).replace(/\.md$/i, '');
		const folder = this.getCycleFolder();
		return normalizePath(`${folder ? `${folder}/` : ''}${relative}.md`);
	}

	/** Creates a cycle note, optionally runs Templater, and authoritatively stamps its project dates. */
	async createCycle(options: CreateCycleOptions = {}): Promise<TFile> {
		const inferred = this.inferNextCycle();
		const range = options.range ?? inferred.range;
		const cycleNumber = options.cycleNumber ?? inferred.cycleNumber;
		const path = this.getCyclePath(range, cycleNumber);
		const existing = this.app.vault.getAbstractFileByPath(path);
		if (existing instanceof TFile) return existing;

		await this.ensureParentFolders(path);
		const templateContent = await this.readTemplateForTemplater();
		const file = await this.app.vault.create(path, templateContent);
		if (templateContent) await this.runTemplater(file);

		// Cycle dates are stamped after template expansion so a template cannot silently override the schedule.
		await this.writeCycleDates(file, range);
		await this.openCycleNote(file, options.openIn ?? 'same-tab');
		return file;
	}

	/** Writes the configured project date properties without changing other frontmatter. */
	private async writeCycleDates(file: TFile, range: CycleDateRange): Promise<void> {
		await this.app.fileManager.processFrontMatter(file, (frontmatter) => {
			const properties = frontmatter as Record<string, unknown>;
			properties[this.plugin.settings.projectStartProperty] = range.startDate;
			properties[this.plugin.settings.projectEndProperty] = range.endDate;
		});
	}

	/** Opens a cycle note using the caller's chosen tab behavior. */
	async openCycleNote(file: TFile, mode: CycleNoteOpenMode): Promise<void> {
		// Rollover can create a note without interrupting the current workspace.
		if (mode === 'none') return;
		await this.app.workspace.getLeaf(mode === 'same-tab' ? false : 'tab').openFile(file);
	}

	/** Creates every missing directory segment for a prospective cycle note. */
	private async ensureParentFolders(path: string): Promise<void> {
		const segments = path.split('/').slice(0, -1);
		for (let index = 1; index <= segments.length; index += 1) {
			const folder = segments.slice(0, index).join('/');
			if (!this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder);
		}
	}

	/** Reads the configured template only when Templater can actually process it. */
	private async readTemplateForTemplater(): Promise<string> {
		const path = normalizePath(this.plugin.settings.cycleProjectTemplate.trim());
		if (!path || !this.getTemplater()) return '';
		const file = this.app.vault.getAbstractFileByPath(path.endsWith('.md') ? path : `${path}.md`);
		return file instanceof TFile ? this.app.vault.read(file) : '';
	}

	/** Applies Templater's guarded cross-plugin file processor when installed. */
	private async runTemplater(file: TFile): Promise<void> {
		await this.getTemplater()?.templater?.overwrite_file_commands(file);
	}

	/** Resolves Templater without making it a required dependency. */
	private getTemplater(): TemplaterPluginShape | null {
		const plugins = (this.app as App & { plugins?: { getPlugin(id: string): unknown } }).plugins;
		const candidate = plugins?.getPlugin('templater-obsidian');
		if (!candidate || typeof candidate !== 'object') return null;
		const templater = (candidate as TemplaterPluginShape).templater;
		return typeof templater?.overwrite_file_commands === 'function' ? candidate : null;
	}
}
