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
	const files = new Map([previous, next, live, vanished].map((file) => [file.path, file]));
	const tasks = ['Tasks/Stale.md', live.path, vanished.path].map((path) => ({
		path, status: 'open', projects: ['[[Cycles/Previous]]'],
	}));
	const update = vi.fn(async (path: string) => {
		if (path === vanished.path) {
			files.delete(path);
			throw new Error('Failed to update task: ENOENT: no such file or directory');
		}
		return tasks.find((task) => task.path === path)!;
	});
	const api = {
		apiVersion: 1,
		hasCapability: () => true,
		query: { tasks: async () => ({ tasks }) },
		catalog: { statuses: () => [] },
		tasks: { update },
	};
	const app = {
		plugins: { getPlugin: () => ({ api }) },
		vault: { getAbstractFileByPath: (path: string) => files.get(path) ?? null },
		metadataCache: { getFirstLinkpathDest: () => previous },
	} as unknown as App;
	return { app, previous, next, update };
}

describe('CycleRolloverService', () => {
	it('continues past stale and concurrently deleted task files', async () => {
		const { app, previous, next, update } = createRolloverFixture();
		await expect(new CycleRolloverService(app).rollover(previous, next)).resolves.toBe(1);
		expect(update.mock.calls.map(([path]) => path)).toEqual(['Tasks/Live.md', 'Tasks/Vanished.md']);
	});

	it('propagates update failures when the task file still exists', async () => {
		const { app, previous, next, update } = createRolloverFixture();
		update.mockRejectedValueOnce(new Error('Permission denied'));
		await expect(new CycleRolloverService(app).rollover(previous, next)).rejects.toThrow('Permission denied');
	});
});
