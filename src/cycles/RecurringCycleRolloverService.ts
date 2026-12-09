import { generateRecurringInstances } from '@tasknotes/model/recurrence';
import { App, Modal, moment as obsidianMoment, Setting, TFile } from 'obsidian';
import type Moment from 'moment';
import type TaskNotesViewsPlugin from '../main';
import { getWritableTaskNotesApi, TaskNotesEventPayload, TaskNotesTask } from '../tasknotes/TaskNotesApi';
import { CycleDestination, CycleProjectService } from './CycleProjectService';
import { CycleDateRange, isDateInCycleRange } from './CycleSchedule';
import { CycleSnapshotService } from './CycleSnapshotService';

type RecurringCycleDecision = 'keep' | 'remove' | 'rollover';
const moment: typeof Moment = obsidianMoment;

/** Watches recurring completions and gives users control of the parent task after its final cycle occurrence. */
export class RecurringCycleRolloverService {
	private readonly projects: CycleProjectService;
	private readonly snapshots: CycleSnapshotService;

	constructor(private readonly app: App, private readonly plugin: TaskNotesViewsPlugin) {
		this.projects = new CycleProjectService(app, plugin);
		this.snapshots = new CycleSnapshotService(app, plugin);
	}

	/** Handles only newly completed recurring instances that finish a currently assigned cycle window. */
	async handleCompletion(payload: TaskNotesEventPayload): Promise<void> {
		if (!this.plugin.settings.recurringTaskRollover) return;
		const task = payload.after ?? payload.task;
		if (!task?.recurrence) return;
		const occurrenceDate = this.getNewCompletionDate(payload.before, task);
		if (!occurrenceDate) return;
		// TaskNotes records the recurrence identity in complete_instances and the action time in the event.
		const timestamp = payload.timestamp && moment(payload.timestamp, moment.ISO_8601, true);
		const completedDate = timestamp && timestamp.isValid() ? timestamp.format('YYYY-MM-DD') : occurrenceDate;
		const assigned = this.getAssignedCycles(task);
		const active = assigned.filter(({ range }) => occurrenceDate <= range.endDate && isDateInCycleRange(completedDate, range));
		const sourceCycles = active.length > 0 ? active : assigned.filter(({ range }) => isDateInCycleRange(occurrenceDate, range));
		for (const { cycle, range } of sourceCycles) {
			const overdue = occurrenceDate < range.startDate;
			const nextOccurrence = this.getNextOccurrence(task, occurrenceDate, overdue ? completedDate : occurrenceDate);
			if (!nextOccurrence || nextOccurrence <= range.endDate) continue;
			const destination = this.projects.getCycleDestinationForDate(nextOccurrence, cycle);
			const decision = await promptForRecurringCycleDecision(this.app, this.plugin, task, cycle, destination);
			if (decision === 'keep') continue;
			// Persist occurrence history before assignment changes so an active graph retains completed work.
			await this.snapshots.snapshotRecurringTaskRemoval(cycle, task, overdue ? { occurrenceDate, completedDate } : undefined);
			if (decision === 'remove') await this.removeFromCycle(task, cycle);
			else await this.moveToCycle(task, cycle, await this.projects.resolveCycleDestination(destination));
		}
	}

	/** Finds dated cycle projects linked from the completed parent. */
	private getAssignedCycles(task: TaskNotesTask): Array<{ cycle: TFile; range: CycleDateRange }> {
		return this.projects.listCycleFiles().flatMap((cycle) => {
			if (!this.referencesCycle(task, cycle)) return [];
			const frontmatter = this.app.metadataCache.getFileCache(cycle)?.frontmatter;
			const startDate = String(frontmatter?.[this.plugin.settings.projectStartProperty] ?? '');
			const endDate = String(frontmatter?.[this.plugin.settings.projectEndProperty] ?? '');
			return /^\d{4}-\d{2}-\d{2}$/.test(startDate) && /^\d{4}-\d{2}-\d{2}$/.test(endDate)
				? [{ cycle, range: { startDate, endDate } }] : [];
		});
	}

	/** Determines whether the event added a new instance completion, avoiding prompts after unrelated task edits. */
	private getNewCompletionDate(before: TaskNotesTask | undefined, after: TaskNotesTask): string | null {
		const previous = new Set(before?.complete_instances ?? []);
		return (after.complete_instances ?? []).find((date) => !previous.has(date)) ?? null;
	}

