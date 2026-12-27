import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import { promptTitle } from "@t3tools/client-runtime/state/subagentRuntime";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isOrchestrationV2WorkActive,
  latestProviderTurnForAttempt,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import { normalizeModelSlug } from "@t3tools/shared/model";
import * as DateTime from "effect/DateTime";
import { msg, type M } from "gt-react";
import { currentTask, remoteStopState } from "./ensembleStop";

/** What the ensemble page reads of the lead's chat and of each agent's chat. */
export type EnsembleChat = Pick<
  ThreadStructure,
  | "messages"
  | "subagents"
  | "runs"
  | "runtimeRequests"
  | "turnItems"
  | "checkpoints"
  | "providerTurns"
> &
  Partial<Pick<ThreadStructure, "attempts">> & { readonly historyIncomplete?: boolean };
export type EnsembleTask = OrchestrationV2Subagent;

export interface PlannedPart {
  readonly title: string;
  readonly brief: string;
}

export type EnsembleMemberState = "working" | "again" | "held" | "done" | "failed" | "stopped";

type Verification = "complete" | "partial" | "blocked" | "unconfirmed" | "outdated";

export interface EnsembleMember {
  /** The agent's chat, or its task while it has no chat here. */
  readonly key: string;
  readonly threadId: ThreadId | null;
  readonly title: string;
  readonly checker: boolean;
  /** Retain earlier assignments for history, costs and interruption. */
  readonly earlier?: boolean;
  readonly roleUnknown?: boolean;
  readonly modelWarning?: ModelWarning | null;
  readonly missingAnswer?: boolean;
  /** The child started another run before its task arrived in the lead's projection. */
  readonly childActive?: boolean;
  /** The first line of the latest task. */
  readonly brief: string;
  /** What the agent answered to its latest task. */
  readonly report: string | null;
  /** The number a checker put in its `Problems: N` line. */
  readonly problems: number | null;
  /** Coverage of a finished check, independent of how many defects it found. */
  readonly verification: Verification | null;
  readonly state: EnsembleMemberState;
  /** Oldest first: the first task, then each one the lead sent after it. */
  readonly tasks: ReadonlyArray<EnsembleTask>;
}

export type EnsembleParty = "you" | "lead" | { readonly member: string };

export interface EnsembleMessage {
  readonly key: string;
  readonly at: number;
  readonly from: EnsembleParty;
  readonly to: EnsembleParty;
  readonly text: string;
}

const MAX_PLANNED_PARTS = 6;
const MAX_EXCERPT_LENGTH = 280;

const ENSEMBLE_COMMAND = /^\s*[/$]ensemble\b[ \t]*/iu;
const ROLE_FILE = /\bensemble\/(?:worker|checker)\.md\b/iu;
const CHECKER_FILE = /\bensemble\/checker\.md\b/iu;
const PROBLEMS_LINE = /^[\t *_#]*problems[\t *_]*:[\t *_]*(\d+)[\t *_]*(?:\r?\n|$)/iu;
const VERIFICATION_LINE = /^verification:[ \t]*(complete|partial|blocked)[ \t]*(?:\r?\n|$)/iu;
/** The line T3 Code puts before a task that names a role. */
const ROLE_LINE = /^act as the \w+ sub-agent for this task\.\s*$/iu;
/** The result T3 Code writes for a task that ended without an answer. */
const NO_ANSWER =
  /^child task (?:ended with status \w+|completed without an assistant result)\.(?:\s|$)/iu;
// T3's withExecutedModelNote prefixes even a successful report, before any stop notice.
const MODEL_NOTE =
  /^Requested model ([^;\r\n]+); the provider reported running ([^\r\n]+?)\.(?:\s+|$)/u;
/** A blank line, or a line break before a list item. */
const PARAGRAPH_END = /\n\s*\n|\n(?=\s*(?:[-*]|\d+[.)])\s)/u;
const PLAN_ITEM = /^\s*(?:\d+[.)]|[-*])\s+\*\*(.+?)\*\*\s*[:—–-]?\s*(\S.*)$/u;

