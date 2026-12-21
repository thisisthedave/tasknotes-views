import { describe, expect, it, vi } from 'vitest';
import { App, TFile } from 'obsidian';
import type TaskNotesViewsPlugin from '../src/main';
import { CloseCycleService } from '../src/cycles/CloseCycleService';
import type { CycleProjectService } from '../src/cycles/CycleProjectService';
import type { CycleSnapshotService } from '../src/cycles/CycleSnapshotService';
import type { CycleRolloverService } from '../src/cycles/CycleRolloverService';

/** Models persistent frontmatter and a failure after close but before rollover. */
function fixture() {
	const source = Object.assign(new TFile(), { path: 'Cycles/Prior.md' });
	const destination = Object.assign(new TFile(), { path: 'Cycles/Current.md' });
	const properties: Record<string, unknown> = {};
	const write = vi.fn(async (_file: TFile, change: (fm: Record<string, unknown>) => void) => {
		const copy = structuredClone(properties);
		change(copy);
		Object.assign(properties, structuredClone(copy));
	});
	const app = {
		vault: {
			read: async (file: TFile) => JSON.stringify(file === source ? { scheduled: '2026-12-07', due: '2026-12-13', ...properties } : { scheduled: '2026-12-14', due: '2026-12-20' }),
			getAbstractFileByPath: (path: string) => [source, destination].find(file => file.path === path) ?? null,
		},
		fileManager: { processFrontMatter: write },
	} as unknown as App;
	const plugin = { app, settings: { cycleStartDay: 'monday', cycleDurationWeeks: 1, projectStartProperty: 'scheduled', projectEndProperty: 'due' } } as TaskNotesViewsPlugin;
	const projects = {
		getCycleFolder: () => 'Cycles',
		listCycleFiles: () => [source, destination],
		getStoredCycleRange: (file: TFile) => file === source
			? { startDate: '2026-12-07', endDate: '2026-12-13' }
			: { startDate: '2026-12-14', endDate: '2026-12-20' },
	} as unknown as CycleProjectService;
	let eligible = ['Tasks/Open.md'];
	const plan = vi.fn(async () => ({ eligible, excluded: [{ path: 'Tasks/Done.md', reason: 'completed-or-skipped' }] }));
	const move = vi.fn(async () => {
		eligible = [];
		return 'moved';
	});
	const closeCycle = vi.fn(async () => {
		properties.cycleStatus = 'closed';
		return null;
	});
	const createService = () => new CloseCycleService(plugin, projects, { plan, move } as unknown as CycleRolloverService,
		{ closeCycle } as unknown as CycleSnapshotService);
	return { source, destination, properties, write, move, closeCycle, createService,
		input: { source: source.path, destination: destination.path } };
}

describe('CloseCycleService', () => {
	it('previews and rejects invalid paths without writing', async () => {
		const f = fixture();
		const service = f.createService();
		expect(await service.run({ ...f.input, preview: true })).toMatchObject({ status: 'preview', eligible: ['Tasks/Open.md'] });
		expect(await service.run({ ...f.input, destination: 'missing.md' })).toMatchObject({ status: 'validation-failed' });
		expect(await service.run({ source: f.destination.path, destination: f.source.path })).toMatchObject({ status: 'validation-failed' });
		expect(f.write).not.toHaveBeenCalled();
		expect(f.closeCycle).not.toHaveBeenCalled();
	});
	it('resumes after a failed move across service instances and reports duplicate completion', async () => {
		const f = fixture();
		f.move.mockRejectedValueOnce(new Error('injected failure'));
		expect(await f.createService().run(f.input)).toMatchObject({ status: 'partial', closed: true, pending: ['Tasks/Open.md'] });
		expect(await f.createService().run(f.input)).toMatchObject({ status: 'completed', moved: ['Tasks/Open.md'], rolloverComplete: true });
		expect(await f.createService().run(f.input)).toMatchObject({ status: 'already-completed', moved: ['Tasks/Open.md'] });
		expect(f.closeCycle).toHaveBeenCalledTimes(1);
		expect(f.move).toHaveBeenCalledTimes(2);
	});
	it('reports an ambiguous or conflicting retry without another write', async () => {
		const f = fixture();
		f.move.mockRejectedValueOnce(new Error('injected failure'));
		await f.createService().run(f.input);
		const writes = f.write.mock.calls.length;
		f.properties.cycleRollover = { ...(f.properties.cycleRollover as object), destination: 'Cycles/Other.md' };
		expect(await f.createService().run(f.input)).toMatchObject({ status: 'conflict', closed: true });
		expect(f.write).toHaveBeenCalledTimes(writes);
	});
	it('rejects legacy closed sources with uncertain rollover state', async () => {
		const f = fixture();
		f.properties.cycleStatus = 'closed';
		expect(await f.createService().run(f.input)).toMatchObject({ status: 'conflict', closed: true });
		expect(f.write).not.toHaveBeenCalled();
	});
	it('rejects concurrent calls', async () => {
		const f = fixture();
		const service = f.createService();
		const first = service.run(f.input);
		expect(await service.run(f.input)).toMatchObject({ status: 'conflict' });
		expect(await first).toMatchObject({ status: 'completed' });
	});
});
