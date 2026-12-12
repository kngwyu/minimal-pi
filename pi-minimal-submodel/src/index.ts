import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Api, AssistantMessage, Model, TextContent } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { CONFIG_PATH, readSubmodelConfig, writeSubmodelConfig } from "./config.ts";
import { type ExecutorRunResult, runExecutor } from "./executor.ts";
import { findModel, getSelectableModels, modelKey, selectModel } from "./models.ts";

const STATUS_KEY = "submodel";
const STATE_ENTRY = "submodel-state";
const TOOL_NAME = "submodel_execute";

type Phase = "planning" | "briefing" | "executing" | "evaluating";

interface SubmodelState {
	phase: Phase;
	task: string;
	plan: string;
	plannerModel: Model<Api>;
	executorModel: Model<Api>;
	originalModel: Model<Api> | undefined;
	originalThinkingLevel: ThinkingLevel;
	lastAssistantText: string;
	lastBrief: string;
	lastExecutionSummary: string;
	briefAttempts: number;
}

interface PersistedState {
	active: boolean;
	originalModel?: string;
	originalThinkingLevel?: string;
}

const THINKING_LEVELS = new Set<string>(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

interface ExecuteDetails {
	executorModel?: string;
	exitCode?: number;
}

function isPersistedState(value: unknown): value is PersistedState {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const record = value as Record<string, unknown>;
	return (
		typeof record.active === "boolean" &&
		(record.originalModel === undefined || typeof record.originalModel === "string") &&
		(record.originalThinkingLevel === undefined || isThinkingLevel(record.originalThinkingLevel))
	);
}

function isThinkingLevel(value: unknown): value is ThinkingLevel {
	return typeof value === "string" && THINKING_LEVELS.has(value);
}

function getAssistantText(message: AssistantMessage): string {
	return message.content
		.filter((part): part is TextContent => part.type === "text")
		.map((part) => part.text)
		.join("\n")
		.trim();
}

function savePlanFile(cwd: string, filename: string, plan: string): string {
	const path = resolve(cwd, filename);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, plan.endsWith("\n") ? plan : `${plan}\n`, "utf8");
	return path;
}

function planningPrompt(task: string, executor: Model<Api>): string {
	return [
		"[SUBMODEL: PLANNING]",
		"You are the planning model in a two-model workflow.",
		`The execution model is ${modelKey(executor)}.`,
		"",
		"Task:",
		task,
		"",
		"Explore the repository as needed, then produce a concrete, ordered implementation plan.",
		"Do not modify files and do not implement the task. The user will approve the plan before execution.",
	].join("\n");
}

function briefingPrompt(plan: string, executor: Model<Api>): string {
	return [
		"[SUBMODEL: BRIEFING]",
		`The user approved the plan below. Write a concise, self-contained execution brief for ${modelKey(executor)}.`,
		"Include the goal, concrete steps, files or areas to change, constraints, and how to verify the work.",
		"Do not implement anything yourself.",
		"",
		`Then call the ${TOOL_NAME} tool with the brief. Do not reply with the brief alone.`,
		"",
		"Approved plan:",
		plan,
	].join("\n");
}

const APPROVE_OPTION = "Yes, execute the plan";
const SAVE_OPTION = "Save the plan to a file and exit";
const REVISE_OPTION = "Revise the plan (with feedback)";
const CANCEL_OPTION = "No, cancel";

const DEFAULT_PLAN_FILE = "plan.md";

const PLAN_AGAIN_OPTION = "Plan again?";
const FOLLOW_UP_OPTION = "Another instruction to execution model";
const FINISH_OPTION = "Finish the submodel mode";

function revisionPrompt(feedback: string): string {
	return [
		"[SUBMODEL: PLAN REVISION]",
		"The user reviewed the plan and provided this feedback:",
		feedback,
		"",
		"Revise the plan accordingly using the latest repository state.",
		"Do not modify files or implement the task. Reply with the revised plan for approval.",
	].join("\n");
}

