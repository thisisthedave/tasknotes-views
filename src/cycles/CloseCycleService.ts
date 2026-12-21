import { App, getFrontMatterInfo, moment, parseYaml, TFile } from 'obsidian';
import type TaskNotesViewsPlugin from '../main';
import { CycleProjectService } from './CycleProjectService';
import { CycleRolloverService, RolloverPlan } from './CycleRolloverService';
import { CycleSnapshotService } from './CycleSnapshotService';
import { CycleDateRange, getCycleDateRange } from './CycleSchedule';
import { getCycleNumber } from './CycleNaming';
import { isTaskNotesProject } from '../tasknotes/TaskNotesProjectDetector';

export interface CloseCycleInput {
	source?: string;
	destination?: string;
	preview?: boolean;
}

export interface CloseCycleResult extends RolloverPlan {
	status: 'completed' | 'already-completed' | 'preview' | 'validation-failed' | 'partial' | 'conflict';
	source: string | null;
	destination: string | null;
	closed: boolean;
	rolloverComplete: boolean;
	snapshot: string | null;
	moved: string[];
	pending: string[];
	failed: { path: string; reason: string }[];
}

interface CloseRecord {
	destination: string;
	eligible: string[];
	moved: string[];
	excluded: RolloverPlan['excluded'];
	complete: boolean;
}

/** Reads persisted state directly because Obsidian's metadata cache can lag a completed write. */
async function readProperties(app: App, file: TFile): Promise<Record<string, unknown>> {
	const info = getFrontMatterInfo(await app.vault.read(file));
	return info.exists ? (parseYaml(info.frontmatter) as Record<string, unknown> ?? {}) : {};
}

/** Owns the close transaction, including durable retry state on the source cycle. */
export class CloseCycleService {
	private busy = false;
	constructor(
		private readonly plugin: TaskNotesViewsPlugin,
		private readonly projects: CycleProjectService,
		private readonly rollover: CycleRolloverService,
		private readonly snapshots: CycleSnapshotService,
	) {}

	/** Validates both targets, previews or persists the move plan, and resumes incomplete closes. */
	async run(input: CloseCycleInput, reason: 'manual-close' | 'automatic-rollover' = 'manual-close'): Promise<CloseCycleResult> {
		const result: CloseCycleResult = {
			status: 'validation-failed', source: input.source ?? null, destination: input.destination ?? null,
			closed: false, rolloverComplete: false, snapshot: null, eligible: [], excluded: [], moved: [], pending: [], failed: [],
		};
		if (this.busy) {
			result.status = 'conflict';
			result.failed.push({ path: result.source ?? '', reason: 'close-in-progress' });
			return result;
		}
		this.busy = true;
		let source: TFile | null = null;
		let record: CloseRecord | undefined;
		try {
			const app = this.plugin.app;
			const today = moment().format('YYYY-MM-DD');
			const settings = this.plugin.settings;
			const current = getCycleDateRange(today, settings.cycleStartDay, settings.cycleDurationWeeks);
			const inferredCurrent = input.destination === undefined || input.source === undefined ? this.inferCycle(today, current) : null;
			const currentStart = (inferredCurrent && this.projects.getStoredCycleRange(inferredCurrent)?.startDate) || current.startDate;
			const previousDay = moment(currentStart, 'YYYY-MM-DD').subtract(1, 'day').format('YYYY-MM-DD');
			const previous = getCycleDateRange(previousDay, settings.cycleStartDay, settings.cycleDurationWeeks);
			source = this.resolve(input.source, () => this.inferCycle(previousDay, previous));
			const destination = this.resolve(input.destination, () => inferredCurrent);
			result.source = source?.path ?? result.source;
			result.destination = destination?.path ?? result.destination;
			if (!source || !destination || source.path === destination.path) throw new Error('invalid-cycle-paths');
			const properties = await readProperties(app, source);
			const destinationProperties = await readProperties(app, destination);
			const sourceRange = this.readRange(properties);
			const destinationRange = this.readRange(destinationProperties);
			if (!sourceRange || !destinationRange || sourceRange.startDate > sourceRange.endDate ||
				destinationRange.startDate > destinationRange.endDate || sourceRange.endDate >= destinationRange.startDate ||
				![sourceRange.startDate, sourceRange.endDate, destinationRange.startDate, destinationRange.endDate]
					.every(date => Boolean(moment(date, 'YYYY-MM-DD', true).isValid()))) throw new Error('invalid-cycle-order');
			result.closed = properties.cycleStatus === 'closed';
			result.snapshot = typeof properties.cycleSnapshot === 'string' ? properties.cycleSnapshot.replace(/^\[\[/, '').replace(/\]\]$/, '') + '.md' : null;
			if (!this.isEligible(source, sourceRange) || !this.isEligible(destination, destinationRange)) throw new Error('ineligible-cycle-note');
			const plan = await this.rollover.plan(source, destination);
			result.eligible = plan.eligible;
			result.excluded = plan.excluded;
			result.pending = plan.eligible;
			const stored = properties.cycleRollover;
			if (stored !== undefined) {
				if (!this.validRecord(stored) || stored.destination !== destination.path) {
					result.status = 'conflict';
					throw new Error('rollover-record-conflict');
				}
				record = stored;
			} else if (result.closed) {
				result.status = 'conflict';
				throw new Error('closed-without-rollover-record');
			}
			result.eligible = record?.eligible ?? plan.eligible;
			result.excluded = record?.excluded ?? plan.excluded;
			result.moved = record?.moved ?? [];
			result.pending = result.eligible.filter(path => !result.moved.includes(path) && !result.excluded.some(item => item.path === path));
			if (record?.complete) {
				if (!result.closed || result.pending.length || plan.eligible.length) {
					result.status = 'conflict';
					result.pending = [...new Set([...result.pending, ...plan.eligible])];
					throw new Error('completed-rollover-state-changed');
				}
				result.rolloverComplete = true;
				result.status = 'already-completed';
				return result;
			}
			if (destinationProperties.cycleStatus === 'closed') {
				result.status = 'conflict';
				throw new Error('destination-already-closed');
			}
			if (input.preview) {
				result.status = 'preview';
				return result;
			}
			// Persist intent before closing or moving any task. A retry can recover after either write.
			const resuming = record !== undefined;
			record ??= { destination: destination.path, eligible: plan.eligible, moved: [], excluded: plan.excluded, complete: false };
			result.status = 'partial';
			await this.save(source, record);
			if (!result.closed) {
				const snapshot = await this.snapshots.closeCycle(source, reason, resuming);
				result.closed = true;
				result.snapshot = snapshot ? snapshot.path : null;
			}
			for (const path of result.pending) {
				try {
					const state = await this.rollover.move(path, source, destination);
					if (state === 'moved') record.moved.push(path);
					else record.excluded.push({ path, reason: state });
					await this.save(source, record);
				} catch (error) {
					result.failed.push({ path, reason: String(error) });
					if (String(error).includes('task-membership-changed')) result.status = 'conflict';
				}
			}
			result.moved = record.moved;
			result.excluded = record.excluded;
			result.pending = result.eligible.filter(path => !result.moved.includes(path) && !result.excluded.some(item => item.path === path));
			const remaining = await this.rollover.plan(source, destination);
			result.pending = [...new Set([...result.pending, ...remaining.eligible])];
			if (result.pending.length || result.failed.length) {
				if (remaining.eligible.some(path => !result.eligible.includes(path))) {
					result.status = 'conflict';
					result.failed.push({ path: source.path, reason: 'new-eligible-tasks-after-close' });
				}
				return result;
			}
			record.complete = true;
			await this.save(source, record);
			result.rolloverComplete = true;
			result.status = 'completed';
		} catch (error) {
			result.failed.push({ path: source?.path ?? result.source ?? '', reason: String(error) });
			if (source && (result.status === 'partial' || result.status === 'conflict')) {
				try {
					const properties = await readProperties(this.plugin.app, source);
					result.closed = properties.cycleStatus === 'closed';
				} catch { /* Keep the last confirmed state. */ }
			}
		} finally {
			this.busy = false;
		}
		return result;
	}

