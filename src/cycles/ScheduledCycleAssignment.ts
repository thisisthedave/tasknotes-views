import { moment as obsidianMoment, Notice, TFile } from 'obsidian';
import type Moment from 'moment';
import type TaskNotesViewsPlugin from '../main';
import type { ScheduledCycleAssignmentMode } from '../settings';
import { getWritableTaskNotesApi, TaskNotesEventPayload } from '../tasknotes/TaskNotesApi';
import { confirmTaskCycleAssignment, getAssignedProjectLinks, planTaskCycleAssignment } from './CycleAssignment';
import { CycleProjectService } from './CycleProjectService';

const moment: typeof Moment = obsidianMoment;
type AssignmentTrigger = 'task.created' | 'task.scheduled.changed';

/** Subscribes to TaskNotes task saves and serializes automatic assignments so prompts and cycle creation cannot overlap. */
export function registerScheduledCycleAssignment(plugin: TaskNotesViewsPlugin): void {
	const controller = new AbortController();
	const { signal } = controller;
	const t = plugin.i18n.translate.bind(plugin.i18n);
	const projects = new CycleProjectService(plugin.app, plugin);
	const newNotes = new WeakSet<TFile>();
	let pending = Promise.resolve();
	plugin.register(() => controller.abort());

	/** Starts listening after the vault's initial file discovery has finished. */
	plugin.app.workspace.onLayoutReady(() => {
		if (signal.aborted) return;
		const api = getWritableTaskNotesApi(plugin.app);
		if (!api?.events) return;
		plugin.registerEvent(plugin.app.vault.on('create', (file) => {
			if (file instanceof TFile && file.extension === 'md') newNotes.add(file);
		}));
		for (const event of ['task.created', 'task.scheduled.changed'] as const) {
			plugin.registerEvent(api.events.on(event, (payload) => {
				if (event === 'task.created') {
					const task = payload.after ?? payload.task;
					const file = task && plugin.app.vault.getAbstractFileByPath(task.path);
					// TaskNotes also reports metadata refreshes without a previous snapshot as creation events.
					if (!(file instanceof TFile) || !newNotes.delete(file)) return;
				}
				if (!shouldAssign(plugin.settings.scheduledCycleAssignment, event) || !getAssignmentDate(payload, event)) return;
				pending = pending.then(() => assignScheduledCycle(plugin, projects, payload, event, signal)).catch((error: unknown) => {
					if (signal.aborted) return;
					console.error('[TaskNotes Views] Could not auto-assign task to a cycle', error);
					new Notice(t('cycles.assignment.error'));
				});
			}));
		}
	});
}

/** Checks that the configured mode covers the saved task event. */
function shouldAssign(mode: ScheduledCycleAssignmentMode, trigger: AssignmentTrigger): boolean {
	return mode === 'on-schedule-change' || (mode === 'on-create' && trigger === 'task.created');
}

/** Extracts a valid scheduled calendar day from a one-time task save and ignores time-only edits. */
function getAssignmentDate(payload: TaskNotesEventPayload, trigger: AssignmentTrigger): string | undefined {
	const task = payload.after ?? payload.task;
	const date = task?.scheduled?.slice(0, 10);
	// Recurring series use their next occurrence and the separate rollover workflow.
	if (task?.recurrence || !date || !moment(date, 'YYYY-MM-DD', true).isValid()) return;
	if (trigger === 'task.scheduled.changed' && date === payload.before?.scheduled?.slice(0, 10)) return;
	return date;
}

/** Applies the scheduled cycle if the task and destination still match the assignment the user reviewed. */
async function assignScheduledCycle(plugin: TaskNotesViewsPlugin, projects: CycleProjectService, payload: TaskNotesEventPayload,
	trigger: AssignmentTrigger, signal: AbortSignal): Promise<void> {
	const saved = payload.after ?? payload.task;
	const date = getAssignmentDate(payload, trigger);
	const api = getWritableTaskNotesApi(plugin.app);
	if (!api || !saved || !date || signal.aborted || !shouldAssign(plugin.settings.scheduledCycleAssignment, trigger)) return;
	const { tasks } = api;
	const { path: taskPath } = saved;
	const task = await tasks.get(taskPath);
	if (!task || task.recurrence || task.scheduled?.slice(0, 10) !== date) return;
	const initialLinks = JSON.stringify(task.projects ?? []);
	const plan = planTaskCycleAssignment(plugin.app, projects, task, date);
	// Respect a cycle chosen during creation, and leave a task alone if its scheduled cycle is already assigned.
	if (plan.alreadyAssigned || (trigger === 'task.created' && plan.otherAssignments.length)) return;

	const { destination } = plan;
	const path = destination.file?.path ?? projects.getCyclePath(destination.range, destination.cycleNumber);
	if (!await confirmTaskCycleAssignment(plugin.app, plugin.i18n.translate.bind(plugin.i18n), task, plan, signal)) return;

	/** Checks for edits, deletion, or a settings change while an assignment was pending. */
	async function taskStillMatches(): Promise<boolean> {
		const current = await tasks.get(taskPath);
		return !signal.aborted && shouldAssign(plugin.settings.scheduledCycleAssignment, trigger) &&
			Boolean(current && !current.recurrence && current.scheduled?.slice(0, 10) === date &&
				JSON.stringify(current.projects ?? []) === initialLinks);
	}

	if (!await taskStillMatches()) return;
	const latest = projects.planAssignment(date);
	const latestPath = latest.file?.path ?? projects.getCyclePath(latest.range, latest.cycleNumber);
	if (latestPath !== path || latest.range.startDate !== destination.range.startDate || latest.range.endDate !== destination.range.endDate ||
		(destination.file && latest.file !== destination.file)) return;
	const cycle = latest.file ?? await projects.createCycle({ ...latest, openIn: 'none' });
	if (!latest.file && !await taskStillMatches()) return;
	await tasks.update(taskPath, { projects: getAssignedProjectLinks(plan, cycle) });
}
