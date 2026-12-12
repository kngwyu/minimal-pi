# Changelog

## 0.6.0 - 2026-12-05

- Added a "Save the plan to a file and exit" option to the plan approval step. It asks for a file name (`plan.md` by default), writes the plan to that file under the working directory, and ends the workflow without execution.

## 0.5.0 - 2026-12-04

- Replaced the "Another attempt?" confirmation after evaluation with a choice of planning again, sending another instruction to the execution model, or finishing the workflow.

## 0.4.0 - 2026-11-30

- Changed plan approval from a Yes/No confirmation to a choice of executing the plan, revising it with feedback, or cancelling.

## 0.3.0 - 2026-11-29

- Renamed the package from `pi-submodel` to `pi-minimal-submodel`. The `/submodel` command and the `pi-submodel.json` configuration file are unchanged.

## 0.2.0 - 2026-11-28

- Changed `/submodel` to ask for the planning and execution models before asking for the task.

## 0.1.0 - 2026-11-28

- Added `/submodel`, a two-model planning and execution workflow.
- Added the `submodel_execute` tool for sending an approved execution brief to the execution model.
- Added user-level model configuration at `<agent-dir>/pi-submodel.json`.
- Added automatic restoration of the previous session model and thinking level after the workflow ends or is interrupted.
