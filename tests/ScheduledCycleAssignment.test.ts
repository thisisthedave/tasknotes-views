/* global setImmediate -- Let the Node test runner drain the assignment promise queue. */
import { TFile } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import { confirmTaskCycleAssignment } from '../src/cycles/CycleAssignment';
import { registerScheduledCycleAssignment } from '../src/cycles/ScheduledCycleAssignment';
import { DEFAULT_SETTINGS, type ScheduledCycleAssignmentMode } from '../src/settings';
import type { TaskNotesEventPayload, TaskNotesTask } from '../src/tasknotes/TaskNotesApi';

vi.mock('obsidian', async (importOriginal) => ({
	...await importOriginal<typeof import('obsidian')>(),
	Modal: class {},
	Notice: class {},
	PluginSettingTab: class {},
}));

vi.mock('../src/cycles/CycleAssignment', async (importOriginal) => ({
	...await importOriginal<typeof import('../src/cycles/CycleAssignment')>(),
	confirmTaskCycleAssignment: vi.fn(),
}));

/** Drives TaskNotes' saved-task events and records updates to a task and its cycle notes. */
function setup(mode: ScheduledCycleAssignmentMode = DEFAULT_SETTINGS.scheduledCycleAssignment) {
	const earlier = Object.assign(new TFile(), { path: 'Cycles/2026-Week-49.md' });
	const later = Object.assign(new TFile(), { path: 'Cycles/2026-Week-50.md' });
	const cycles = new Map<TFile, Record<string, string>>([
		[earlier, { scheduled: '2026-11-30', due: '2026-12-06' }],
		[later, { scheduled: '2026-12-07', due: '2026-12-13' }],
	]);
	const handlers = new Map<string, (payload: TaskNotesEventPayload) => void>();
	let current: TaskNotesTask = { path: 'Tasks/Plan.md', status: 'open', scheduled: '2026-12-01', projects: ['[[Planning]]'] };
	const taskFile = Object.assign(new TFile(), { path: current.path, extension: 'md' });
	let onCreate: (file: TFile) => void;
	const update = vi.fn((_path: string, patch: Partial<TaskNotesTask>) => Promise.resolve(current = { ...current, ...patch }));
	const create = vi.fn((path: string) => {
		const file = Object.assign(new TFile(), { path });
		cycles.set(file, {});
		return Promise.resolve(file);
	});
	const api = {
		apiVersion: 1, hasCapability: () => true,
		tasks: { get: () => Promise.resolve(current), update },
		events: { on: (name: string, handler: (payload: TaskNotesEventPayload) => void) => handlers.set(name, handler) },
	};
	const app = {
		vault: {
			getMarkdownFiles: () => [...cycles.keys()],
			getAbstractFileByPath: (path: string) => [taskFile, ...cycles.keys()].find((file) => file.path === path) ?? (path === 'Cycles' ? {} : null),
			on: (_event: string, handler: (file: TFile) => void) => { onCreate = handler; },
			create,
		},
		workspace: { onLayoutReady: (handler: () => void) => handler() },
		fileManager: {
			processFrontMatter: (file: TFile, apply: (properties: Record<string, string>) => void) => apply(cycles.get(file) ?? {}),
		},
		metadataCache: {
			getFileCache: (file: TFile) => ({ frontmatter: cycles.get(file) }),
			getFirstLinkpathDest: (path: string) => [...cycles.keys()].find((file) => file.path === `${path}.md`) ?? null,
		},
		plugins: { getPlugin: () => ({ api }) },
	};
	const confirm = vi.mocked(confirmTaskCycleAssignment).mockReset().mockResolvedValue(true);
	registerScheduledCycleAssignment({
		app, settings: {
			...DEFAULT_SETTINGS, scheduledCycleAssignment: mode, cycleProjectFolder: 'Cycles', cycleDurationWeeks: 1,
			cycleNameFormat: 'YYYY-[Week]-ww',
		},
		i18n: { translate: (key: string) => key },
		register: vi.fn(), registerEvent: vi.fn(),
	} as unknown as Parameters<typeof registerScheduledCycleAssignment>[0]);

	/** Saves and publishes an event, then lets the queued assignment settle. */
	async function save(event: string, patch: Partial<TaskNotesTask>, newNote = event === 'task.created'): Promise<void> {
		const before = current;
		current = { ...current, ...patch };
		if (newNote) onCreate(taskFile);
		handlers.get(event)?.({ before: event === 'task.created' ? undefined : before, after: current });
		await new Promise<void>((resolve) => { setImmediate(resolve); });
	}

	return { save, update, create, confirm, earlier, later };
}

