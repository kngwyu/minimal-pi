# Architecture

`pi-minimal-submodel` runs a two-model workflow from an interactive pi session:

1. The planning model inspects the repository and produces a plan.
2. The user approves the plan, saves it to a file and exits, asks for revisions, or cancels.
3. The planning model writes an execution brief.
4. The execution model implements the brief in a separate `pi` process.
5. The execution model returns a summary.
6. The planning model evaluates the result in the main session.
7. The user decides whether to plan again, send another instruction to the execution model, or finish the workflow.

There is no parallel sub-agent support.

## Files

- `src/index.ts`: command, tool, workflow state machine, phase transitions, plan file writing, and model restoration.
- `src/config.ts`: user-level JSON configuration.
- `src/models.ts`: model lookup, sorting, and interactive model selection.
- `src/executor.ts`: child `pi` process, JSONL event parsing, progress, and abort handling.

## Configuration

The extension stores the last selected models in the user agent directory:

```text
<agent-dir>/pi-submodel.json
```

`<agent-dir>` is the directory returned by pi's `getAgentDir()`, normally `~/.pi/agent`.

```json
{
  "plannerModel": "provider/model-id",
  "executorModel": "provider/model-id"
}
```

Both fields are optional. When `/submodel` starts, it first shows the planning and execution model pickers, with the configured models first, and then asks for the task. Selections are written back to this file. A configured value can be a full `provider/model` key, a unique model ID, or a unique display name.

## Session state

The workflow keeps its in-memory phase in the extension instance:

- `planning`: the main session model is the planning model. After each plan, the user chooses to approve it, save it to a file and exit, revise it with feedback, or cancel. Saving asks for a file name (`plan.md` by default), writes the plan relative to the working directory, and ends the workflow before execution. A revision keeps the workflow in `planning` and asks for approval again.
- `briefing`: the planning model is asked for an execution brief.
- `executing`: the child process is running.
- `evaluating`: the planning model evaluates the child result. The user then chooses to plan again, send a follow-up instruction to the execution model, or finish. A follow-up skips planning and runs the child again with the previous task, plan, brief, and summary plus the new instruction. The user then chooses to plan again, send a follow-up instruction to the execution model (which skips planning and runs the child again with the previous task, plan, brief, and summary), or finish.

The extension switches the main session to the planning model and restores the previous model and thinking level after the workflow ends. It writes a small custom session entry (`submodel-state`) with the original model and thinking level. If the session resumes after an interruption, `session_start` restores them and marks the run inactive.

## Child execution

The execution model runs as a separate `pi` process with:

```text
--mode json -p --no-session --model <provider/model>
```

The child receives the original task, the approved plan, and the execution brief. Its final assistant text is returned to the planning model as the tool result. The child process inherits the current working directory but not the parent session.

## Development

Run `npm install` at the repository root to install the workspace and the host peer dependencies needed by `tsc`. The package itself declares only pi host packages in `peerDependencies`; it has no runtime `dependencies`.

## Non-goals

- Parallel execution.
- Resuming a partially completed workflow after a reload.
- Persisting model choices separately from the user config file.
