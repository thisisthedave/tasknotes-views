import type { App } from 'obsidian';
import { TFile } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import { CycleRolloverService } from '../src/cycles/CycleRolloverService';

/** Builds a rollover fixture with a stale query row and a task whose file is deleted during update. */
function createRolloverFixture() {
	const previous = Object.assign(new TFile(), { path: 'Cycles/Previous.md' });
	const next = Object.assign(new TFile(), { path: 'Cycles/Next.md' });
	const live = Object.assign(new TFile(), { path: 'Tasks/Live.md' });
	const vanished = Object.assign(new TFile(), { path: 'Tasks/Vanished.md' });
	const archived = Object.assign(new TFile(), { path: 'Tasks/Archived.md' });
	const completed = Object.assign(new TFile(), { path: 'Tasks/Done.md' });
	const skipped = Object.assign(new TFile(), { path: 'Tasks/Skipped.md' });
	const files = new Map([previous, next, live, vanished, archived, completed, skipped].map((file) => [file.path, file]));
	const tasks = ['Tasks/Stale.md', live.path, vanished.path, archived.path, completed.path, skipped.path].map((path) => ({
		path, status: path === completed.path ? 'done' : path === skipped.path ? 'skipped' : 'open',
		archived: path === archived.path, projects: ['[[Cycles/Previous]]', '[[Other]]'],
	}));
	const update = vi.fn(async (path: string, patch: { projects: string[] }) => {
		if (path === vanished.path) {
			files.delete(path);
			throw new Error('Failed to update task: ENOENT: no such file or directory');
		}
		return Object.assign(tasks.find((task) => task.path === path)!, patch);
	});
	const api = {
		apiVersion: 1,
		hasCapability: () => true,
		query: { tasks: async () => ({ tasks }) },
		catalog: { statuses: () => [{ value: 'done', isCompleted: true }, { value: 'skipped', isCompleted: false, isSkipped: true }] },
		tasks: { update, get: async (path: string) => tasks.find(task => task.path === path) ?? null },
	};
	const app = {
		plugins: { getPlugin: () => ({ api }) },
		vault: { getAbstractFileByPath: (path: string) => files.get(path) ?? null },
		metadataCache: { getFirstLinkpathDest: (link: string) => files.get(link + '.md') ?? null },
	} as unknown as App;
	return { app, previous, next, update, tasks };
}

describe('CycleRolloverService', () => {
	it('continues past stale and concurrently deleted task files', async () => {
		const { app, previous, next, update } = createRolloverFixture();
		const service = new CycleRolloverService(app);
		const plan = await service.plan(previous, next);
		expect(plan.excluded).toEqual([
			{ path: 'Tasks/Stale.md', reason: 'missing' },
			{ path: 'Tasks/Archived.md', reason: 'archived' },
			{ path: 'Tasks/Done.md', reason: 'completed-or-skipped' },
			{ path: 'Tasks/Skipped.md', reason: 'completed-or-skipped' },
		]);
		await expect(service.move(plan.eligible[0]!, previous, next)).resolves.toBe('moved');
		await expect(service.move(plan.eligible[1]!, previous, next)).resolves.toBe('missing');
		expect(update.mock.calls.map(([path]) => path)).toEqual(['Tasks/Live.md', 'Tasks/Vanished.md']);
	});

	it('verifies already moved tasks without repeating the write and preserves unrelated projects', async () => {
		const { app, previous, next, update, tasks } = createRolloverFixture();
		const service = new CycleRolloverService(app);
		await expect(service.move('Tasks/Live.md', previous, next)).resolves.toBe('moved');
		await expect(service.move('Tasks/Live.md', previous, next)).resolves.toBe('moved');
		expect(update).toHaveBeenCalledTimes(1);
		expect(tasks.find(task => task.path === 'Tasks/Live.md')?.projects).toEqual(['[[Cycles/Next]]', '[[Other]]']);
	});
	it('propagates update failures when the task file still exists', async () => {
		const { app, previous, next, update } = createRolloverFixture();
		update.mockRejectedValueOnce(new Error('Permission denied'));
		await expect(new CycleRolloverService(app).move('Tasks/Live.md', previous, next)).rejects.toThrow('Permission denied');
	});
});