describe('scheduled cycle assignment', () => {
	it('defaults to disabled for creation and scheduled-date edits', async () => {
		const { save, confirm, update } = setup();
		await save('task.created', {});
		await save('task.scheduled.changed', { scheduled: '2026-12-08' });
		expect(confirm).not.toHaveBeenCalled();
		expect(update).not.toHaveBeenCalled();
	});

	it('assigns on creation only in creation mode, preserving other projects', async () => {
		const { save, update } = setup('on-create');
		await save('task.created', {}, false);
		expect(update).not.toHaveBeenCalled();
		await save('task.created', {});
		expect(update).toHaveBeenCalledWith('Tasks/Plan.md', { projects: ['[[Planning]]', '[[Cycles/2026-Week-49]]'] });
		await save('task.scheduled.changed', { scheduled: '2026-12-08' });
		expect(update).toHaveBeenCalledTimes(1);
	});

	it('preserves a cycle explicitly chosen at creation and skips same-cycle and time-only edits', async () => {
		const { save, update, confirm } = setup('on-schedule-change');
		await save('task.created', { projects: ['[[Cycles/2026-Week-50|Later]]'] });
		await save('task.scheduled.changed', { scheduled: '2026-12-08' });
		await save('task.scheduled.changed', { scheduled: '2026-12-08T13:00:00' });
		await save('task.scheduled.changed', { scheduled: undefined });
		expect(confirm).not.toHaveBeenCalled();
		expect(update).not.toHaveBeenCalled();
	});

	it('requires approval for a move and preserves the task’s other projects', async () => {
		const { save, update, confirm, earlier, later } = setup('on-schedule-change');
		confirm.mockResolvedValueOnce(false);
		await save('task.created', { projects: ['[[Cycles/2026-Week-49#Notes|Earlier]]', '[[Planning]]'] });
		await save('task.scheduled.changed', { scheduled: '2026-12-08' });
		expect(confirm.mock.calls[0]?.[3]).toMatchObject({ otherAssignments: [earlier], destination: { file: later } });
		expect(update).not.toHaveBeenCalled();
		await save('task.scheduled.changed', { scheduled: '2026-12-09' });
		expect(update).toHaveBeenCalledWith('Tasks/Plan.md', { projects: ['[[Planning]]', '[[Cycles/2026-Week-50]]'] });
	});

	it('creates a missing cycle only after approval and skips recurring series', async () => {
		const { save, update, create, confirm } = setup('on-schedule-change');
		confirm.mockResolvedValueOnce(false);
		await save('task.created', { scheduled: '2026-12-15' });
		expect(confirm.mock.calls[0]?.[3].destination.file).toBeNull();
		expect(create).not.toHaveBeenCalled();
		await save('task.scheduled.changed', { scheduled: '2026-12-16' });
		expect(create).toHaveBeenCalledWith('Cycles/2026-Week-51.md', '');
		expect(update).toHaveBeenCalledWith('Tasks/Plan.md', { projects: ['[[Planning]]', '[[Cycles/2026-Week-51]]'] });
		await save('task.scheduled.changed', { scheduled: '2026-12-22', recurrence: 'FREQ=WEEKLY' });
		expect(confirm).toHaveBeenCalledTimes(2);
	});

	it('does not apply a confirmed move after the task is edited while the prompt is open', async () => {
		const { save, update, confirm } = setup('on-schedule-change');
		await save('task.created', { projects: ['[[Cycles/2026-Week-49]]'] });
		confirm.mockImplementationOnce(() => {
			void save('task.updated', { projects: ['[[Cycles/2026-Week-49]]', '[[New project]]'] });
			return Promise.resolve(true);
		});
		await save('task.scheduled.changed', { scheduled: '2026-12-08' });
		expect(confirm).toHaveBeenCalledTimes(1);
		expect(update).not.toHaveBeenCalled();
	});
});
