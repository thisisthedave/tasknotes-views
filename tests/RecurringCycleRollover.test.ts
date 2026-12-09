import { TFile, type App } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import { RecurringCycleRolloverService } from '../src/cycles/RecurringCycleRolloverService';
import { DEFAULT_SETTINGS, type CycleNoteOpenMode } from '../src/settings';
import type { TaskNotesTask } from '../src/tasknotes/TaskNotesApi';

vi.mock('obsidian', async (importOriginal) => {
	const actual = await importOriginal<typeof import('obsidian')>();

	/** Drives the real modal lifecycle and captures the rollover action. */
	class Modal {
		onOpen!: () => void;
		onClose!: () => void;
		contentEl = { createEl: vi.fn(), empty: vi.fn(), rollover: () => {} };
		setTitle = vi.fn();

		/** Chooses rollover after the modal registers its buttons. */
		open(): void {
			this.onOpen();
			this.contentEl.rollover();
		}

		/** Resolves the modal's decision through its close handler. */
		close(): void { this.onClose(); }
	}

	/** Captures the primary button callback without rendering an Obsidian settings control. */
	class Setting {
		constructor(private readonly content: Modal['contentEl']) {}

		/** Supplies the button component methods used by the rollover modal. */
		addButton(configure: (button: { setButtonText: () => object; onClick: (action: () => void) => void; setCta: () => object }) => void): this {
			let isPrimary = false;
			const button = {
				setButtonText: () => button,
				setCta: () => { isPrimary = true; return button; },
				onClick: (action: () => void) => { if (isPrimary) this.content.rollover = action; },
			};
			configure(button);
			return this;
		}
	}

	/** Supplies the base class required when loading default settings. */
	class PluginSettingTab {}

	return { ...actual, Modal, Setting, PluginSettingTab, stringifyYaml: JSON.stringify };
});

/** Builds a completion event and a vault that records cycle and task changes. */
function setupCompletion(recurrence: string, nextScheduled: string, options: {
	yearBoundary?: boolean;
	occurrenceDate?: string;
	projects?: string[];
	prompts?: boolean;
	openIn?: CycleNoteOpenMode;
} = {}) {
	const { yearBoundary = false } = options;
	const current = Object.assign(new TFile(), { path: yearBoundary ? 'Cycles/2026-Week-50.md' : 'Cycles/2026-Week-49.md' });
	const destination = Object.assign(new TFile(), { path: yearBoundary ? 'Cycles/2026-Week-01.md' : 'Cycles/2026-Week-50.md' });
	const dates = new Map([
		[current, yearBoundary ? { scheduled: '2026-12-07', due: '2026-12-13' } : { scheduled: '2026-11-30', due: '2026-12-06' }],
		[destination, yearBoundary ? { scheduled: '2026-12-28', due: '2027-01-03' } : { scheduled: '2026-12-07', due: '2026-12-13' }],
	]);
	const scheduled = options.occurrenceDate ?? (yearBoundary ? '2026-12-07' : '2026-11-23');
	const before: TaskNotesTask = {
		path: 'Tasks/Recycling.md', title: 'Recycling', status: 'open', recurrence,
		scheduled, projects: options.projects ?? [`[[Cycles/${current.basename}]]`, '[[Home]]'], timeEstimate: 15,
	};
	const after = { ...before, complete_instances: [scheduled], scheduled: nextScheduled };
	const create = vi.fn((path: string, _content: string) => Object.assign(new TFile(), { path }));
	const update = vi.fn();
	const renameFile = vi.fn((file: TFile, path: string) => { file.path = path; });
	const openFile = vi.fn();
	const getLeaf = vi.fn(() => ({ openFile }));
	const api = {
		apiVersion: 1, hasCapability: () => true,
		catalog: { statuses: () => [] },
		query: { tasks: () => Promise.resolve({ tasks: [after] }) },
		tasks: { list: () => Promise.resolve([after]), update },
	};
	const app = {
		vault: {
			create, getMarkdownFiles: () => [...dates.keys()],
			getAbstractFileByPath: (path: string) => [...dates.keys()].find((file) => file.path === path) ?? (path === 'Cycles' ? {} : null),
			getFolderByPath: () => ({}),
		},
		metadataCache: {
			getFileCache: (file: TFile) => ({ frontmatter: dates.get(file) }),
			getFirstLinkpathDest: (path: string) => [...dates.keys()].find((file) => file.path === `${path}.md`),
		},
		fileManager: { processFrontMatter: vi.fn(), renameFile },
		workspace: { getLeaf },
		plugins: { getPlugin: () => ({ api }) },
	} as unknown as App;
	const translate = vi.fn((key: string) => key);
	const plugin = {
		settings: {
			...DEFAULT_SETTINGS, cycleNameFormat: 'YYYY-[Week]-ww', cycleProjectFolder: 'Cycles', cycleDurationWeeks: 1,
			recurringTaskRollover: options.prompts ?? true, openCycleAfterRollover: options.openIn ?? DEFAULT_SETTINGS.openCycleAfterRollover,
		},
		i18n: { translate },
	} as unknown as ConstructorParameters<typeof RecurringCycleRolloverService>[1];
	return { service: new RecurringCycleRolloverService(app, plugin), before, after, create, update, renameFile, destination, translate, getLeaf, openFile };
}