function retryPrompt(): string {
	return [
		"[SUBMODEL: RETRY]",
		"The user requested another attempt.",
		"Re-plan the task using the latest repository state and the previous execution and evaluation in this conversation.",
		"Do not modify files or implement the task. Reply with a revised plan for approval.",
	].join("\n");
}

function followUpPrompt(
	task: string,
	plan: string,
	brief: string,
	summary: string,
	instruction: string,
): string {
	return [
		"You are the execution model in a two-model workflow. The user reviewed the result of the previous run and sent a follow-up instruction for the current implementation.",
		"",
		"Original task:",
		task,
		"",
		"Approved plan:",
		plan,
		"",
		"Previous execution brief:",
		brief,
		"",
		"Previous execution summary:",
		summary,
		"",
		"Follow-up instruction:",
		instruction,
		"",
		"Work directly in the repository. Run relevant checks when available. Do not ask for clarification unless you are blocked.",
		"When finished, reply with a concise summary of what you changed, which files you touched, and which checks you ran.",
	].join("\n");
}

function evaluationMessage(result: ExecutorRunResult, after: string): string {
	if (result.error) {
		const summary = result.summary === "(no summary)" ? "" : `\n\n${result.summary}`;
		return [
			`Execution model failed: ${result.error}${summary}`,
			"",
			after,
		].join("\n");
	}

	return [
		"Execution model finished.",
		"",
		result.summary,
		"",
		after,
	].join("\n");
}

function executorPrompt(task: string, plan: string, brief: string): string {
	return [
		"You are the execution model in a two-model workflow. Implement the approved plan in the current workspace.",
		"",
		"Original task:",
		task,
		"",
		"Approved plan:",
		plan,
		"",
		"Execution brief:",
		brief,
		"",
		"Work directly in the repository. Run relevant checks when available. Do not ask for clarification unless you are blocked.",
		"When finished, reply with a concise summary of what you changed, which files you touched, and which checks you ran.",
	].join("\n");
}