	/** Prefers the configured date path and rejects ambiguous legacy overlaps. */
	private inferCycle(date: string, range: CycleDateRange): TFile | null {
		const file = this.projects.findCycleNoteForDate(date, range);
		if (!file) return null;
		const stored = this.projects.getStoredCycleRange(file);
		if (!stored || date < stored.startDate || date > stored.endDate) return null;
		const configured = !this.plugin.settings.cycleNameFormat.includes('{cycle}') &&
			file.path === this.projects.getCyclePath(range, 1);
		if (configured) return file;
		const matches = this.projects.listCycleFiles().filter(cycle => {
			const dates = this.projects.getStoredCycleRange(cycle);
			return dates && dates.startDate <= date && date <= dates.endDate;
		});
		return matches.length === 1 ? file : null;
	}

	/** Resolves exact paths, or names relative to the configured cycle folder. */
	private resolve(path: string | undefined, infer: () => TFile | null): TFile | null {
		const app = this.plugin.app;
		const exact = path === undefined ? infer() : app.vault.getAbstractFileByPath(path);
		const matches = path && !path.includes('/') ? this.projects.listCycleFiles().filter(cycle => cycle.path.split('/').at(-1) === path) : [];
		const file = exact ?? (matches.length === 1 ? matches[0] : null);
		if (!(file instanceof TFile) || !file.path.endsWith('.md')) return null;
		return file;
	}

	/** Reads the configured date properties from current disk contents, including newly created cycles. */
	private readRange(properties: Record<string, unknown>): CycleDateRange | null {
		const settings = this.plugin.settings;
		const startDate = properties[settings.projectStartProperty];
		const endDate = properties[settings.projectEndProperty];
		return typeof startDate === 'string' && typeof endDate === 'string' ? { startDate, endDate } : null;
	}

	/** Accepts the existing picker candidates, including a newly created configured path. */
	private isEligible(file: TFile, range: CycleDateRange): boolean {
		return this.projects.listCycleFiles().some(cycle => cycle.path === file.path) ||
			file.path === this.projects.getCyclePath(range, getCycleNumber(file.path) ?? 1) ||
			isTaskNotesProject(this.plugin.app, file);
	}

	/** Rejects malformed persisted state instead of guessing what a previous call did. */
	private validRecord(value: unknown): value is CloseRecord {
		if (!value || typeof value !== 'object') return false;
		const record = value as Partial<CloseRecord>;
		return typeof record.destination === 'string' && typeof record.complete === 'boolean' &&
			Array.isArray(record.eligible) && record.eligible.every(path => typeof path === 'string') &&
			Array.isArray(record.moved) && record.moved.every(path => typeof path === 'string') &&
			Array.isArray(record.excluded) && record.excluded.every(item => item && typeof item.path === 'string' && typeof item.reason === 'string');
	}

	/** Saves the retry journal without modifying other cycle properties. */
	private async save(source: TFile, record: CloseRecord): Promise<void> {
		await this.plugin.app.fileManager.processFrontMatter(source, frontmatter => {
			(frontmatter as Record<string, unknown>).cycleRollover = record;
		});
	}
}