describe('recurring cycle rollover', () => {
	it('previews and repairs an existing legacy week-year destination', async () => {
		const { service, before, after, create, update, renameFile, destination, translate } =
			setupCompletion('DTSTART:20261207;FREQ=DAILY;INTERVAL=25', '2027-01-01', { yearBoundary: true });
		await service.handleCompletion({ timestamp: '2026-12-09T12:00:00Z', before, after });
		expect(translate).toHaveBeenCalledWith('cycles.recurringRollover.renamesCycle', { cycleName: '2026-Week-01' });
		expect(translate).toHaveBeenCalledWith('cycles.recurringRollover.destination', {
			cycleName: '2027-Week-01', creation: 'cycles.recurringRollover.renamesCycle',
		});
		expect(renameFile).toHaveBeenCalledWith(destination, 'Cycles/2027-Week-01.md');
		expect(create).toHaveBeenCalledTimes(1);
		expect(update).toHaveBeenCalledWith('Tasks/Recycling.md', { projects: ['[[Cycles/2027-Week-01]]', '[[Home]]'] });
	});

	it('snapshots the overdue occurrence in its assigned cycle before moving to the next recurrence', async () => {
		const { service, before, after, create, update, getLeaf } = setupCompletion('DTSTART:20261123;FREQ=WEEKLY;INTERVAL=2', '2026-12-07');
		await service.handleCompletion({ timestamp: '2026-12-02T12:00:00Z', before, after });
		expect(create).toHaveBeenCalledWith('Cycle snapshots/2026-Week-49 snapshot.md', expect.stringContaining(
			'"occurrenceDate":"2026-11-23","completedDate":"2026-12-02"',
		));
		expect(update).toHaveBeenCalledWith('Tasks/Recycling.md', { projects: ['[[Cycles/2026-Week-50]]', '[[Home]]'] });
		expect(create.mock.invocationCallOrder[0]).toBeLessThan(update.mock.invocationCallOrder[0] ?? 0);
		expect(getLeaf).not.toHaveBeenCalled();
	});

	it('credits a completion even when the next occurrence is already in the assigned cycle', async () => {
		const { service, before, after, create, update, translate } = setupCompletion('DTSTART:20261123;FREQ=WEEKLY', '2026-11-30');
		await service.handleCompletion({ timestamp: '2026-11-30T12:00:00Z', before, after });
		expect(create).toHaveBeenCalledTimes(1);
		expect(translate).not.toHaveBeenCalled();
		expect(update).not.toHaveBeenCalled();
	});

	it.each([
		{ label: 'the default new tab', openIn: undefined, leaf: 'tab' },
		{ label: 'the same tab', openIn: 'same-tab', leaf: false },
		{ label: 'no tab', openIn: 'none', leaf: null },
	] as const)('credits the early annual completion and rolls over with $label', async ({ openIn, leaf }) => {
		const { service, before, after, create, update, getLeaf, openFile } = setupCompletion('DTSTART:20261221;FREQ=YEARLY', '2027-12-21',
			{ yearBoundary: true, occurrenceDate: '2026-12-21', openIn });
		await service.handleCompletion({ timestamp: '2026-12-09T23:27:10Z', before, after });
		expect(create).toHaveBeenCalledWith('Cycle snapshots/2026-Week-50 snapshot.md', expect.stringContaining(
			'"occurrenceDate":"2026-12-21","completedDate":"2026-12-09"',
		));
		expect(create).toHaveBeenCalledWith('Cycles/2027-Week-52.md', '');
		expect(update).toHaveBeenCalledWith('Tasks/Recycling.md', { projects: ['[[Cycles/2027-Week-52]]', '[[Home]]'] });
		if (leaf === null) {
			expect(getLeaf).not.toHaveBeenCalled();
			expect(openFile).not.toHaveBeenCalled();
		} else {
			expect(getLeaf).toHaveBeenCalledExactlyOnceWith(leaf);
			expect(openFile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ path: 'Cycles/2027-Week-52.md' }));
		}
	});

	it('credits the actual cycle when the task is assigned elsewhere and prompts are disabled', async () => {
		const { service, before, after, create, update, translate } = setupCompletion('DTSTART:20261123;FREQ=WEEKLY;INTERVAL=2', '2026-12-07',
			{ projects: ['[[Cycles/2026-Week-50]]', '[[Home]]'], prompts: false });
		await service.handleCompletion({ timestamp: '2026-12-02T12:00:00Z', before, after });
		expect(create).toHaveBeenCalledWith('Cycle snapshots/2026-Week-49 snapshot.md', expect.any(String));
		expect(translate).not.toHaveBeenCalled();
		expect(update).not.toHaveBeenCalled();
	});
});