	/** Finds the next recurrence after the completed instance, starting no earlier than the search floor. */
	private getNextOccurrence(task: TaskNotesTask, occurrenceDate: string, earliestDate: string): string | null {
		const start = new Date(`${occurrenceDate}T00:00:00Z`);
		start.setUTCDate(start.getUTCDate() + 1);
		const searchStart = earliestDate > occurrenceDate ? new Date(`${earliestDate}T00:00:00Z`) : start;
		const end = new Date(searchStart);
		end.setUTCFullYear(end.getUTCFullYear() + 10);
		return generateRecurringInstances(task, searchStart, end)[0]?.toISOString().slice(0, 10) ?? null;
	}

	/** Removes one cycle link while preserving every unrelated project relationship. */
	private async removeFromCycle(task: TaskNotesTask, cycle: TFile): Promise<void> {
		const api = getWritableTaskNotesApi(this.app);
		if (!api) throw new Error('TaskNotes task-write support is unavailable.');
		await api.tasks.update(task.path, { projects: (task.projects ?? []).filter((project) => !this.referencesCycleLink(project, task.path, cycle)) });
	}

	/** Replaces one cycle link with the destination without duplicating existing relationships. */
	private async moveToCycle(task: TaskNotesTask, previous: TFile, next: TFile): Promise<void> {
		const api = getWritableTaskNotesApi(this.app);
		if (!api) throw new Error('TaskNotes task-write support is unavailable.');
		const nextLink = `[[${next.path.replace(/\.md$/i, '')}]]`;
		await api.tasks.update(task.path, { projects: [...new Set((task.projects ?? []).map((project) =>
			this.referencesCycleLink(project, task.path, previous) ? nextLink : project))] });
	}

	/** Resolves a task project link against a cycle file. */
	private referencesCycle(task: TaskNotesTask, cycle: TFile): boolean {
		return (task.projects ?? []).some((project) => this.referencesCycleLink(project, task.path, cycle));
	}

	/** Resolves aliases and headings before comparing a link to the exact cycle file. */
	private referencesCycleLink(link: string, sourcePath: string, cycle: TFile): boolean {
		const linkpath = link.replace(/^\[\[/, '').replace(/\]\]$/, '').split('|')[0]?.split('#')[0]?.trim();
		return Boolean(linkpath && this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath)?.path === cycle.path);
	}
}

/** Requests an explicit lifecycle decision and previews any creation or rename of the destination note. */
function promptForRecurringCycleDecision(app: App, plugin: TaskNotesViewsPlugin, task: TaskNotesTask, cycle: TFile, destination: CycleDestination): Promise<RecurringCycleDecision> {
	return new Promise((resolve) => new RecurringCycleRolloverModal(app, plugin, task, cycle, destination, resolve).open());
}

/** Presents keep, remove, and rollover choices after the final recurring occurrence in a cycle. */
class RecurringCycleRolloverModal extends Modal {
	private decision: RecurringCycleDecision | null = null;

	constructor(app: App, private readonly plugin: TaskNotesViewsPlugin, private readonly task: TaskNotesTask, private readonly cycle: TFile, private readonly destination: CycleDestination, private readonly resolve: (decision: RecurringCycleDecision) => void) { super(app); }

	/** Renders the explicit parent-task assignment choices. */
	onOpen(): void {
		const t = this.plugin.i18n.translate.bind(this.plugin.i18n);
		this.setTitle(t('cycles.recurringRollover.title'));
		this.contentEl.createEl('p', { text: t('cycles.recurringRollover.description', { taskName: this.task.title ?? this.task.path, cycleName: this.cycle.basename }) });
		const { file, name, renameTo } = this.destination;
		const creation = file && renameTo
			? t('cycles.recurringRollover.renamesCycle', { cycleName: file.basename })
			: t(file ? 'cycles.recurringRollover.existingCycle' : 'cycles.recurringRollover.createsCycle');
		this.contentEl.createEl('p', { text: t('cycles.recurringRollover.destination', { cycleName: name, creation }) });
		new Setting(this.contentEl)
			.addButton((button) => button.setButtonText(t('cycles.recurringRollover.keep')).onClick(() => this.choose('keep')))
			.addButton((button) => button.setButtonText(t('cycles.recurringRollover.remove')).onClick(() => this.choose('remove')))
			.addButton((button) => button.setButtonText(t('cycles.recurringRollover.rollover')).setCta().onClick(() => this.choose('rollover')));
	}

	/** Treats dismissal as keeping the current assignment. */
	onClose(): void { this.contentEl.empty(); this.resolve(this.decision ?? 'keep'); }

	/** Stores the selected lifecycle action before closing the modal. */
	private choose(decision: RecurringCycleDecision): void { this.decision = decision; this.close(); }
}
