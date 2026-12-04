import { TFile, type App } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import { RecurringCycleRolloverService } from '../src/cycles/RecurringCycleRolloverService';
import { DEFAULT_SETTINGS } from '../src/settings';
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

/** Builds an overdue completion event and a vault that records snapshot creation and task updates. */
function setupCompletion(recurrence: string, nextScheduled: string) {
	const current = Object.assign(new TFile(), { path: 'Cycles/2026-Week-49.md' });
	const destination = Object.assign(new TFile(), { path: 'Cycles/2026-Week-50.md' });
	const dates = new Map([
		[current, { scheduled: '2026-11-30', due: '2026-12-06' }],
		[destination, { scheduled: '2026-12-07', due: '2026-12-13' }],
	]);
	const before: TaskNotesTask = {
		path: 'Tasks/Recycling.md', title: 'Recycling', status: 'open', recurrence,
		scheduled: '2026-11-23', projects: ['[[Cycles/2026-Week-49]]', '[[Home]]'], timeEstimate: 15,
	};
	const after = { ...before, complete_instances: ['2026-11-23'], scheduled: nextScheduled };
	const create = vi.fn((path: string, _content: string) => Object.assign(new TFile(), { path }));
	const update = vi.fn();
	const api = {
		apiVersion: 1, hasCapability: () => true,
		catalog: { statuses: () => [] },
		query: { tasks: () => Promise.resolve({ tasks: [after] }) },
		tasks: { list: () => Promise.resolve([after]), update },
	};
	const app = {
		vault: {
			create, getMarkdownFiles: () => [...dates.keys()], getAbstractFileByPath: () => null, getFolderByPath: () => ({}),
		},
		metadataCache: {
			getFileCache: (file: TFile) => ({ frontmatter: dates.get(file) }),
			getFirstLinkpathDest: (path: string) => [...dates.keys()].find((file) => file.path === `${path}.md`),
		},
		fileManager: { processFrontMatter: vi.fn() },
		plugins: { getPlugin: () => ({ api }) },
	} as unknown as App;
	const plugin = {
		settings: { ...DEFAULT_SETTINGS, cycleProjectFolder: 'Cycles', cycleDurationWeeks: 1, estimateCapacityFromVelocity: false },
		i18n: { translate: (key: string) => key },
	} as unknown as ConstructorParameters<typeof RecurringCycleRolloverService>[1];
	return { service: new RecurringCycleRolloverService(app, plugin), before, after, create, update };
}

describe('recurring cycle rollover', () => {
	it('snapshots the overdue occurrence in its assigned cycle before moving to the next recurrence', async () => {
		const { service, before, after, create, update } = setupCompletion('DTSTART:20261123;FREQ=WEEKLY;INTERVAL=2', '2026-12-07');
		await service.handleCompletion({ timestamp: '2026-12-02T12:00:00Z', before, after });
		expect(create).toHaveBeenCalledWith('Cycle snapshots/2026-Week-49 snapshot.md', expect.stringContaining(
			'"occurrenceDate":"2026-11-23","completedDate":"2026-12-02"',
		));
		expect(update).toHaveBeenCalledWith('Tasks/Recycling.md', { projects: ['[[Cycles/2026-Week-50]]', '[[Home]]'] });
		expect(create.mock.invocationCallOrder[0]).toBeLessThan(update.mock.invocationCallOrder[0] ?? 0);
	});

	it('does not roll over an overdue completion if the next recurrence is still in the current cycle', async () => {
		const { service, before, after, create, update } = setupCompletion('DTSTART:20261123;FREQ=WEEKLY', '2026-11-30');
		await service.handleCompletion({ timestamp: '2026-11-30T12:00:00Z', before, after });
		expect(create).not.toHaveBeenCalled();
		expect(update).not.toHaveBeenCalled();
	});
});
