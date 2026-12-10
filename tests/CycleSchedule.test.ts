import { describe, expect, it } from 'vitest';
import { getCycleNumber, renderCycleRelativePath, withCycleNumber } from '../src/cycles/CycleNaming';
import { CycleProjectService } from '../src/cycles/CycleProjectService';
import { getCycleDateRange, getNextCycleDateRange, isDateInCycleRange } from '../src/cycles/CycleSchedule';
import { TFile } from 'obsidian';
import type { App } from 'obsidian';

describe('cycle schedule', () => {
	it('anchors a two-week cycle to Monday with an inclusive Sunday end', () => {
		expect(getCycleDateRange('2026-08-04', 'monday', 2)).toEqual({
			startDate: '2026-08-03',
			endDate: '2026-08-16',
		});
	});

	it('uses today for an ad hoc cycle and advances without a gap', () => {
		const current = getCycleDateRange('2026-08-04', 'current', 2);
		expect(current).toEqual({ startDate: '2026-08-04', endDate: '2026-08-17' });
		expect(getNextCycleDateRange(current, 2)).toEqual({
			startDate: '2026-08-18',
			endDate: '2026-08-31',
		});
	});

	it('includes dates within stored cycle boundaries without requiring a predicted range match', () => {
		const storedRange = { startDate: '2026-08-01', endDate: '2026-08-20' };
		expect(isDateInCycleRange('2026-08-10', storedRange)).toBe(true);
		expect(isDateInCycleRange('2026-07-31', storedRange)).toBe(false);
		expect(isDateInCycleRange('2026-08-21', storedRange)).toBe(false);
	});
});

/** Builds the minimal metadata-backed cycle service needed to test date inference. */
function createCycleService(cycles: Array<{ path: string; startDate: string; endDate: string }>, cycleNameFormat = 'YYYY-[Cycle]-{cycle}', cycleProjectFolder = '', cycleDurationWeeks = 2): CycleProjectService {
	const files = cycles.map((cycle) => Object.assign(new TFile(), { path: cycle.path }));
	const metadata = new Map(cycles.map((cycle) => [cycle.path, {
		frontmatter: { scheduled: cycle.startDate, due: cycle.endDate },
	}]));
	const app = {
		vault: {
			getMarkdownFiles: () => files,
			getAbstractFileByPath: (path: string) => files.find((file) => file.path === path) ?? null,
		},
		metadataCache: { getFileCache: (file: TFile) => metadata.get(file.path) },
	} as unknown as App;
	const plugin = {
		settings: {
			cycleProjectFolder, projectStartProperty: 'scheduled', projectEndProperty: 'due',
			cycleStartDay: 'monday', cycleDurationWeeks, cycleNameFormat,
		},
	} as unknown as ConstructorParameters<typeof CycleProjectService>[1];
	return new CycleProjectService(app, plugin);
}

describe('cycle project inference', () => {
	it('allocates a missing assignment cycle without reusing another range’s path', () => {
		const service = createCycleService([
			{ path: '2026-Cycle-1.md', startDate: '2026-08-03', endDate: '2026-08-16' },
		]);
		expect(service.planAssignment('2026-08-18')).toMatchObject({ file: null, cycleNumber: 2, name: '2026-Cycle-2' });
	});

	it('recognizes configured cycle names without a numeric suffix', () => {
		const path = 'Cycle-2026-08-03-Monday.md';
		const service = createCycleService([{ path, startDate: '2026-08-03', endDate: '2026-08-16' }], '[Cycle]-YYYY-MM-DD-dddd');
		expect(service.planAssignment('2026-08-12').file?.path).toBe(path);
	});
	it('plans the new week-year destination even when last year has a week 01 note', () => {
		const current = Object.assign(new TFile(), { path: 'journal/2026/11-November/2026-Week-49.md' });
		const service = createCycleService([
			{ path: current.path, startDate: '2026-11-30', endDate: '2026-12-06' },
			{ path: 'journal/2026/12-December/2026-Week-01.md', startDate: '2025-12-29', endDate: '2026-01-04' },
		], 'YYYY/MM-MMMM/YYYY-[Week]-ww', 'journal', 1);
		const destination = service.getCycleDestinationForDate('2027-01-01', current);
		expect(destination.name).toBe('2027-Week-01');
		expect(destination.file).toBeNull();
		expect(service.getCyclePath(destination.range, destination.cycleNumber)).toBe('journal/2026/12-December/2027-Week-01.md');
	});

	it('prefers the configured week-year path when both names cover the same date', () => {
		const current = Object.assign(new TFile(), { path: 'journal/2026/12-December/2026-Week-50.md' });
		const correctPath = 'journal/2026/12-December/2027-Week-01.md';
		const range = { startDate: '2026-12-28', endDate: '2027-01-03' };
		const service = createCycleService([
			{ path: current.path, startDate: '2026-12-07', endDate: '2026-12-13' },
			{ path: 'journal/2026/12-December/2026-Week-01.md', ...range },
			{ path: correctPath, ...range },
		], 'YYYY/MM-MMMM/YYYY-[Week]-ww', 'journal', 1);
		const destination = service.getCycleDestinationForDate('2027-01-01', current);
		expect(destination.file?.path).toBe(correctPath);
		expect(destination.name).toBe('2027-Week-01');
		expect(destination.renameTo).toBeUndefined();
	});

	it('opens the configured weekly note before an overlapping old cycle', () => {
		const service = createCycleService([
			{ path: 'journal/2026-Cycle-7.md', startDate: '2026-11-02', endDate: '2026-11-08' },
			{ path: 'journal/2026-Week-45.md', startDate: '', endDate: '' },
		], 'YYYY-[Week]-WW', 'journal');
		expect(service.findCycleNoteForDate('2026-11-06', getCycleDateRange('2026-11-06', 'monday', 1))?.path)
			.toBe('journal/2026-Week-45.md');
	});
	it('starts after the cycle containing today instead of the current week boundary', () => {
		const inferred = createCycleService([{
			path: 'Cycles/2026-Cycle-4.md', startDate: '2026-08-03', endDate: '2026-08-16',
		}]).inferNextCycle('2026-08-12');
		expect(inferred.range).toEqual({ startDate: '2026-08-17', endDate: '2026-08-30' });
		expect(inferred.previousProject?.path).toBe('Cycles/2026-Cycle-4.md');
	});

	it('advances beyond consecutive future ranges that would occupy the new start date', () => {
		const inferred = createCycleService([
			{ path: 'Cycles/2026-Cycle-4.md', startDate: '2026-08-03', endDate: '2026-08-16' },
			{ path: 'Cycles/2026-Cycle-5.md', startDate: '2026-08-17', endDate: '2026-08-30' },
			{ path: 'Cycles/2026-Cycle-6.md', startDate: '2026-08-31', endDate: '2026-09-13' },
		]).inferNextCycle('2026-08-12');
		expect(inferred.range).toEqual({ startDate: '2026-09-14', endDate: '2026-09-27' });
		expect(inferred.cycleNumber).toBe(7);
		expect(inferred.previousProject?.path).toBe('Cycles/2026-Cycle-6.md');
	});
});

