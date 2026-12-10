import { App, Modal, moment as obsidianMoment, Notice, Setting, TFile } from 'obsidian';
import type Moment from 'moment';
import type { Translate } from '../i18n';
import type TaskNotesViewsPlugin from '../main';
import { getWritableTaskNotesApi, TaskNotesTask } from '../tasknotes/TaskNotesApi';
import { CycleProjectService } from './CycleProjectService';

const moment: typeof Moment = obsidianMoment;
type AssignmentDate = 'current' | 'scheduled' | 'due';

/** Registers cycle assignment commands that use the active Markdown note as their target. */
export function registerCycleAssignmentCommands(plugin: TaskNotesViewsPlugin, projects: CycleProjectService): void {
	const t = plugin.i18n.translate.bind(plugin.i18n);
	const lifetime = new AbortController();
	const pending = new Set<TFile>();
	plugin.register(() => lifetime.abort());
	const commands = [
		{ id: 'add-task-to-current-cycle', name: 'cycles.assignment.current', date: 'current' },
		{ id: 'add-task-to-scheduled-cycle', name: 'cycles.assignment.scheduled', date: 'scheduled' },
		{ id: 'add-task-to-due-cycle', name: 'cycles.assignment.due', date: 'due' },
	] as const;
	for (const { id, name, date } of commands) {
		plugin.addCommand({
			id,
			name: t(name),
			checkCallback: (checking) => {
				const file = plugin.app.workspace.getActiveFile();
				if (file?.extension !== 'md' || pending.has(file)) return false;
				if (!checking) {
					pending.add(file);
					void assignTaskToCycle(plugin.app, projects, file, date, t, lifetime.signal)
						.catch((error: unknown) => {
							console.error('[TaskNotes Views] Could not assign task to cycle', error);
							new Notice(t('cycles.assignment.error'));
						})
						.finally(() => pending.delete(file));
				}
				return true;
			},
		});
	}
}

/** Resolves a target task and applies its requested date and cycle membership together. */
async function assignTaskToCycle(app: App, projects: CycleProjectService, file: TFile, basis: AssignmentDate, t: Translate, signal: AbortSignal): Promise<void> {
	const api = getWritableTaskNotesApi(app);
	if (!api || typeof api.tasks.get !== 'function') {
		new Notice(t('cycles.assignment.taskNotesRequired'));
		return;
	}
	let task = await api.tasks.get(file.path);
	if (!task) {
		if (!await prompt(app, t, t('cycles.assignment.convertTitle'), t('cycles.assignment.convert'), t('cycles.assignment.convertDescription', { note: file.basename }))) return;
		if (!await convertCurrentNote(app, file, signal)) return;
		task = await api.tasks.get(file.path);
		if (!task) return;
	}
	const today = moment().format('YYYY-MM-DD');
	const storedDate = basis === 'current' ? today : task[basis]?.slice(0, 10);
	const needsDate = basis !== 'current' && !moment(storedDate ?? '', 'YYYY-MM-DD', true).isValid();
	const date = needsDate
		? await prompt(app, t, t(basis === 'due' ? 'cycles.assignment.pickDue' : 'cycles.assignment.pickScheduled'), t('cycles.assignment.assign'), undefined, today)
		: storedDate;
	if (!date || signal.aborted) return;
	const destination = projects.planAssignment(date);
	const initialLinks = task.projects ?? [];
	const otherCycles = new Set(projects.listCycleFiles().filter((cycle) =>
		cycle.path !== destination.file?.path && projects.getStoredCycleRange(cycle)).map((cycle) => cycle.path));
	const assigned = initialLinks.map((link) => resolveProject(app, file.path, link));
	const otherAssignments = [...new Set(assigned.filter((cycle): cycle is TFile => Boolean(cycle && otherCycles.has(cycle.path))))];
	if (otherAssignments.length && !await prompt(app, t, t('cycles.assignment.changeTitle'), t('cycles.assignment.change'), t('cycles.assignment.changeDescription', {
		previous: otherAssignments.map((cycle) => cycle.basename).join(', '), next: destination.name,
	}))) return;
	if (!destination.file && !await prompt(app, t, t('cycles.createConfirm.title'), t('cycles.createConfirm.confirm'), t('cycles.assignment.createDescription', {
		cycle: destination.name, ...destination.range,
	}))) return;
	if (signal.aborted) return;
	const current = await api.tasks.get(file.path);
	if (!current || JSON.stringify(current.projects ?? []) !== JSON.stringify(initialLinks) || (basis !== 'current' && current[basis] !== task[basis])) {
		new Notice(t('cycles.assignment.taskChanged'));
		return;
	}
	const cycle = destination.file ?? await projects.createCycle({ ...destination, openIn: 'none' });
	const links = initialLinks.filter((_, index) => !otherCycles.has(assigned[index]?.path ?? ''));
	if (!assigned.some((project) => project?.path === cycle.path)) links.push(`[[${cycle.path.replace(/\.md$/i, '')}]]`);
	// Use one TaskNotes update so cancelling any prompt leaves both the picked date and assignment untouched.
	const patch: Partial<TaskNotesTask> = {};
	if (needsDate) patch[basis] = date;
	if (links.length !== initialLinks.length || links.some((link, index) => link !== initialLinks[index])) patch.projects = links;
	if (Object.keys(patch).length) await api.tasks.update(file.path, patch);
	new Notice(t('cycles.assignment.assigned', { cycle: cycle.basename }));
}