export default function (pi: ExtensionAPI): void {
	let state: SubmodelState | undefined;
	let handlingSettled = false;

	const setToolActive = (active: boolean): void => {
		const tools = pi.getActiveTools();
		const hasTool = tools.includes(TOOL_NAME);

		if (active && !hasTool) {
			pi.setActiveTools([...tools, TOOL_NAME]);
		} else if (!active && hasTool) {
			pi.setActiveTools(tools.filter((name) => name !== TOOL_NAME));
		}
	};

	const updateStatus = (ctx: ExtensionContext): void => {
		if (!state) {
			ctx.ui.setStatus(STATUS_KEY, undefined);
			return;
		}
		ctx.ui.setStatus(STATUS_KEY, ctx.ui.theme.fg("accent", `submodel: ${state.phase}`));
	};

	const persistState = (run: SubmodelState | undefined, active: boolean): void => {
		pi.appendEntry<PersistedState>(STATE_ENTRY, {
			active,
			originalModel: run?.originalModel ? modelKey(run.originalModel) : undefined,
			originalThinkingLevel: run?.originalThinkingLevel,
		});
	};

	const finishRun = async (
		ctx: ExtensionContext,
		message: string,
		tone: "info" | "warning" | "error",
	): Promise<void> => {
		const run = state;
		if (!run) return;

		state = undefined;
		setToolActive(false);
		ctx.ui.setStatus(STATUS_KEY, undefined);

		if (run.originalModel && ctx.model && modelKey(ctx.model) === modelKey(run.plannerModel)) {
			const restored = await pi.setModel(run.originalModel);
			if (!restored) {
				ctx.ui.notify(`Could not restore ${modelKey(run.originalModel)}.`, "warning");
			} else {
				pi.setThinkingLevel(run.originalThinkingLevel);
			}
		}

		persistState(run, false);
		ctx.ui.notify(message, tone);
	};

	pi.registerCommand("submodel", {
		description: "Plan with one model, then execute with another",
		handler: async (args, ctx) => {
			if (state) {
				ctx.ui.notify("A /submodel workflow is already active.", "warning");
				return;
			}
			if (!ctx.hasUI) {
				ctx.ui.notify("/submodel needs an interactive UI.", "error");
				return;
			}
			if (!ctx.isIdle()) {
				ctx.ui.notify("Wait for the current run to finish before starting /submodel.", "warning");
				return;
			}

			const typedTask = args.trim();

			const configResult = readSubmodelConfig();
			if (configResult.error) {
				ctx.ui.notify(`Could not read ${CONFIG_PATH}: ${configResult.error}`, "warning");
			}

			const models = getSelectableModels(ctx);
			if (models.length === 0) {
				ctx.ui.notify("No models with configured credentials are available.", "error");
				return;
			}

			const configuredPlanner = findModel(models, configResult.config.plannerModel);
			const configuredExecutor = findModel(models, configResult.config.executorModel);

			if (configResult.config.plannerModel && !configuredPlanner) {
				ctx.ui.notify(
					`Configured planning model "${configResult.config.plannerModel}" is not available.`,
					"warning",
				);
			}
			if (configResult.config.executorModel && !configuredExecutor) {
				ctx.ui.notify(
					`Configured execution model "${configResult.config.executorModel}" is not available.`,
					"warning",
				);
			}

			const planner = await selectModel(
				ctx,
				"Planning model",
				models,
				configuredPlanner ?? ctx.model,
			);
			if (!planner) {
				ctx.ui.notify("/submodel cancelled.", "info");
				return;
			}

			const executor = await selectModel(
				ctx,
				"Execution model",
				models,
				configuredExecutor ?? ctx.model,
			);
			if (!executor) {
				ctx.ui.notify("/submodel cancelled.", "info");
				return;
			}

			const task = typedTask || (await ctx.ui.editor("Task to plan and execute:", ""))?.trim();
			if (!task) {
				ctx.ui.notify("No task provided.", "warning");
				return;
			}

			try {
				writeSubmodelConfig({
					plannerModel: modelKey(planner),
					executorModel: modelKey(executor),
				});
			} catch (error) {
				ctx.ui.notify(
					`Could not save ${CONFIG_PATH}: ${error instanceof Error ? error.message : String(error)}`,
					"warning",
				);
			}

			const originalModel = ctx.model;
			const originalThinkingLevel = pi.getThinkingLevel();
			state = {
				phase: "planning",
				task,
				plan: "",
				plannerModel: planner,
				executorModel: executor,
				originalModel,
				originalThinkingLevel,
				lastAssistantText: "",
				lastBrief: "",
				lastExecutionSummary: "",
				briefAttempts: 0,
			};

			persistState(state, true);
			setToolActive(false);

			const switched = await pi.setModel(planner);
			if (!switched) {
				await finishRun(ctx, `No authentication is configured for ${modelKey(planner)}.`, "error");
				return;
			}

			updateStatus(ctx);
			ctx.ui.notify(`Planning with ${modelKey(planner)}. Execution with ${modelKey(executor)}.`, "info");
			try {
				pi.sendUserMessage(planningPrompt(task, executor));
			} catch (error) {
				await finishRun(
					ctx,
					`Could not start planning: ${error instanceof Error ? error.message : String(error)}`,
					"error",
				);
			}
		},
	});

	const ExecuteParams = Type.Object({
		brief: Type.String({
			description: "Self-contained implementation brief for the execution model.",
		}),
	});

	pi.registerTool<typeof ExecuteParams, ExecuteDetails>({
		name: TOOL_NAME,
		label: "Submodel Execute",
		description: "Send an approved implementation brief to the selected execution model.",
		promptSnippet: "Run the execution model with an approved implementation brief",
		promptGuidelines: [
			`Use ${TOOL_NAME} only during the briefing step of a /submodel workflow, with a self-contained implementation brief.`,
		],
		parameters: ExecuteParams,
		defaultActive: false,
		executionMode: "sequential",

		async execute(_toolCallId, params, signal, onUpdate, ctx) {
			const run = state;
			if (!run || run.phase !== "briefing") {
				return {
					content: [
						{
							type: "text",
							text: `${TOOL_NAME} is only available while /submodel is waiting for an execution brief.`,
						},
					],
					details: {},
					isError: true,
				};
			}

			run.phase = "executing";
			run.lastBrief = params.brief;
			setToolActive(false);
			updateStatus(ctx);
			ctx.ui.notify(`Execution model ${modelKey(run.executorModel)} started.`, "info");
			onUpdate?.({
				content: [{ type: "text", text: "Execution model running..." }],
				details: { executorModel: modelKey(run.executorModel), exitCode: -1 },
			});

			const result = await runExecutor({
				cwd: ctx.cwd,
				model: modelKey(run.executorModel),
				prompt: executorPrompt(run.task, run.plan, params.brief),
				signal,
				onProgress: (text) => {
					onUpdate?.({
						content: [{ type: "text", text }],
						details: { executorModel: modelKey(run.executorModel), exitCode: -1 },
					});
				},
			});

			if (state !== run) {
				return {
					content: [{ type: "text", text: result.summary }],
					details: { executorModel: modelKey(run.executorModel), exitCode: result.exitCode },
				};
			}

			run.phase = "evaluating";
			run.lastAssistantText = "";
			run.lastExecutionSummary = result.summary;
			updateStatus(ctx);

			if (result.error) {
				const summary = result.summary === "(no summary)" ? "" : `\n\n${result.summary}`;
				return {
					content: [
						{
							type: "text",
							text: `Execution model failed: ${result.error}${summary}`,
						},
					],
					details: { executorModel: modelKey(run.executorModel), exitCode: result.exitCode },
					isError: true,
				};
			}

			return {
				content: [
					{
						type: "text",
						text: [
							"Execution model finished.",
							"",
							result.summary,
							"",
							"Inspect the actual changes, run any needed checks, and evaluate whether the implementation satisfies the approved plan.",
							"Report what is done, what remains, and any problems.",
						].join("\n"),
					},
				],
				details: { executorModel: modelKey(run.executorModel), exitCode: result.exitCode },
			};
		},
	});

	pi.on("message_end", async (event) => {
		if (!state || event.message.role !== "assistant") return;
		const text = getAssistantText(event.message);
		if (text) state.lastAssistantText = text;
	});

	pi.on("agent_settled", async (event, ctx) => {
		if (!state || handlingSettled) return;

		handlingSettled = true;
		try {
			if (event.aborted) {
				await finishRun(ctx, "/submodel stopped.", "warning");
				return;
			}

			if (state.phase === "planning") {
				const plan = state.lastAssistantText.trim();
				if (!plan) {
					await finishRun(ctx, "The planning model did not produce a plan.", "warning");
					return;
				}

				state.plan = plan;
				state.lastAssistantText = "";

				const choice = await ctx.ui.select("Approve plan?", [
					APPROVE_OPTION,
					SAVE_OPTION,
					REVISE_OPTION,
					CANCEL_OPTION,
				]);

				if (choice === SAVE_OPTION) {
					const input = await ctx.ui.input(
						`File name to save the plan to (blank for ${DEFAULT_PLAN_FILE}):`,
						DEFAULT_PLAN_FILE,
					);
					if (input === undefined) {
						await finishRun(ctx, "/submodel cancelled. The plan was not saved.", "info");
						return;
					}

					const filename = input.trim() || DEFAULT_PLAN_FILE;
					try {
						const path = savePlanFile(ctx.cwd, filename, state.plan);
						await finishRun(ctx, `Saved the plan to ${path}. /submodel finished.`, "info");
					} catch (error) {
						await finishRun(
							ctx,
							`Could not save the plan: ${error instanceof Error ? error.message : String(error)}`,
							"error",
						);
					}
					return;
				}

				if (choice === REVISE_OPTION) {
					const feedback = (await ctx.ui.editor("Feedback on the plan (blank to cancel):", ""))?.trim();
					if (!feedback) {
						await finishRun(ctx, "/submodel cancelled. The plan was not executed.", "info");
						return;
					}

					pi.sendUserMessage(revisionPrompt(feedback));
					return;
				}

				if (choice !== APPROVE_OPTION) {
					await finishRun(ctx, "/submodel cancelled. The plan was not executed.", "info");
					return;
				}

				state.phase = "briefing";
				setToolActive(true);
				updateStatus(ctx);
				pi.sendUserMessage(briefingPrompt(state.plan, state.executorModel));
				return;
			}

			if (state.phase === "briefing") {
				if (state.briefAttempts > 0) {
					await finishRun(ctx, "The planning model did not call submodel_execute.", "warning");
					return;
				}

				state.briefAttempts += 1;
				state.lastAssistantText = "";
				ctx.ui.notify("The planning model did not call submodel_execute. Asking again.", "warning");
				pi.sendUserMessage(
					`You did not call ${TOOL_NAME}. Call ${TOOL_NAME} now with a concise, self-contained execution brief for the approved plan. Do not implement anything yourself.`,
				);
				return;
			}

			if (state.phase === "evaluating") {
				const run = state;
				const choice = await ctx.ui.select("Submodel: next step", [
					PLAN_AGAIN_OPTION,
					FOLLOW_UP_OPTION,
					FINISH_OPTION,
				]);

				if (choice === PLAN_AGAIN_OPTION) {
					state.phase = "planning";
					state.plan = "";
					state.lastAssistantText = "";
					state.lastBrief = "";
					state.lastExecutionSummary = "";
					state.briefAttempts = 0;
					setToolActive(false);
					updateStatus(ctx);
					pi.sendUserMessage(retryPrompt());
					return;
				}

				if (choice === FOLLOW_UP_OPTION) {
					const instruction = (
						await ctx.ui.editor("Instruction for the execution model:", "")
					)?.trim();
					if (!instruction) {
						await finishRun(ctx, "/submodel finished.", "info");
						return;
					}

					run.phase = "executing";
					run.lastAssistantText = "";
					updateStatus(ctx);
					ctx.ui.notify(`Execution model ${modelKey(run.executorModel)} started.`, "info");

					const result = await runExecutor({
						cwd: ctx.cwd,
						model: modelKey(run.executorModel),
						prompt: followUpPrompt(
							run.task,
							run.plan,
							run.lastBrief,
							run.lastExecutionSummary,
							instruction,
						),
					});

					if (state !== run) return;

					run.phase = "evaluating";
					run.lastExecutionSummary = result.summary;
					updateStatus(ctx);
					pi.sendUserMessage(
						evaluationMessage(
							result,
							"Inspect the actual changes, run any needed checks, and evaluate whether the implementation satisfies both the approved plan and the follow-up instruction. Report what is done, what remains, and any problems.",
						),
					);
					return;
				}

				await finishRun(ctx, "/submodel finished.", "info");
				return;
			}

			await finishRun(ctx, "/submodel was interrupted while executing.", "warning");
		} catch (error) {
			await finishRun(
				ctx,
				`/submodel failed: ${error instanceof Error ? error.message : String(error)}`,
				"error",
			);
		} finally {
			handlingSettled = false;
		}
	});

	pi.on("session_start", async (_event, ctx) => {
		state = undefined;
		setToolActive(false);
		ctx.ui.setStatus(STATUS_KEY, undefined);

		let persisted: PersistedState | undefined;
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type === "custom" && entry.customType === STATE_ENTRY && isPersistedState(entry.data)) {
				persisted = entry.data;
			}
		}

		if (!persisted?.active) return;

		if (persisted.originalModel) {
			const model = findModel(ctx.modelRegistry.getAvailable(), persisted.originalModel);
			if (model) {
				const restored = await pi.setModel(model);
				if (!restored) {
					ctx.ui.notify(`Could not restore ${persisted.originalModel}.`, "warning");
				} else if (isThinkingLevel(persisted.originalThinkingLevel)) {
					pi.setThinkingLevel(persisted.originalThinkingLevel);
				}
			} else {
				ctx.ui.notify(
					`Previous planning model ${persisted.originalModel} is no longer available.`,
					"warning",
				);
			}
		}

		pi.appendEntry<PersistedState>(STATE_ENTRY, { active: false });
		ctx.ui.notify("A previous /submodel workflow was interrupted; restored the original model.", "warning");
	});

	pi.on("session_shutdown", async () => {
		state = undefined;
	});
}