describe('cycle creation preview', () => {
	const initial = {
		range: { startDate: '2026-08-17', endDate: '2026-08-30' },
		cycleNumber: 4,
		previousProject: null,
	};

	it('keeps the inferred default and selects a whole adjacent two-week cycle', () => {
		const service = createCycleService([]);
		expect(service.planCycleCreation('2026-08-17', initial)).toMatchObject({
			action: 'create', path: '2026-Cycle-4.md', range: initial.range,
		});
		expect(service.planCycleCreation('2026-09-09', initial)).toMatchObject({
			action: 'create', range: { startDate: '2026-08-31', endDate: '2026-09-13' },
		});
	});

	it.each([
		{ path: '2026-Week-34.md', startDate: '2026-08-17', endDate: '2026-08-30', action: 'open' },
		{ path: '2026-Week-34.md', startDate: '', endDate: '', action: 'update' },
		{ path: '2026-Cycle-4.md', startDate: '2026-08-17', endDate: '2026-08-30', action: 'rename' },
		{ path: '2026-Cycle-4.md', startDate: '2026-08-17', endDate: '2026-08-18', action: 'renameAndUpdate' },
	])('previews $action for $path with stored dates $startDate through $endDate', ({ action, ...cycle }) => {
		const service = createCycleService([cycle], 'YYYY-[Week]-WW');
		expect(service.planCycleCreation('2026-08-24', initial)).toMatchObject({
			action, path: '2026-Week-34.md', file: { path: cycle.path }, range: initial.range,
		});
	});

	it('preserves a valid stored cycle start on a different week from the inferred two-week schedule', () => {
		const path = '2026-Week-31.md';
		const range = { startDate: '2026-07-27', endDate: '2026-08-09' };
		const service = createCycleService([{ path, ...range }], 'YYYY-[Week]-WW');
		expect(service.planCycleCreation('2026-08-04', initial)).toMatchObject({ action: 'open', path, range });
	});

	it('finds a numbered note with missing dates when its path identifies the selected range', () => {
		const path = '2026-08-31-Cycle-5.md';
		const service = createCycleService([{ path, startDate: '', endDate: '' }], 'YYYY-MM-DD-[Cycle]-{cycle}');
		expect(service.planCycleCreation('2026-09-02', initial)).toMatchObject({ action: 'update', path, file: { path } });
	});
});

describe('cycle naming', () => {
	it('uses the ISO week year for ISO week numbers', () => {
		expect(renderCycleRelativePath('YYYY-[Week]-WW', '2027-01-01', 1)).toBe('2026-Week-53');
		expect(renderCycleRelativePath('[YYYY]-YYYY-[Week]-WW', '2027-01-04', 1)).toBe('YYYY-2027-Week-01');
	});

	it('combines Moment syntax with the annual cycle counter token', () => {
		expect(renderCycleRelativePath('YYYY/YYYY-[Cycle]-{cycle}', '2026-08-03', 7))
			.toBe('2026/2026-Cycle-7');
	});

	it('reads and changes only a final numeric cycle suffix', () => {
		expect(getCycleNumber('Cycles/2026-Cycle-12.md')).toBe(12);
		expect(withCycleNumber('Cycles/2026-Cycle-12.md', 13)).toBe('Cycles/2026-Cycle-13.md');
		expect(getCycleNumber('Cycles/2026-Cycle.md')).toBeNull();
		expect(withCycleNumber('Cycles/2026-Cycle.md', 2)).toBeNull();
	});
});
