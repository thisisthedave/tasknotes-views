# Automation commands

## Close cycle

Requires TaskNotes with API v1 task read/write and status catalog capabilities, TaskNotes Views with the close-cycle handler, and Obsidian 1.13 or later with native CLI support enabled.

Discover the handler with `obsidian help` in the target vault. The palette command `tasknotes-views:rollover-cycle-tasks` still opens two project pickers.

Preview with PowerShell:

```powershell
obsidian vault=ThisIsTheVault tasknotes-views:close-cycle source="journal/2026/12-December/2026-Week-51.md" destination="journal/2026/12-December/2026-Week-52.md" preview
```

Remove `preview` to execute the close, after approval. Use the actual existing note paths verified in the vault. The handler takes optional string parameters `source` and `destination`, and a boolean flag `preview`. A filename without a folder resolves to an exact root note or a unique cycle filename under the cycle folder. Omitted arguments resolve the previous and current cycle from the configured cycle dates and naming. Both notes must exist and have valid, non-overlapping dates in chronological order. Create missing periodic notes through the vault's periodic-note workflow first.

The handler awaits completion and returns JSON, for example:

```json
{
  "status": "completed",
  "source": "journal/2026/12-December/2026-Week-51.md",
  "destination": "journal/2026/12-December/2026-Week-52.md",
  "closed": true,
  "rolloverComplete": true,
  "snapshot": "journal/2026/12-December/Cycle snapshots/2026-Week-51 snapshot.md",
  "eligible": ["Tasks/Review.md"],
  "excluded": [{"path": "Tasks/Done.md", "reason": "completed-or-skipped"}],
  "moved": ["Tasks/Review.md"],
  "pending": [],
  "failed": []
}
```

- `preview` reports eligible tasks and exclusions without writes. Archived, completed and skipped tasks appear in exclusions.
- `completed` and `already-completed` report confirmed close and rollover state. Moved paths include earlier successful steps of the same operation.
- `validation-failed` means validation prevented the operation.
- `partial` means the operation failed after starting. Retry with the same exact paths. The source's `cycleRollover` property records the destination and progress. An existing snapshot is retained when the source is closed.
- `conflict` means concurrent execution, conflicting retry state, changed task membership or an older closed note without a rollover record requires review. Inspect the reported source, destination and pending paths before making changes.

The command never creates the destination. The plugin has no owned MCP server or command registration surface for MCP.

## Automation candidates

- `create-cycle` already has a creation plan and confirmation flow. It needs typed date/path inputs, preview and a structured create/repair result.
- `add-task-to-current-cycle`, `add-task-to-scheduled-cycle` and `add-task-to-due-cycle` share assignment planning. They need an explicit task path and cycle target, plus structured confirmation and outcomes.
- Cycle-scoped reordering has no command in this plugin. It needs a TaskNotes view operation that accepts task IDs or neighbor IDs, uses the existing rank generator and verifies the saved order.

## Verification

Verified the registered native handler and its help entry in Obsidian 1.15.1, using a separate test vault and profile. Tested exact paths, filename-only and inferred targets, preview, invalid paths, exclusions, successful close, repeated calls, and retry after injected write failures. Checked saved task links, close properties and snapshots. The Windows installer lacks a working CLI console wrapper, so verification invoked the registered handler inside the isolated app. The shell invocation still needs a compatible installer with CLI enabled.
