import { App, Modal, Setting, TFile } from 'obsidian';
import type { Translate } from '../i18n';
import type { TaskNotesTask } from '../tasknotes/TaskNotesApi';
import type { CycleDestination, CycleProjectService } from './CycleProjectService';

/** Describes the task links that a confirmed assignment can replace or retain. */
interface CycleAssignmentPlan {
	destination: CycleDestination;
	otherAssignments: TFile[];
	alreadyAssigned: boolean;
	remainingLinks: string[];
}

/** Resolves the scheduled cycle and the task's cycle links while preserving unrelated project links. */
export function planTaskCycleAssignment(app: App, projects: CycleProjectService, task: TaskNotesTask, date: string): CycleAssignmentPlan {
	const destination = projects.planAssignment(date);
	const cyclePaths = new Set(projects.listCycleFiles().filter((cycle) =>
		cycle.path !== destination.file?.path && projects.getStoredCycleRange(cycle)).map((cycle) => cycle.path));
	const initialLinks = task.projects ?? [];
	const linkedFiles = initialLinks.map((link) => resolveProject(app, task.path, link));
	return {
		destination,
		otherAssignments: [...new Set(linkedFiles.filter((file): file is TFile => Boolean(file && cyclePaths.has(file.path))))],
		alreadyAssigned: linkedFiles.some((file) => file !== null && file.path === destination.file?.path),
		remainingLinks: initialLinks.filter((_, index) => !cyclePaths.has(linkedFiles[index]?.path ?? '')),
	};
}

/** Returns the project links after assigning the task to the resolved cycle. */
export function getAssignedProjectLinks(plan: CycleAssignmentPlan, cycle: TFile): string[] {
	return plan.alreadyAssigned ? plan.remainingLinks : [...plan.remainingLinks, `[[${cycle.path.replace(/\.md$/i, '')}]]`];
}

/** Resolves TaskNotes project wikilinks, including aliases and headings, in the task's context. */
function resolveProject(app: App, sourcePath: string, value: string): TFile | null {
	const path = value.replace(/^\[\[/, '').replace(/\]\]$/, '').split(/[|#]/, 1)[0]?.trim();
	return path ? app.metadataCache.getFirstLinkpathDest(path, sourcePath) : null;
}

/** Requests consent for every cycle move and any creation required to complete the assignment. */
export async function confirmTaskCycleAssignment(app: App, t: Translate, task: TaskNotesTask,
	plan: CycleAssignmentPlan, signal: AbortSignal): Promise<boolean> {
	const { destination, otherAssignments } = plan;
	const taskName = task.title ?? task.path;
	if (otherAssignments.length && !await promptForAssignment(app, t, t('cycles.assignment.changeTitle'), t('cycles.assignment.change'),
		t('cycles.assignment.changeDescription', {
			task: taskName, previous: otherAssignments.map((cycle) => cycle.basename).join(', '), next: destination.name,
		}), undefined, signal)) return false;
	return Boolean(destination.file || await promptForAssignment(app, t, t('cycles.createConfirm.title'), t('cycles.createConfirm.confirm'),
		t('cycles.assignment.createDescription', { task: taskName, cycle: destination.name, ...destination.range }), undefined, signal));
}

/** Collects confirmation or an explicit date, and cancels if the plugin unloads. */
export function promptForAssignment(app: App, translate: Translate, title: string, confirm: string,
	description?: string, date?: string, signal?: AbortSignal): Promise<string | null> {
	if (signal?.aborted) return Promise.resolve(null);
	return new Promise((resolve) => {
		const modal = new AssignmentPrompt(app, translate, title, confirm, (value) => {
			signal?.removeEventListener('abort', dismiss);
			resolve(value);
		}, description, date);
		/** Closes the active prompt when the assignment lifecycle ends. */
		function dismiss(): void { modal.close(); }
		signal?.addEventListener('abort', dismiss, { once: true });
		modal.open();
	});
}

/** Presents a cancellable confirmation and optionally an Obsidian-styled native date field. */
class AssignmentPrompt extends Modal {
	private result: string | null = null;

	constructor(app: App, private readonly translate: Translate, private readonly title: string, private readonly confirm: string,
		private readonly resolve: (value: string | null) => void, private readonly description?: string, private readonly date?: string) { super(app); }

	/** Renders the prompt and permits submission only when a requested date is valid. */
	onOpen(): void {
		this.setTitle(this.title);
		if (this.description) this.contentEl.createEl('p', { text: this.description });
		const input = this.date ? this.contentEl.createEl('input', { attr: { type: 'date', 'aria-label': this.title } }) : null;
		if (input && this.date) input.value = this.date;
		new Setting(this.contentEl)
			.addButton((button) => button.setButtonText(this.translate('cycles.createConfirm.cancel')).onClick(() => this.close()))
			.addButton((button) => {
				input?.addEventListener('input', () => { button.setDisabled(!input.value || !input.validity.valid); });
				button.setButtonText(this.confirm).setCta().onClick(() => {
					if (input && (!input.value || !input.validity.valid)) return;
					this.result = input?.value ?? 'confirmed';
					this.close();
				});
			});
		input?.focus();
	}

	/** Resolves dismissals and Cancel without a choice. */
	onClose(): void {
		this.contentEl.empty();
		this.resolve(this.result);
	}
}
