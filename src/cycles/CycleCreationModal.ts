import { App, Modal, moment as obsidianMoment, Setting } from 'obsidian';
import type Moment from 'moment';
import type { Translate } from '../i18n';
import type { CycleNoteOpenMode } from '../settings';
import type { CycleCreationPlan } from './CycleProjectService';
import { isDateInCycleRange } from './CycleSchedule';

const moment: typeof Moment = obsidianMoment;
const CALENDAR_MOVEMENT: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

/** Returns the exact preview and tab choice that the user confirmed. */
export interface CycleCreationChoice {
	date: string;
	plan: CycleCreationPlan;
	openIn: CycleNoteOpenMode;
}

/** Asks for a cycle date, showing the planned range and resulting file operation. */
export function chooseCycleCreation(app: App, translate: Translate, date: string, openIn: CycleNoteOpenMode,
	plan: (date: string) => CycleCreationPlan): Promise<CycleCreationChoice | null> {
	return new Promise((resolve) => new CycleCreationModal(app, translate, date, openIn, plan, resolve).open());
}

/** Shows an editable date and a month calendar with the proposed cycle shaded. */
class CycleCreationModal extends Modal {
	private choice: CycleCreationChoice | null = null;

	constructor(app: App, private readonly t: Translate, private readonly initialDate: string, private openIn: CycleNoteOpenMode,
		private readonly planForDate: (date: string) => CycleCreationPlan,
		private readonly resolve: (choice: CycleCreationChoice | null) => void) { super(app); }

	/** Wires the selected day to the range preview, tab choice, and operation button. */
	onOpen(): void {
		const t = this.t;
		this.setTitle(t('cycles.commands.create'));
		const input = this.contentEl.createEl('label', { text: t('cycles.creation.date'), cls: 'tasknotes-views-cycle-date' }).createEl('input', {
			attr: { type: 'date', value: this.initialDate },
		});
		const monthHeader = this.contentEl.createDiv('tasknotes-views-cycle-calendar-header');
		const previous = monthHeader.createEl('button', { text: '‹', attr: { type: 'button', 'aria-label': t('cycles.creation.previousMonth') } });
		const monthLabel = monthHeader.createSpan({ attr: { 'aria-live': 'polite' } });
		const next = monthHeader.createEl('button', { text: '›', attr: { type: 'button', 'aria-label': t('cycles.creation.nextMonth') } });
		const calendar = this.contentEl.createDiv('tasknotes-views-cycle-calendar');
		const preview = this.contentEl.createDiv({ attr: { 'aria-live': 'polite' } });
		const path = preview.createEl('p');
		const range = preview.createEl('p');
		const operation = preview.createEl('p');
		let updatePreview: (() => void) | undefined;
		new Setting(this.contentEl).setName(t('cycles.creation.openMode')).addDropdown((dropdown) => dropdown
			.addOptions({
				'same-tab': t('settings.cycles.openAfterRollover.options.sameTab'),
				'new-tab': t('settings.cycles.openAfterRollover.options.newTab'),
				'none': t('settings.cycles.openAfterRollover.options.none'),
			})
			.setValue(this.openIn)
			.onChange((value) => {
				if (value === 'same-tab' || value === 'new-tab' || value === 'none') this.openIn = value;
				updatePreview?.();
			}));
		const actions = new Setting(this.contentEl)
			.addButton((button) => button.setButtonText(t('cycles.createConfirm.cancel')).onClick(() => this.close()));
		let month = moment(this.initialDate, 'YYYY-MM-DD', true).startOf('month');
		let plan: CycleCreationPlan | null = null;
		let focusedDay = this.initialDate;
		/** Selects a calendar day and restores focus after regenerating the month. */
		const clickDay = (day: string) => {
			input.value = day;
			refresh();
			calendar.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
		};
		/** Renders the visible month, including range highlights on adjacent-month days. */
		const drawCalendar = () => {
			monthLabel.setText(month.format('MMMM YYYY'));
			calendar.empty();
			const day = month.clone().startOf('week');
			for (let offset = 0; offset < 7; offset += 1) {
				calendar.createSpan({ text: day.clone().add(offset, 'days').format('dd') });
			}
			for (let offset = 0; offset < 42; offset += 1) {
				const value = day.format('YYYY-MM-DD');
				const button = calendar.createEl('button', {
					text: day.format('D'),
					attr: { type: 'button', 'aria-label': day.format('LL'), 'aria-pressed': String(value === input.value),
						'data-date': value, tabindex: value === focusedDay ? '0' : '-1' },
				});
				button.classList.toggle('is-outside-month', day.month() !== month.month());
				button.classList.toggle('is-in-cycle', Boolean(plan && isDateInCycleRange(value, plan.range)));
				button.addEventListener('focus', () => {
					const previousDay = calendar.querySelector<HTMLButtonElement>('[tabindex="0"]');
					if (previousDay) previousDay.tabIndex = -1;
					button.tabIndex = 0;
					focusedDay = value;
				});
				button.addEventListener('click', () => clickDay(value));
				day.add(1, 'day');
			}
		};
		/** Recalculates the proposal whenever the selected date changes. */
		const refresh = () => {
			const date = moment(input.value, 'YYYY-MM-DD', true);
			plan = date.isValid() ? this.planForDate(input.value) : null;
			if (date.isValid()) {
				focusedDay = input.value;
				month = date.startOf('month');
			}
			updatePreview?.();
			drawCalendar();
		};
		actions.addButton((button) => {
			button.setCta().onClick(() => {
				if (!plan) return;
				this.choice = { date: input.value, plan, openIn: this.openIn };
				this.close();
			});
			updatePreview = () => {
				const action = plan?.action === 'open' && this.openIn !== 'same-tab' ? 'openNewTab' : plan?.action ?? 'create';
				button.setDisabled(!plan).setButtonText(t(`cycles.creation.actions.${action}`));
				path.setText(plan ? t('cycles.creation.name', { path: plan.path.replace(/\.md$/i, '') }) : '');
				range.setText(plan ? t('cycles.creation.range', { ...plan.range }) : '');
				operation.setText(plan?.sourcePath && plan.sourcePath !== plan.path
					? t('cycles.creation.renameFrom', { path: plan.sourcePath.replace(/\.md$/i, '') }) : '');
			};
		});
		/** Updates the visible month without changing the selected date or plan. */
		const shiftMonth = (offset: number) => {
			month.add(offset, 'month');
			focusedDay = month.format('YYYY-MM-DD');
			drawCalendar();
		};
		previous.addEventListener('click', () => shiftMonth(-1));
		next.addEventListener('click', () => shiftMonth(1));
		calendar.addEventListener('keydown', (event) => {
			const offset = CALENDAR_MOVEMENT[event.key];
			if (!offset) return;
			event.preventDefault();
			const date = moment(focusedDay, 'YYYY-MM-DD', true).add(offset, 'days');
			focusedDay = date.format('YYYY-MM-DD');
			if (!date.isSame(month, 'month')) {
				month = date.startOf('month');
				drawCalendar();
			}
			calendar.querySelector<HTMLButtonElement>(`[data-date="${focusedDay}"]`)?.focus();
		});
		input.addEventListener('input', refresh);
		refresh();
		input.focus();
	}

	/** Returns an explicit selection or null on cancellation and dismissal. */
	onClose(): void {
		this.contentEl.empty();
		this.resolve(this.choice);
	}
}
