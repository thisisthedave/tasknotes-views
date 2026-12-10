export const en = {
	settings: {
		heading: 'Project progress',
		projectStartProperty: {
			name: 'Project start property',
			description: 'Frontmatter property containing the project start date.',
		},
		projectEndProperty: {
			name: 'Project end property',
			description: 'Frontmatter property containing the project end date.',
		},
		deriveDateRangeFromTasks: {
			name: 'Derive date range from tasks',
			description: 'For missing project boundaries, use the earliest task scheduled or started date and the latest task due date.',
		},
		scopeProperty: {
			name: 'Scope property',
			description: 'Task property containing each task’s contribution to project scope, such as timeEstimate or points.',
		},
		scopeIsDuration: {
			name: 'Scope is a duration',
			description: 'Format scope as minutes and hours. Disable for unitless values such as story points.',
		},
		estimateCapacityFromVelocity: {
			name: 'Estimate capacity from past velocity',
			description: 'Estimate project capacity from six weeks of recent completed task scope, weighted toward newer work.',
		},
		taskStartProperty: {
			name: 'Task started property',
			description: 'Task date property recording when progress began.',
		},
		taskScheduledProperty: {
			name: 'Task scheduled property',
			description: 'Task date property recording when work is planned to start.',
		},
		inProgressStatuses: {
			name: 'In-progress statuses',
			description: 'Comma-separated status values that count toward started scope. Completed statuses are always included.',
		},
		countWeekends: {
			name: 'Count weekends',
			description: 'Target completion expects task progress on Saturday and Sunday.',
		},
		cycles: {
			heading: 'Cycles',
			nameFormat: {
				name: 'Cycle name format',
				description: 'Moment date format for cycle paths. Use {cycle} for the annual counter, for example YYYY/YYYY-[Cycle]-{cycle}.',
			},
			template: {
				name: 'Cycle project template',
				description: 'Template note processed by Templater when it is installed. Otherwise a blank cycle note is created.',
			},
			folder: {
				name: 'Cycle project folder',
				description: 'Root folder for cycle projects. Leave empty to inherit TaskNotes’ default tasks folder.',
			},
			startDay: {
				name: 'Cycle start day',
				description: 'Weekday on which scheduled cycles begin, or the current day for an ad hoc cadence.',
			},
			duration: {
				name: 'Cycle duration',
				description: 'Number of weeks in each cycle.',
			},
			rollover: {
				name: 'Cycle task rollover',
				description: 'Automatically move eligible incomplete tasks when creating the next cycle.',
			},
			recurringRollover: {
				name: 'Recurring task rollover',
				description: 'Offer to roll over a completed recurring task when its next occurrence is in a cycle it is not assigned to.',
			},
			openAfterRollover: {
				name: 'Open cycle note after rollover',
				description: 'Choose how to open a cycle note created during task rollover.',
				options: {
					none: 'Do not open',
					newTab: 'Open in a new tab',
					sameTab: 'Open in the same tab',
				},
			},
			snapshotOnClose: {
				name: 'Snapshot cycle progress on close',
				description: 'Save immutable task membership and chart data before rollover changes project assignments.',
			},
		},
	},
	progress: {
		title: '{projectName} Progress',
		dateRange: '{startDate} – {endDate}',
		loading: 'Loading project progress…',
		missingDates: 'Add valid date values to the “{startProperty}” and “{endProperty}” frontmatter properties on this project note to show project progress.',
		loadError: 'Could not load project progress.',
		metrics: {
			scope: 'Scope',
			scopeCapacity: 'Scope / Capacity',
			scheduled: 'Scheduled',
			started: 'Started',
			completed: 'Completed',
		},
		insufficientCapacityData: 'Not enough historical data to estimate capacity.',
		capacityCalculation: '{completionCount} completions from {historyStart}–{historyEnd} produced {weeklyVelocity}/week. {projectDays} project days ÷ {daysPerWeek} days/week = {capacity} capacity.',
		chart: {
			minutesAxis: 'Minutes',
			scopeAxis: 'Scope',
			scopeSeries: 'Scope',
			startedSeries: 'Started',
			completedSeries: 'Completed',
			targetSeries: 'Target',
			scheduledSeries: 'Scheduled',
		},
		units: {
			minutes: '{value}m',
			hours: '{value}h',
		},
	},
	cycles: {
		commands: {
			create: 'Create cycle',
			open: 'Open cycle note',
			close: 'Close cycle',
		},
		notices: {
			created: 'Created {cycleName}.',
			createdAndRolledOver: 'Created {cycleName} and rolled over {count} {taskLabel}.',
			createError: 'Could not create cycle. Check the console for details.',
			openError: 'Could not open cycle note. Check the console for details.',
			closeError: 'Could not close cycle. Check the console for details.',
			closedAndRolledOver: 'Closed {previousName} and rolled over {count} {taskLabel} to {nextName}.',
			task: 'task',
			tasks: 'tasks',
		},
		createConfirm: {
			title: 'Create cycle note?',
			description: 'No cycle note covers {startDate} to {endDate}.',
			cancel: 'Cancel',
			confirm: 'Create',
		},
		assignment: {
			current: 'Add task to current cycle',
			scheduled: 'Add task to cycle of scheduled date',
			due: 'Add task to cycle of due date',
			convertTitle: 'Convert note to task?',
			convertDescription: 'Convert “{note}” to a TaskNotes task before assigning it to a cycle.',
			convert: 'Convert note',
			pickScheduled: 'Choose a scheduled date',
			pickDue: 'Choose a due date',
			assign: 'Use date',
			changeTitle: 'Change task cycle?',
			changeDescription: 'Move the task from {previous} to {next}?',
			change: 'Change cycle',
			createDescription: 'Create {cycle} for {startDate} to {endDate} and assign the task to it?',
			assigned: 'Task assigned to {cycle}.',
			taskChanged: 'The task changed during assignment. Run the command again to use its latest values.',
			taskNotesRequired: 'Enable a version of TaskNotes with task read and write support to assign a cycle.',
			error: 'Could not assign task to a cycle. Check the console for details.',
		},
		rolloverConfirm: {
			title: 'Roll over incomplete tasks?',
			description: 'Move eligible incomplete tasks from {previous} to {next}?',
			cancel: 'Cancel',
			confirm: 'Roll over',
		},
		recurringRollover: {
			title: 'Roll over recurring task?',
			description: '“{taskName}” has a next occurrence in a cycle it is not assigned to.',
			destination: 'Rollover will use {cycleName} ({creation}).',
			createsCycle: 'a new cycle will be created',
			renamesCycle: 'renames {cycleName}',
			existingCycle: 'an existing cycle',
			keep: 'Keep assigned',
			remove: 'Remove from cycle',
			rollover: 'Roll over',
		},
		projectPicker: {
			previousSuggested: 'Previous cycle (suggested: {path})',
			previous: 'Select previous cycle',
			nextSuggested: 'New cycle (suggested: {path})',
			createSuffix: '(create)',
		},
	},
} as const;