/** Resolves TaskNotes project wikilinks, including aliases and headings, in the task's context. */
function resolveProject(app: App, sourcePath: string, value: string): TFile | null {
	const path = value.replace(/^\[\[/, '').replace(/\]\]$/, '').split(/[|#]/, 1)[0]?.trim();
	return path ? app.metadataCache.getFirstLinkpathDest(path, sourcePath) : null;
}

/** Executes the core command and waits for its editor to close before the caller rechecks task identity. */
async function convertCurrentNote(app: App, file: TFile, signal: AbortSignal): Promise<boolean> {
	if (signal.aborted || app.workspace.getActiveFile() !== file) return false;
	const commands = (app as App & { commands?: { executeCommandById(id: string): boolean } }).commands;
	const document = activeDocument;
	const existing = new Set(Array.from(document.querySelectorAll('.modal.mod-tasknotes')));
	return new Promise((resolve, reject) => {
		let editor: Element | undefined;
		const observer = new MutationObserver(() => {
			if (editor) {
				if (!editor.isConnected) finish(true);
				return;
			}
			// The Obsidian command returns before TaskNotes opens its editor. Track just this new modal.
			editor = Array.from(document.querySelectorAll('.modal.mod-tasknotes')).find((element) => !existing.has(element));
			if (editor) document.defaultView?.clearTimeout(timeout);
		});
		const timeout = document.defaultView?.setTimeout(() => finish(false), 5000);
		/** Releases the observer when the editor is dismissed, fails to open, or the plugin unloads. */
		function finish(closed: boolean): void {
			document.defaultView?.clearTimeout(timeout);
			observer.disconnect();
			signal.removeEventListener('abort', abort);
			resolve(closed);
		}
		/** Cancels the conversion handoff on plugin unload. */
		function abort(): void { finish(false); }
		signal.addEventListener('abort', abort, { once: true });
		observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
		try {
			if (!commands?.executeCommandById('tasknotes:convert-current-note-to-task')) {
				throw new Error('TaskNotes conversion command is unavailable.');
			}
		} catch (error) {
			reject(error instanceof Error ? error : new Error(String(error)));
			finish(false);
		}
	});
}

/** Collects confirmation, or an explicit date when a date input is requested. */
function prompt(app: App, translate: Translate, title: string, confirm: string, description?: string, date?: string): Promise<string | null> {
	return new Promise((resolve) => new AssignmentPrompt(app, translate, title, confirm, resolve, description, date).open());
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
