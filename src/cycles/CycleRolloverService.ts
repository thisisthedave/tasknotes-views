import { App, TFile } from 'obsidian';
import { getWritableTaskNotesApi, TaskNotesTask } from '../tasknotes/TaskNotesApi';

export interface RolloverPlan {
	eligible: string[];
	excluded: { path: string; reason: string }[];
}

/** Reassigns eligible TaskNotes work while preserving unrelated project memberships. */
export class CycleRolloverService {
	constructor(private readonly app: App) {}

	/** Uses the same eligibility rules for previews and writes. */
	async plan(previous: TFile, next: TFile): Promise<RolloverPlan> {
		const api = getWritableTaskNotesApi(this.app);
		if (!api) throw new Error('tasknotes-unavailable');
		const { tasks } = await api.query.tasks({
			where: { field: 'task.projects', op: 'contains', value: this.toProjectLink(previous) },
			scope: { includeArchived: true },
		});
		const excludedStatuses = new Set(api.catalog.statuses().filter(status => status.isCompleted || status.isSkipped).map(status => status.value));
		const result: RolloverPlan = { eligible: [], excluded: [] };
		for (const task of tasks) {
			const reason = task.archived ? 'archived' : excludedStatuses.has(task.status) ? 'completed-or-skipped'
				: !(this.app.vault.getAbstractFileByPath(task.path) instanceof TFile) ? 'missing'
				: !this.replaceProject(task, previous, this.toProjectLink(next)) ? 'no-source-link' : null;
			if (reason) result.excluded.push({ path: task.path, reason });
			else result.eligible.push(task.path);
		}
		return result;
	}

	/** Moves one currently eligible task, or verifies that a prior attempt already moved it. */
	async move(path: string, previous: TFile, next: TFile): Promise<'moved' | 'missing' | 'archived' | 'completed-or-skipped'> {
		const api = getWritableTaskNotesApi(this.app);
		if (!api) throw new Error('tasknotes-unavailable');
		if (!(this.app.vault.getAbstractFileByPath(path) instanceof TFile)) return 'missing';
		const task = await api.tasks.get(path);
		if (!task) throw new Error('task-unavailable');
		const projects = this.replaceProject(task, previous, this.toProjectLink(next));
		if (!projects) {
			if (task.projects?.some(project => this.referencesProject(project, path, next))) return 'moved';
			throw new Error('task-membership-changed');
		}
		if (task.archived) return 'archived';
		if (api.catalog.statuses().some(status => status.value === task.status && (status.isCompleted || status.isSkipped))) return 'completed-or-skipped';
		try {
			const updated = await api.tasks.update(path, { projects });
			if (updated.projects?.some(project => this.referencesProject(project, path, previous)) ||
				!updated.projects?.some(project => this.referencesProject(project, path, next))) {
				throw new Error('task-update-not-confirmed');
			}
		} catch (error) {
			if (!this.app.vault.getAbstractFileByPath(path) && /ENOENT/.test(String(error))) return 'missing';
			throw error;
		}
		return 'moved';
	}

	/** Converts a project file to TaskNotes' canonical vault-relative wikilink form. */
	private toProjectLink(file: TFile): string {
		return `[[${file.path.replace(/\.md$/i, '')}]]`;
	}

	/** Replaces all aliases of the source project and deduplicates the resulting project list. */
	private replaceProject(task: TaskNotesTask, previousProject: TFile, newLink: string): string[] | null {
		const projects = Array.isArray(task.projects) ? task.projects : [];
		let matched = false;
		const replaced = projects.map((project) => {
			if (!this.referencesProject(project, task.path, previousProject)) return project;
			matched = true;
			return newLink;
		});
		return matched ? [...new Set(replaced)] : null;
	}

	/** Resolves wikilink aliases and headings before comparing project identity. */
	private referencesProject(project: string, sourcePath: string, expected: TFile): boolean {
		const linkpath = project.replace(/^\[\[/, '').replace(/\]\]$/, '').split('|')[0]?.split('#')[0]?.trim();
		if (!linkpath) return false;
		return linkpath === expected.path.replace(/\.md$/i, '') ||
			this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath)?.path === expected.path;
	}
}
