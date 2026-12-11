import { App, moment as obsidianMoment, Notice, TFile } from 'obsidian';
import type Moment from 'moment';
import type { Translate } from '../i18n';
import type TaskNotesViewsPlugin from '../main';
import { getWritableTaskNotesApi, TaskNotesTask } from '../tasknotes/TaskNotesApi';
import { confirmTaskCycleAssignment, getAssignedProjectLinks, planTaskCycleAssignment, promptForAssignment } from './CycleAssignment';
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
		if (!await promptForAssignment(app, t, t('cycles.assignment.convertTitle'), t('cycles.assignment.convert'),
			t('cycles.assignment.convertDescription', { note: file.basename }), undefined, signal)) return;
		if (!await convertCurrentNote(app, file, signal)) return;
		task = await api.tasks.get(file.path);
		if (!task) return;
	}
	const today = moment().format('YYYY-MM-DD');
	const storedDate = basis === 'current' ? today : task[basis]?.slice(0, 10);
	const needsDate = basis !== 'current' && !moment(storedDate ?? '', 'YYYY-MM-DD', true).isValid();
	const date = needsDate
		? await promptForAssignment(app, t, t(basis === 'due' ? 'cycles.assignment.pickDue' : 'cycles.assignment.pickScheduled'),
			t('cycles.assignment.assign'), undefined, today, signal)
		: storedDate;
	if (!date || signal.aborted) return;
	const plan = planTaskCycleAssignment(app, projects, task, date);
	const { destination } = plan;
	const initialLinks = task.projects ?? [];
	if (!await confirmTaskCycleAssignment(app, t, task, plan, signal) || signal.aborted) return;
	const current = await api.tasks.get(file.path);
	if (!current || JSON.stringify(current.projects ?? []) !== JSON.stringify(initialLinks) || (basis !== 'current' && current[basis] !== task[basis])) {
		new Notice(t('cycles.assignment.taskChanged'));
		return;
	}
	const cycle = destination.file ?? await projects.createCycle({ ...destination, openIn: 'none' });
	const links = getAssignedProjectLinks(plan, cycle);
	// Use one TaskNotes update so cancelling any prompt leaves both the picked date and assignment untouched.
	const patch: Partial<TaskNotesTask> = {};
	if (needsDate) patch[basis] = date;
	if (links.length !== initialLinks.length || links.some((link, index) => link !== initialLinks[index])) patch.projects = links;
	if (Object.keys(patch).length) await api.tasks.update(file.path, patch);
	new Notice(t('cycles.assignment.assigned', { cycle: cycle.basename }));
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