/** Markdown as one plain paragraph. */
function plainText(markdown: string): string {
  return markdown
    .replace(/```[^\n]*\n[\s\S]*?(?:```|$)/gu, " ")
    .replace(/!?\[([^\]]*)\]\([^)\s]*\)/gu, "$1")
    .replace(/^\s*(?:#{1,6}|>|[-*])\s+/gmu, "")
    .replace(/\*\*|__|`/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

const SNAPSHOT_LINE = /^Snapshot: ([0-9a-f]{64})[ \t]*\r?$/mu;
const CHECK_LINE = /^Check: ([a-zA-Z0-9_./:@+=,-]+(?: [a-zA-Z0-9_./:@+=,-]+)*)\r?$/mu;
// Codex may serialize a single invocation as an explicitly quoted login-shell command.
// Do not strip arbitrary prefixes, pipelines or trailing shell operations.
const SHELL = /^(?:\/(?:usr\/)?bin\/)?(?:zsh|bash|sh) -(?:l?c) (['"])([^'"\n]+)\1$/u;
const GUARD =
  /^python3 -I (?:\/[\w@+-][\w.@+-]*)+\/\.local\/share\/copse\/ensemble-guard\.py verify ([0-9a-f]{64}) -- (.+)$/u;

export function guardCommand(input: string) {
  const text = input.trim();
  return GUARD.exec(SHELL.exec(text)?.[2] ?? text);
}

export function incompleteHistory(chat: Pick<EnsembleChat, "turnItems" | "historyIncomplete">) {
  return (
    chat.historyIncomplete === true ||
    chat.turnItems.some((item) => item.deferredWork !== undefined)
  );
}

type Run = EnsembleChat["runs"][number];

// A queued run keeps its original ordinal even if it executes after a later request.
const eventTime = (at: DateTime.Utc | null) =>
  at === null ? Infinity : DateTime.toEpochMillis(at);

function executionOrder(a: Run, b: Run) {
  return (
    eventTime(a.completedAt) - eventTime(b.completedAt) ||
    eventTime(a.startedAt) - eventTime(b.startedAt) ||
    0
  );
}

// restart_active replaces the attempt while retaining the run and its old turn items.
function belongsToAttempt(
  chat: Pick<EnsembleChat, "providerTurns">,
  run: Run,
  item: EnsembleChat["turnItems"][number],
) {
  if (run.activeAttemptId == null) return item.providerTurnId == null;
  return chat.providerTurns.some(
    (turn) =>
      turn.id === item.providerTurnId &&
      turn.runAttemptId === run.activeAttemptId &&
      !turn.promptDropped,
  );
}

function observedCheck(
  chat: EnsembleChat | undefined,
  run: Run | undefined,
  prompt: string,
  digest: string | undefined,
) {
  if (
    !chat ||
    incompleteHistory(chat) ||
    !run ||
    !digest ||
    run.status !== "completed" ||
    run.completedAt === null ||
    chat.runs.some((other) => other !== run && executionOrder(other, run) >= 0) ||
    SNAPSHOT_LINE.exec(prompt)?.[1] !== digest
  )
    return null;
  const expected = CHECK_LINE.exec(prompt)?.[1];
  if (!expected) return null;
  // Older rows can be appended on expansion. Their ordinal preserves execution order.
  let last: EnsembleChat["turnItems"][number] | undefined;
  for (const item of chat.turnItems) {
    if (item.runId !== run.id || (item.type !== "file_change" && item.type !== "command_execution"))
      continue;
    if (!last || !(item.ordinal < last.ordinal)) last = item;
  }
  if (
    last?.type !== "command_execution" ||
    last.status !== "completed" ||
    last.completedAt === null ||
    !belongsToAttempt(chat, run, last)
  )
    return null;
  const command = guardCommand(last.input);
  if (command?.[1] !== digest || command[2] !== expected) return null;
  if (last.exitCode !== undefined)
    return last.exitCode === 0 && !last.outputIndicatesFailure ? last.completedAt : null;
  // With no exit code T3 guesses from stdout, including names of passing tests
  // such as "returns ENOENT". The guard emits its receipt only after success.
  // Older helpers wrote diagnostics to stderr. Claude appends that stream after stdout.
  // Accept only the matching final receipt and narrowly recognized trailing Node warnings.
  if (!last.output || last.outputOmitted) return null;
  const lines = last.output.trimEnd().split(/\r?\n/u);
  const marker = lines.findLastIndex((line) => line.startsWith("Verified snapshot "));
  const verified =
    marker >= 0 &&
    lines[marker] === "Verified snapshot " + digest &&
    lines
      .slice(marker + 1)
      .every((line) =>
        /^(?:\(node:\d+\) (?:\[[\w_]+\] )?\w*Warning: .*|\(Use .+--trace-warnings .+ to show where the warning was created\)|\s*)$/u.test(
          line,
        ),
      );
  return verified ? last.completedAt : null;
}

function checkerReport(text: string) {
  const count = PROBLEMS_LINE.exec(text.trimStart());
  if (!count) return { problems: null, verification: "unconfirmed" as const, body: text };
  const body = text.trimStart().slice(count[0].length);
  const coverage = VERIFICATION_LINE.exec(body);
  const details = body.slice(coverage?.[0].length ?? 0).trim();
  const snapshot = coverage ? SNAPSHOT_LINE.exec(details) : null;
  const evidence = snapshot?.index === 0 ? details.slice(snapshot[0].length).trim() : details;
  const problems = Number(count[1]);
  const level = coverage?.[1]?.toLowerCase();
  const verification: Verification =
    Number.isSafeInteger(problems) &&
    plainText(evidence) &&
    !PROBLEMS_LINE.test(evidence) &&
    !VERIFICATION_LINE.test(evidence) &&
    (level === "complete" || level === "partial" || level === "blocked")
      ? level
      : "unconfirmed";
  return {
    problems: Number.isSafeInteger(problems) ? problems : null,
    verification,
    body: evidence,
    digest: snapshot?.index === 0 ? snapshot[1] : undefined,
  };
}

/** The opening paragraph, cut at a word. One that ends in a colon brings what it announces. */
export function excerpt(markdown: string): string {
  let text = "";
  for (const block of checkerReport(markdown).body.split(PARAGRAPH_END)) {
    text = `${text} ${plainText(block)}`.trim();
    if (text.length > 0 && !text.endsWith(":")) break;
  }
  if (text.length <= MAX_EXCERPT_LENGTH) return text;
  const cut = text.lastIndexOf(" ", MAX_EXCERPT_LENGTH);
  return `${text.slice(0, cut > 0 ? cut : MAX_EXCERPT_LENGTH)}…`;
}

/** The parts a lead's message lists as `1. **Title**: what to do`. */
export function plannedParts(markdown: string): ReadonlyArray<PlannedPart> {
  const parts = markdown.split("\n").flatMap((line) => {
    const match = PLAN_ITEM.exec(line);
    if (match === null) return [];
    return [{ title: plainText(match[1]!).replace(/[:.]$/u, ""), brief: plainText(match[2]!) }];
  });
  return parts.length >= 2 && parts.length <= MAX_PLANNED_PARTS ? parts : [];
}

/** A question as plain paragraphs, without the parts of a plan, which have cards of their own. */
export function questionText(markdown: string): string {
  const text =
    plannedParts(markdown).length === 0
      ? markdown
      : markdown
          .split("\n")
          .filter((line) => !PLAN_ITEM.test(line))
          .join("\n");
  return text
    .split(/\n\s*\n/u)
    .map(plainText)
    .filter((paragraph) => paragraph.length > 0)
    .join("\n\n");
}

/** The task's first line of its own, after the lines that only name a role. */
export function taskBrief(prompt: string): string {
  const line = prompt
    .split("\n")
    .filter((candidate) => !ROLE_FILE.test(candidate) && !ROLE_LINE.test(candidate.trim()))
    .map(plainText)
    .find((candidate) => candidate.length > 0);
  return line === undefined ? "" : excerpt(line);
}

/** What the user wrote, here or through a program of theirs: not another agent, and not a notice. */
const isUserMessage = (message: EnsembleChat["messages"][number]) =>
  message.role === "user" &&
  message.senderThreadId === undefined &&
  message.linkedSender === undefined &&
  message.creationSource !== "server" &&
  message.creationSource !== "provider" &&
  message.notification === undefined &&
  message.delegatedCompletion === undefined &&
  message.idleCompaction === undefined;

const withoutCommand = (text: string) => text.replace(ENSEMBLE_COMMAND, "");

const ownTasks = (chat: Pick<EnsembleChat, "subagents">) =>
  chat.subagents.filter((task) => task.origin === "app_owned");

/** Whether the ensemble skill leads this chat. */
export function isEnsembleChat(chat: Pick<EnsembleChat, "messages" | "subagents">): boolean {
  return (
    chat.messages.some(
      (message) => isUserMessage(message) && ENSEMBLE_COMMAND.test(message.text),
    ) || ownTasks(chat).some((task) => ROLE_FILE.test(task.prompt))
  );
}

/** Whether the chat has a team to show: the skill leads it, or it gave work to other agents. */
export const hasEnsemble = (chat: Pick<EnsembleChat, "messages" | "subagents">): boolean =>
  ownTasks(chat).length > 0 || isEnsembleChat(chat);

function memberState(tasks: ReadonlyArray<EnsembleTask>): EnsembleMemberState {
  const current = currentTask(tasks);
  const { status } = current;
  if (status === "idle") return "held";
  if (isOrchestrationV2WorkActive(status)) return tasks.indexOf(current) > 0 ? "again" : "working";
  if (status === "failed") return "failed";
  return status === "cancelled" || status === "interrupted" ? "stopped" : "done";
}

/** What an agent said since it was last written to. */
export function latestWords(chat: Pick<EnsembleChat, "messages">): string | null {
  const last = chat.messages.findLast(
    (message) => message.role === "user" || message.text.trim().length > 0,
  );
  return last?.role === "assistant" ? excerpt(last.text) || null : null;
}

/** The agent's last words in a run, once the run has ended. */
function runReport(chat: Pick<EnsembleChat, "messages" | "turnItems" | "providerTurns">, run: Run) {
  if (run.completedAt === null) return null;
  // T3 can deliver commentary and the answer at the same timestamp. The message
  // array breaks ties by ID; turn items carry the actual execution order.
  let last: Extract<EnsembleChat["turnItems"][number], { type: "assistant_message" }> | undefined;
  for (const item of chat.turnItems) {
    if (
      item.type !== "assistant_message" ||
      item.runId !== run.id ||
      item.streaming ||
      (item.status != null && item.status !== "completed") ||
      item.delivery === "async" ||
      (item.phase !== undefined && item.phase !== "final_answer")
    )
      continue;
    if (!belongsToAttempt(chat, run, item)) continue;
    if (!last || item.ordinal > last.ordinal) last = item;
  }
  const matches = (message: EnsembleChat["messages"][number]) =>
    message.role === "assistant" && message.runId === run.id && message.text.trim().length > 0;
  if (last) {
    const answer = chat.messages.find(
      (message) => message.id === last.messageId && matches(message),
    );
    if (answer) return answer;
  }
  // A bare message has no provider turn, so cannot prove which attempt sent it.
  return run.activeAttemptId == null ? (chat.messages.findLast(matches) ?? null) : null;
}

function taskResult({ result }: EnsembleTask) {
  const body = result?.trimStart().replace(MODEL_NOTE, "");
  return !body || NO_ANSWER.test(body) ? null : body;
}

interface ModelWarning {
  readonly requested: string;
  readonly actual: string;
  readonly source: string;
}

export function modelWarningText({ requested, actual, source }: ModelWarning, resolve?: M) {
  if (!resolve) return source;
  return resolve(msg`Requested ${{ requested }}. The provider reported running ${{ actual }}.`);
}

function modelWarning(task: EnsembleTask, chat?: EnsembleChat, run?: Run) {
  const note = MODEL_NOTE.exec(task.result?.trimStart() ?? "");
  const requested =
    task.modelSelection?.model ?? task.model ?? run?.modelSelection?.model ?? note?.[1];
  const expected = normalizeModelSlug(requested, task.driver);
  if (!expected || !requested) return null;
  // Some providers append an effort suffix, which T3 accepts as the same model.
  const turn = latestProviderTurnForAttempt(chat?.providerTurns ?? [], run?.activeAttemptId);
  for (const actual of [
    task.executedModel,
    turn?.promptDropped ? undefined : turn?.model,
    note?.[2],
  ]) {
    const model = normalizeModelSlug(actual, task.driver);
    if (!actual || !model || model === expected) continue;
    if (
      model.startsWith(expected) &&
      /^-(?:minimal|low|medium|high|xhigh|max)$/u.test(model.slice(expected.length))
    )
      continue;
    const source = note?.[2] === actual ? note[0].trim() : requested + " → " + actual;
    return { requested, actual, source };
  }
  return null;
}

/** Only expand a compacted report from the run belonging to this task. */
function memberWords(tasks: ReadonlyArray<EnsembleTask>, chat: EnsembleChat | undefined) {
  const latest = currentTask(tasks);
  const result = latest.completedAt === null ? null : taskResult(latest);
  if (chat === undefined) return { prompt: latest.prompt, result, run: undefined };
  // Restarts can continue an untagged original run without creating a new task.
  // Keep the assignment from the original message and the evidence from its last attempt.
  const owned = new Set<string>();
  let assignment: Run | undefined;
  let run: Run | undefined;
  for (const candidate of chat.runs.toSorted(executionOrder)) {
    const parent =
      candidate.restartContinuationOfRunId ??
      candidate.manualContinuationOfRunId ??
      candidate.usageLimitContinuationOfRunId;
    const initial =
      candidate === chat.runs[0] &&
      latest === tasks[0] &&
      parent === undefined &&
      candidate.startedAt !== null &&
      latest.startedAt !== null &&
      DateTime.toEpochMillis(candidate.startedAt) >= DateTime.toEpochMillis(latest.startedAt);
    const belongs =
      candidate.delegatedTaskId !== undefined
        ? candidate.delegatedTaskId === latest.id
        : initial || (parent !== undefined && owned.has(parent));
    if (!belongs) continue;
    owned.add(candidate.id);
    assignment ??= candidate;
    run = candidate;
  }
  const sent = assignment
    ? chat.messages.find((message) => message.id === assignment.userMessageId)
    : tasks.length === 1 &&
      chat.messages.find(
        (message) => message.role === "user" && message.senderThreadId === latest.threadId,
      );
  const prompt = (sent && sent.text) || latest.prompt;
  if (!run || latest.completedAt === null || (latest.result?.trim() && result === null)) {
    return { prompt, result, run };
  }
  // T3 summarizes by run ID. On a restart the old answer may still be the
  // latest message in that run, even after a new command completed.
  const activeRun = run;
  if (
    activeRun.activeAttemptId != null &&
    (chat.attempts?.some(
      (attempt) =>
        attempt.runId === activeRun.id &&
        (attempt.id !== activeRun.activeAttemptId || attempt.attemptOrdinal > 1),
    ) ||
      chat.turnItems.some(
        (item) =>
          item.runId === activeRun.id &&
          (item.type === "assistant_message" || item.type === "command_execution") &&
          !belongsToAttempt(chat, activeRun, item),
      ))
  ) {
    return { prompt, result: runReport(chat, activeRun)?.text ?? null, run };
  }
  // The task summary can arrive before the child chat catches up to the final answer.
  if (result && !latest.resultOmitted && PROBLEMS_LINE.test(result.trimStart())) {
    return { prompt, result, run };
  }
  return { prompt, result: runReport(chat, run)?.text ?? result, run };
}

type EditHistory = Partial<Pick<EnsembleChat, "turnItems" | "checkpoints" | "runs">>;

function latestEdit(chat: EditHistory): number {
  let last = -Infinity;
  const changedIds = new Set<string>();
  const changedOrdinals = new Set<number>();
  for (const checkpoint of chat.checkpoints ?? []) {
    if (checkpoint.status !== "ready" || !(checkpoint.files.length || checkpoint.filesTotal?.count))
      continue;
    if (checkpoint.runId != null) changedIds.add(checkpoint.runId);
    else if (checkpoint.appRunOrdinal != null) changedOrdinals.add(checkpoint.appRunOrdinal);
  }
  for (const item of chat.turnItems ?? []) {
    // The guard may have tested an intermediate tree. Even an empty final
    // checkpoint cannot prove that a later shell command preserved that tree.
    if (item.type === "command_execution") {
      const isolated = guardCommand(item.input);
      if (!isolated || !CHECK_LINE.test("Check: " + isolated[2]))
        last = Math.max(last, eventTime(item.completedAt));
    } else if (item.type === "file_change" && item.status !== "failed") {
      last = Math.max(last, eventTime(item.completedAt));
    } else if (
      item.type === "checkpoint" &&
      item.status === "completed" &&
      item.runId != null &&
      (item.files.length || item.filesTotal?.count)
    ) {
      changedIds.add(item.runId);
    }
  }
  // Capture may be delayed. Keep changed runs with no separate edit event.
  for (const run of chat.runs ?? []) {
    if (
      run.status !== "rolled_back" &&
      run.startedAt &&
      (changedIds.has(run.id) || changedOrdinals.has(run.ordinal))
    )
      last = Math.max(last, DateTime.toEpochMillis(run.startedAt));
  }
  return last;
}

/** A follow-up to an older checker can be newer than the last checker thread. */
export function latestChecker(members: ReadonlyArray<EnsembleMember>): EnsembleMember | undefined {
  let latest: EnsembleMember | undefined;
  let time = -Infinity;
  for (const member of members) {
    if (!member.checker || member.earlier) continue;
    const task = currentTask(member.tasks);
    const end = member.childActive ? Infinity : eventTime(task.completedAt);
    if (end > time || (end === time && memberTone(member) !== "done")) {
      latest = member;
      time = end;
    }
  }
  return latest;
}

type PlanHistory = Partial<
  Pick<EnsembleChat, "runs" | "messages" | "turnItems" | "runtimeRequests" | "subagents">
>;

/** A queued invocation only takes over when it actually starts. Older pages can arrive last. */
export function ensemblePlan(chat: PlanHistory) {
  let start = -Infinity;
  const proposals: {
    at: number;
    ordinal: number;
    open: boolean;
    marked: boolean;
    request: boolean;
    parts: readonly PlannedPart[];
  }[] = [];
  const marked = (text: string) => /^Ensemble[ \t]*\r?\n/u.test(text.trimStart());
  for (const message of chat.messages ?? []) {
    if (isUserMessage(message) && ENSEMBLE_COMMAND.test(message.text)) {
      const run = chat.runs?.find((r) => r.userMessageId === message.id || r.id === message.runId);
      if (run && (run.startedAt === null || run.status === "rolled_back")) continue;
      start = Math.max(start, DateTime.toEpochMillis(run?.startedAt ?? message.createdAt));
    } else if (message.role === "assistant") {
      const parts = plannedParts(message.text);
      if (parts.length)
        proposals.push({
          at: DateTime.toEpochMillis(message.createdAt),
          ordinal: 0,
          open: false,
          marked: marked(message.text),
          request: false,
          parts,
        });
    }
  }
  for (const item of chat.turnItems ?? []) {
    if (item.type !== "user_input_request") continue;
    const parts = item.questions.flatMap((q) => plannedParts(q.question));
    if (!parts.length) continue;
    const asked =
      item.startedAt ?? chat.runtimeRequests?.find((r) => r.id === item.requestId)?.createdAt;
    const at = asked ? DateTime.toEpochMillis(asked) : -Infinity;
    proposals.push({
      marked: item.questions.some((q) => marked(q.question)),
      request: true,
      at,
      ordinal: item.ordinal,
      open: isOrchestrationV2WorkActive(item.status),
      parts,
    });
  }
  proposals.sort((a, b) => b.at - a.at || b.ordinal - a.ordinal);
  const explicit = proposals.find((p) => p.marked && p.at >= start);
  if (explicit) return { start: explicit.at, proposal: explicit, authoritative: true };

  // Old briefs had no heading. Accept revisions up to the first assignment,
  // then keep that plan through questions and summaries in the same invocation.
  const invoked = start !== -Infinity;
  const firstRequest = proposals.findLast((p) => p.request && p.at >= start);
  if (!invoked && firstRequest) start = firstRequest.at;
  let first = Infinity;
  for (const task of chat.subagents ?? []) {
    if (task.origin !== "app_owned" || !task.startedAt) continue;
    const time = DateTime.toEpochMillis(task.startedAt);
    if (time >= start) first = Math.min(first, time);
  }
  const eligible = proposals.filter((p) => p.at >= start && p.at <= first);
  const proposal = eligible.find((p) => p.request) ?? eligible[0];
  if (proposal?.request) start = Math.max(start, proposal.at);
  const assignedRoles = chat.subagents?.some(
    (task) => task.origin === "app_owned" && ROLE_FILE.test(task.prompt),
  );
  return { start, proposal, authoritative: invoked || !!proposal?.request || !!assignedRoles };
}

function earlierTask(task: EnsembleTask, start: number) {
  const time = task.startedAt ?? task.completedAt;
  return time != null && DateTime.toEpochMillis(time) < start;
}

export function visibleMember(member: EnsembleMember) {
  return (
    !member.earlier ||
    isMemberActive(member) ||
    member.state === "held" ||
    remoteStopState(member.tasks) !== null
  );
}

/** The agents the lead gave work to, in the order they started. */
export function ensembleMembers(
  chat: Pick<EnsembleChat, "subagents" | "historyIncomplete"> & EditHistory & PlanHistory,
  chats: ReadonlyMap<string, EnsembleChat> = new Map(),
  { start } = ensemblePlan(chat),
): ReadonlyArray<EnsembleMember> {
  const byKey = new Map<string, EnsembleTask[]>();
  for (const task of ownTasks(chat)) {
    const key = task.childThreadId ?? task.remoteChild?.threadId ?? task.id;
    const tasks = byKey.get(key);
    if (tasks === undefined) byKey.set(key, [task]);
    else tasks.push(task);
  }
  const partial =
    incompleteHistory({
      historyIncomplete: chat.historyIncomplete === true,
      turnItems: chat.turnItems ?? [],
    }) ||
    [...byKey].some(([key, tasks]) => {
      const task = currentTask(tasks);
      if (task.completedAt && DateTime.toEpochMillis(task.completedAt) < start) return false;
      const child = chats.get(key);
      return !child || incompleteHistory(child);
    });
  // A successful guard checks the snapshot again after the command. It covers
  // earlier edits, including ones made while the assignment was queued.
  const checkedAt = new Map<string, number>();
  const members = [...byKey].map(([key, tasks]): EnsembleMember => {
    const summary = currentTask(tasks);
    const earlier = earlierTask(summary, start);
    const assigned =
      earlier || start === -Infinity ? tasks : tasks.filter((task) => !earlierTask(task, start));
    const first = assigned[0]!;
    const memberChat = chats.get(key);
    const { prompt, result, run } = memberWords(tasks, memberChat);
    // T3 can drop a finished task's prompt before its child chat is available.
    const roles = [
      ...assigned.map((task) => task.prompt),
      ...(memberChat?.messages ?? [])
        .filter(
          (message) =>
            message.role === "user" &&
            (earlier || start === -Infinity || DateTime.toEpochMillis(message.createdAt) >= start),
        )
        .map((message) => message.text),
    ];
    const compact = first.promptOmitted || !first.prompt;
    const roleMissing = compact && !roles.some((text) => ROLE_FILE.test(text));
    const compactCount = summary.resultOmitted
      ? /^problems:\s*(\d+)\s+verification:/iu.exec(summary.result?.trimStart() ?? "")?.[1]
      : undefined;
    const checker =
      roles.some((text) => CHECKER_FILE.test(text)) ||
      (roleMissing &&
        (compactCount !== undefined || PROBLEMS_LINE.test(result?.trimStart() ?? "")));
    const roleUnknown = roleMissing && !checker;
    const end = summary.completedAt;
    const childActive =
      end !== null &&
      memberChat?.runs.some(
        (run) =>
          run.startedAt !== null &&
          run.completedAt === null &&
          DateTime.toEpochMillis(run.startedAt) > DateTime.toEpochMillis(end),
      ) === true;
    const state = childActive ? "again" : memberState(tasks);
    const warning = modelWarning(summary, memberChat, run);
    const check = checker && state === "done" ? checkerReport(result ?? "") : null;
    const needsGuard = check?.verification === "complete" && check.problems === 0;
    const verified =
      needsGuard && !partial && !warning
        ? observedCheck(memberChat, run, prompt, check.digest)
        : null;
    if (verified) checkedAt.set(key, DateTime.toEpochMillis(verified));
    return {
      key,
      threadId: first.childThreadId,
      title: formatSubagentDisplayTitle(first.title?.trim() || promptTitle(first.prompt) || key),
      checker,
      roleUnknown,
      modelWarning: warning,
      missingAnswer: !checker && state === "done" && !result?.trim(),
      earlier,
      brief: taskBrief(prompt),
      childActive,
      report: childActive || result === null ? null : excerpt(result) || null,
      problems:
        check?.problems ??
        (check && compactCount && Number.isSafeInteger(Number(compactCount))
          ? Number(compactCount)
          : null),
      verification: needsGuard && !verified ? "unconfirmed" : (check?.verification ?? null),
      state,
      tasks,
    };
  });
  // A worker can be sent back for fixes in the same thread after a successful review.
  let lastWork = latestEdit(chat);
  for (const member of members) {
    const child = chats.get(member.key);
    if (child) lastWork = Math.max(lastWork, latestEdit(child));
    if (member.childActive) lastWork = Infinity;
    if (member.checker) continue;
    const end = currentTask(member.tasks).completedAt;
    lastWork = end === null ? Infinity : Math.max(lastWork, DateTime.toEpochMillis(end));
  }
  return members.map((member) => {
    const start = currentTask(member.tasks).startedAt;
    const checked = checkedAt.get(member.key) ?? (start && DateTime.toEpochMillis(start));
    return member.verification !== null && checked !== null && lastWork > checked
      ? { ...member, verification: "outdated" }
      : member;
  });
}

/** Completion of a chat alone says nothing about the quality of the result. */
export function memberTone(member: EnsembleMember) {
  if (isMemberActive(member)) return "working";
  if (member.state === "stopped" || member.state === "held") return "idle";
  if (member.state === "failed" || (member.problems ?? 0) > 0) return "failed";
  if (member.roleUnknown || member.modelWarning || member.missingAnswer) return "unverified";
  if (member.checker && (member.verification !== "complete" || member.problems !== 0))
    return "unverified";
  return "done";
}

export const isMemberActive = (member: Pick<EnsembleMember, "state">): boolean =>
  member.state === "working" || member.state === "again";

/** Parts of the lead's plan that no agent has started. */
export function waitingParts(
  chat: PlanHistory,
  members: ReadonlyArray<
    Pick<EnsembleMember, "title" | "earlier"> & Partial<Pick<EnsembleMember, "checker">>
  >,
  plan = ensemblePlan(chat),
): ReadonlyArray<PlannedPart> {
  const { proposal, authoritative } = plan;
  if (!proposal) return [];
  if (proposal.open) return proposal.parts;
  // Match each slot once. A checker's title can coincide with a worker's.
  const workers = members.filter((member) => !member.earlier && !member.checker);
  const pending = [...proposal.parts];
  for (const worker of workers) {
    const index = pending.findIndex(
      (part) => part.title.toLowerCase() === worker.title.toLowerCase(),
    );
    if (index >= 0) pending.splice(index, 1);
  }
  // Unrelated chats can contain ordinary numbered lists.
  if (!authoritative && members.length && pending.length === proposal.parts.length) return [];
  return pending;
}

/** Only a check started after a conflicting result can supersede that result. */
function reviewsPassed(checkers: readonly EnsembleMember[]) {
  const final = latestChecker(checkers);
  if (!final || memberTone(final) !== "done") return false;
  const started = currentTask(final.tasks).startedAt;
  return checkers.every(
    (other) =>
      other.earlier ||
      memberTone(other) === "done" ||
      (started !== null &&
        eventTime(currentTask(other.tasks).completedAt) < DateTime.toEpochMillis(started)),
  );
}

/** Only the current assignment contributes to success. Outstanding stops still matter. */
export function ensembleTeam(
  lead: EnsembleChat,
  members: readonly EnsembleMember[],
  plan = ensemblePlan(lead),
) {
  const team = members.filter(visibleMember);
  const workers = team.filter((member) => !member.checker);
  const checkers = team.filter((member) => member.checker);
  const planned = waitingParts(lead, team, plan);
  const planning = !team.some((member) => !member.earlier);
  const showsChecker = checkers.length > 0 || !!plan.proposal?.marked || isEnsembleChat(lead);
  const verified =
    !planning &&
    !planned.length &&
    !lead.historyIncomplete &&
    !team.some(
      (member) =>
        member.roleUnknown ||
        remoteStopState(member.tasks) !== null ||
        member.state === "held" ||
        isMemberActive(member),
    ) &&
    workers.every((member) => memberTone(member) === "done") &&
    (!showsChecker || (workers.some((worker) => !worker.earlier) && reviewsPassed(checkers)));
  return { workers, checkers, planned, planning, showsChecker, verified };
}

/** An agent's working time as one span, so a second task goes on counting from the first. */
export function memberTiming(member: Pick<EnsembleMember, "tasks">) {
  const latest = currentTask(member.tasks);
  const before = member.tasks
    .filter((task) => task !== latest)
    .reduce((total, { startedAt, completedAt }) => {
      if (startedAt === null || completedAt === null) return total;
      return total + DateTime.toEpochMillis(completedAt) - DateTime.toEpochMillis(startedAt);
    }, 0);
  return {
    status: latest.status,
    startedAt:
      latest.startedAt === null
        ? null
        : new Date(DateTime.toEpochMillis(latest.startedAt) - before).toISOString(),
    completedAt: latest.completedAt === null ? null : DateTime.formatIso(latest.completedAt),
  };
}

/** How many files the agent's runs changed. */
export function changedFileCount(chat: Pick<EnsembleChat, "checkpoints">): number {
  const checkpoints = chat.checkpoints.filter(
    (checkpoint) => checkpoint.status === "ready" && checkpoint.appRunOrdinal !== null,
  );
  const paths = new Set(checkpoints.flatMap(({ files }) => files.map((file) => file.path)));
  // A long list arrives cut, with its full length beside it.
  return Math.max(paths.size, ...checkpoints.map(({ filesTotal }) => filesTotal?.count ?? 0));
}

/** Time from the first run to now, or to the end once nothing works any more. */
export function ensembleTiming(chat: Pick<EnsembleChat, "runs">, working: boolean) {
  const starts = chat.runs.flatMap((run) =>
    run.startedAt === null ? [] : [DateTime.toEpochMillis(run.startedAt)],
  );
  const ends = chat.runs.flatMap((run) =>
    run.completedAt === null ? [] : [DateTime.toEpochMillis(run.completedAt)],
  );
  if (starts.length === 0 || (!working && ends.length === 0)) return null;
  return {
    status: working ? ("running" as const) : ("completed" as const),
    startedAt: new Date(Math.min(...starts)).toISOString(),
    completedAt: working ? null : new Date(Math.max(...ends)).toISOString(),
  };
}

function answerText(
  question: { readonly options: ReadonlyArray<{ label: string; value?: string | undefined }> },
  answer: unknown,
): string {
  return (Array.isArray(answer) ? answer : [answer])
    .filter((value): value is string => typeof value === "string")
    .map((value) => question.options.find((option) => option.value === value)?.label ?? value)
    .join(", ");
}

/** The questions one chat asked and the answers it got, as messages between the two sides. */
function questionMessages(
  chat: Pick<EnsembleChat, "runtimeRequests" | "turnItems">,
  asker: EnsembleParty,
  leadThreadId: ThreadId,
): ReadonlyArray<EnsembleMessage> {
  return chat.runtimeRequests.flatMap((request) => {
    if (request.kind !== "user_input") return [];
    // The lead's open question has a card of its own.
    if (request.status === "pending" && asker === "lead") return [];
    const item = chat.turnItems.findLast(
      (candidate) => candidate.type === "user_input_request" && candidate.requestId === request.id,
    );
    if (item?.type !== "user_input_request") return [];
    const source = item.answeredBy?.threadId;
    const answerer: EnsembleParty = source
      ? source === leadThreadId
        ? "lead"
        : { member: source }
      : request.status === "pending"
        ? "lead"
        : "you";
    const asked: EnsembleMessage = {
      key: `${request.id}:question`,
      at: DateTime.toEpochMillis(request.createdAt),
      from: asker,
      to: answerer,
      text: item.questions.map((question) => questionText(question.question)).join(" "),
    };
    const answer = item.questions
      .map((question) => answerText(question, request.answers?.[question.id]))
      .filter((text) => text.length > 0)
      .join(". ");
    if (request.resolvedAt === null || answer.length === 0) return [asked];
    return [
      asked,
      {
        key: `${request.id}:answer`,
        at: DateTime.toEpochMillis(request.resolvedAt),
        from: answerer,
        to: asker,
        text: answer,
      },
    ];
  });
}

/** History pages restore messages and items without restoring their runs. Keep these
 * answers on the board only: they cannot establish execution times or verify a check. */
function boardReports(chat: EnsembleChat, from: EnsembleParty) {
  type Message = EnsembleChat["messages"][number];
  const byId = new Map(chat.messages.map((message) => [message.id, message]));
  const tasks = from === "lead" ? ownTasks(chat) : [];
  const reports: EnsembleMessage[] = [];
  const add = (last: Message, trigger: Message | undefined, at: number) => {
    const user = trigger !== undefined && isUserMessage(trigger);
    const workWentOn = tasks.some(
      (task) =>
        task.startedAt !== null &&
        DateTime.toEpochMillis(task.startedAt) <= at &&
        (task.completedAt === null || DateTime.toEpochMillis(task.completedAt) > at),
    );
    // Between two results the lead only notes that it waits for the others.
    if (workWentOn && !user) return;
    const text = excerpt(last.text);
    const to = from === "lead" || user ? "you" : "lead";
    if (text) reports.push({ key: last.id, at, from, to, text });
  };
  const known = new Set(chat.runs.map((run) => run.id));
  for (const run of chat.runs) {
    if (run.completedAt === null) continue;
    const last = runReport(chat, run);
    if (last) add(last, byId.get(run.userMessageId), DateTime.toEpochMillis(run.completedAt));
  }

  // Never fall back for a known run, even when its active attempt has no answer.
  const restored = new Map<Run["id"], EnsembleChat["turnItems"][number][]>();
  for (const item of chat.turnItems) {
    if (item.runId == null || known.has(item.runId)) continue;
    const items = restored.get(item.runId);
    if (items) items.push(item);
    else restored.set(item.runId, [item]);
  }
  if (!restored.size) return reports;
  const turns = new Map(chat.providerTurns.map((turn) => [turn.id, turn]));
  const pending = new Set(
    chat.runtimeRequests.filter((r) => r.status === "pending").map((r) => r.id),
  );
  const attempts = new Map<Run["id"], ThreadStructure["attempts"][number]>();
  for (const attempt of chat.attempts ?? []) {
    const previous = attempts.get(attempt.runId);
    if (!previous || previous.attemptOrdinal < attempt.attemptOrdinal)
      attempts.set(attempt.runId, attempt);
  }
  for (const [runId, items] of restored) {
    // Pages are appended out of order. A later steer or unfinished reply invalidates
    // an earlier answer even if that answer is the only one with a message body.
    items.sort((a, b) => b.ordinal - a.ordinal);
    const item = items.find((row) => row.type !== "checkpoint");
    if (
      item?.type !== "assistant_message" ||
      item.status !== "completed" ||
      item.streaming ||
      item.delivery === "async" ||
      (item.phase !== undefined && item.phase !== "final_answer") ||
      items.some((row) => "requestId" in row && pending.has(row.requestId))
    )
      continue;
    const turn = item.providerTurnId == null ? undefined : turns.get(item.providerTurnId);
    if (turn && (turn.promptDropped || turn.status !== "completed")) continue;
    const attempt = attempts.get(runId);
    if (attempt && (attempt.status !== "completed" || attempt.id !== turn?.runAttemptId)) continue;
    const last = byId.get(item.messageId);
    if (last?.role !== "assistant" || last.runId !== runId || last.streaming) continue;
    if (last.threadId != null && last.threadId !== item.threadId) continue;
    const input = items.find((row) => row.type === "user_message");
    const trigger = input && byId.get(input.messageId);
    if (trigger?.role !== "user" || trigger.runId !== runId) continue;
    add(
      last,
      trigger,
      DateTime.toEpochMillis(item.completedAt ?? last.updatedAt ?? last.createdAt),
    );
  }
  return reports;
}

/** The two sides of an agent whose chat is not loaded, from the lead's record of its tasks. */
function taskMessages(member: EnsembleMember): ReadonlyArray<EnsembleMessage> {
  const party: EnsembleParty = { member: member.key };
  return member.tasks.flatMap((task) => {
    const brief = task.startedAt === null ? "" : taskBrief(task.prompt);
    const report = task.completedAt === null ? "" : excerpt(taskResult(task) ?? "");
    const message = (key: string, at: DateTime.Utc, text: string) => ({
      key: `${task.id}:${key}`,
      at: DateTime.toEpochMillis(at),
      text,
    });
    return [
      ...(brief ? [{ ...message("task", task.startedAt!, brief), from: "lead", to: party }] : []),
      ...(report
        ? [{ ...message("report", task.completedAt!, report), from: party, to: "lead" }]
        : []),
    ] as EnsembleMessage[];
  });
}

/** Who wrote what to whom, newest first. */
export function ensembleBoard(input: {
  readonly resolve?: M;
  readonly leadThreadId: ThreadId;
  readonly lead: EnsembleChat;
  readonly members: ReadonlyArray<EnsembleMember>;
  readonly chats: ReadonlyMap<string, EnsembleChat>;
}): ReadonlyArray<EnsembleMessage> {
  const { leadThreadId, lead, members, chats } = input;
  const memberKeys = new Set(members.map((member) => member.key));
  const senderOf = (message: EnsembleChat["messages"][number]): EnsembleParty | null => {
    if (isUserMessage(message)) return "you";
    if (message.senderThreadId === undefined) return null;
    if (message.senderThreadId === leadThreadId) return "lead";
    return memberKeys.has(message.senderThreadId) ? { member: message.senderThreadId } : null;
  };
  const received = (chat: EnsembleChat, to: EnsembleParty): ReadonlyArray<EnsembleMessage> => {
    // Dispatch uses async-answer:<requestId>. Only deduplicate a legacy echo when
    // the resolved timestamp AND full question/answer pair agree.
    const copies = new Set<string>();
    const legacy = new Set<string>();
    for (const item of chat.turnItems) {
      if (item.type !== "user_input_request") continue;
      const request = chat.runtimeRequests.find((r) => r.id === item.requestId);
      if (request?.kind !== "user_input" || request.resolvedAt === null) continue;
      copies.add("async-answer:" + request.id);
      if (item.questions.length === 1) {
        const q = item.questions[0]!;
        const label = answerText(q, request.answers?.[q.id]);
        if (label)
          legacy.add(DateTime.toEpochMillis(request.resolvedAt) + "\n" + q.question + "\n" + label);
      }
    }
    return chat.messages.flatMap((message) => {
      const from = message.role === "user" ? senderOf(message) : null;
      if (
        from === null ||
        copies.has(message.id) ||
        legacy.has(DateTime.toEpochMillis(message.createdAt) + "\n" + message.text)
      )
        return [];
      const text =
        from === "lead" ? taskBrief(message.text) : excerpt(withoutCommand(message.text));
      const at = DateTime.toEpochMillis(message.createdAt);
      return text ? [{ key: message.id, at, from, to, text }] : [];
    });
  };
  const memberMessages = (member: EnsembleMember): ReadonlyArray<EnsembleMessage> => {
    const chat = chats.get(member.key);
    const party: EnsembleParty = { member: member.key };
    const messages =
      chat === undefined
        ? taskMessages(member)
        : [
            ...received(chat, party),
            ...boardReports(chat, party),
            ...questionMessages(chat, party, leadThreadId),
          ];
    // Follow-ups replace the current card, but not the earlier model notices.
    if (!member.tasks?.length) return messages;
    const current = currentTask(member.tasks);
    const notices: EnsembleMessage[] = [];
    for (const task of member.tasks) {
      const warning = task === current ? member.modelWarning : modelWarning(task);
      if (!warning) continue;
      notices.push({
        key: task.id + ":model",
        at: DateTime.toEpochMillis(task.completedAt ?? task.startedAt ?? task.updatedAt),
        from: party,
        to: "lead",
        text: modelWarningText(warning, input.resolve),
      });
    }
    return [...messages, ...notices];
  };
  return [
    ...received(lead, "lead"),
    ...boardReports(lead, "lead"),
    ...questionMessages(lead, "lead", leadThreadId),
    ...members.flatMap(memberMessages),
  ].toSorted((a, b) => b.at - a.at);
}
