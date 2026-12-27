import {
  isAtomCommandInterrupted,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { PendingUserInputAnswer } from "@t3tools/client-runtime/state/pending-user-input";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  derivePendingThreadRequests,
  type ThreadPendingUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Link, useNavigate } from "@tanstack/react-router";
import { formatUsd } from "@t3tools/shared/usageFormat";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { useAtomValue } from "@effect/atom-react";
import { plural, part, T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowUpIcon,
  CodeXmlIcon,
  DownloadIcon,
  MessageSquareTextIcon,
  NetworkIcon,
  ScanSearchIcon,
  SquareIcon,
} from "lucide-react";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";

import { isElectron } from "~/env";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { cn, newMessageId } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useRightPanelStore } from "~/rightPanelStore";
import { useDelayedStatus } from "~/hooks/useDelayedStatus";
import { environmentUnreachableAtom } from "~/state/presentation";
import { threadErrorText } from "@t3tools/client-runtime/state/threads";
import { useQuietThreadShell, useThreadStatus, useThreadError } from "~/state/entities";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { threadEnvironment, environmentThreadDetails } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatShortTimestamp } from "~/timestampFormat";
import { AgentElapsed } from "../chat/AgentElapsed";
import { PageEmptyState } from "../PageEmptyState";
import { useOpenThreadFamily } from "../ThreadRouteView";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  changedFileCount,
  ensembleBoard,
  ensembleTiming,
  isEnsembleChat,
  isMemberActive,
  latestWords,
  latestChecker,
  memberTiming,
  memberTone,
  waitingParts,
  type EnsembleMember,
  type EnsembleMessage,
  type EnsembleParty,
} from "./ensemble.logic";
import { leadSendBlocked, loadIssue } from "./ensembleSession";
import { EnsembleQuestion } from "./EnsembleQuestion";
import { useEnsemble, type EnsembleSnapshot } from "./ensembleState";
import { lowUsageLimit } from "./lowUsageLimit";
import { chatCost, teamCost, type CostEstimate, type ModelRates } from "./spend.logic";
import { ensembleReport } from "./ensembleReport";
import { ensembleStopPlan, heldRunTarget, remoteStopState } from "./ensembleStop";
import { useModelRates } from "./useModelRates";

const TEAM_COLUMNS = 3;

type Tone = ReturnType<typeof memberTone> | "needsYou";

function StatusMark({ tone }: { readonly tone: Tone }) {
  if (tone === "working") return <Spinner size="xs" aria-hidden />;
  return (
    <span
      aria-hidden
      className={cn("size-2 shrink-0 rounded-full", {
        "border border-muted-foreground": tone === "idle",
        "bg-success": tone === "done",
        "bg-warning": tone === "needsYou" || tone === "unverified",
        "bg-destructive": tone === "failed",
      })}
    />
  );
}

function AgentCard({
  icon,
  title,
  threadRef,
  tone,
  status,
  text,
  meta,
  dashed = false,
  className,
  children,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  /** The agent's chat, opened by its name. */
  readonly threadRef: ScopedThreadRef | null;
  readonly tone: Tone;
  readonly status: ReactNode;
  readonly text?: string | null | undefined;
  readonly meta?: ReactNode;
  readonly dashed?: boolean;
  readonly className?: string;
  readonly children?: ReactNode;
}) {
  return (
    <article
      className={cn(
        "@container min-w-0 rounded-xl border bg-card px-3.5 py-3 text-sm text-card-foreground",
        dashed && "border-dashed bg-card/50",
        tone === "needsYou" && "border-warning/40",
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span aria-hidden className="shrink-0 text-muted-foreground [&_svg]:size-4">
          {icon}
        </span>
        <h2 dir="auto" className="m-0 min-w-0 flex-1 truncate text-sm font-semibold">
          {threadRef === null ? (
            title
          ) : (
            <Link
              to="/$environmentId/$threadId"
              params={buildThreadRouteParams(threadRef)}
              className="rounded-sm text-inherit no-underline outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {title}
            </Link>
          )}
        </h2>
        <span
          className={cn(
            "flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground @max-[13rem]:basis-full",
            (tone === "needsYou" || tone === "unverified") && "text-warning-foreground",
            tone === "failed" && "text-destructive-foreground",
          )}
        >
          <StatusMark tone={tone} />
          {status}
        </span>
      </div>
      {text ? (
        <p dir="auto" className="mt-1.5 mb-0 line-clamp-4 wrap-break-word">
          {text}
        </p>
      ) : null}
      {children}
      {meta ? <p className="mt-1.5 mb-0 text-xs text-muted-foreground">{meta}</p> : null}
    </article>
  );
}

/** Lines from one card to the row of agents, or back from the row to one card. */
function Wires({ columns, join = false }: { readonly columns: number; readonly join?: boolean }) {
  return (
    <div
      aria-hidden
      className={cn(
        "relative mx-auto h-4 w-px bg-muted-foreground/40 @min-[35rem]/map:mx-0 @min-[35rem]/map:h-6 @min-[35rem]/map:w-auto @min-[35rem]/map:bg-transparent",
        join && "rotate-180",
      )}
    >
      <span className="absolute top-0 left-1/2 hidden h-3 w-px bg-muted-foreground/40 @min-[35rem]/map:block" />
      <div
        className="hidden h-full gap-x-2.5 @min-[35rem]/map:grid"
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
      >
        {Array.from({ length: columns }, (_, index) => (
          <span key={index} className="relative">
            <span
              className={cn(
                "absolute top-3 h-px bg-muted-foreground/40",
                index === 0 ? "left-1/2" : "-left-1.25",
                index === columns - 1 ? "right-1/2" : "-right-1.25",
              )}
            />
            <span className="absolute top-3 bottom-0 left-1/2 w-px bg-muted-foreground/40" />
          </span>
        ))}
      </div>
    </div>
  );
}

function Cost({
  estimate,
  dot = false,
}: {
  readonly estimate: CostEstimate;
  readonly dot?: boolean;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const { usd, complete, pricedTurns, unpricedTurns, missingChats } = estimate;
  if (usd === null && dot && !unpricedTurns && !missingChats) return null;
  return (
    <>
      {dot ? <span aria-hidden>·</span> : null}
      <Tooltip>
        <TooltipTrigger render={<span tabIndex={0} className="cursor-default" />}>
          {usd === null ? (
            gt`No estimate`
          ) : complete ? (
            <>≈ {formatUsd(usd, locale)}</>
          ) : (
            <span className="text-warning-foreground">
              {gt`Partial cost`} · {formatUsd(usd, locale)}
            </span>
          )}
        </TooltipTrigger>
        <TooltipPopup className="max-w-60">
          <div>{gt`Estimated at API prices. Subscription charges may differ.`}</div>
          <div>
            {gt`Priced turns`} {pricedTurns} / {pricedTurns + unpricedTurns}
          </div>
          {missingChats > 0 ? (
            <div>
              {gt`Missing chats`} {missingChats}
            </div>
          ) : null}
        </TooltipPopup>
      </Tooltip>
    </>
  );
}

function MemberCard({
  member,
  snapshot,
  environmentId,
  rates,
}: {
  readonly member: EnsembleMember;
  readonly snapshot: EnsembleSnapshot;
  readonly environmentId: EnvironmentId;
  readonly rates: ReadonlyMap<string, ModelRates>;
}) {
  const gt = useGT();
  const shell = snapshot.shells.get(member.key);
  const chat = snapshot.chats.get(member.key);
  const active = isMemberActive(member);
  const words = chat === undefined ? null : latestWords(chat);
  const needsYou = shell?.hasPendingApprovals === true;
  const asks = active && shell?.hasPendingUserInput === true;
  // In the lead's own folder the changes of several agents cannot be told apart.
  const files =
    chat !== undefined && chat.thread.worktreePath !== snapshot.lead.thread.worktreePath
      ? changedFileCount(chat)
      : 0;
  const coverage =
    member.verification === null
      ? null
      : {
          complete: gt({ context: "checker status" })`Verified`,
          partial: gt({ context: "checker status" })`Partially checked`,
          blocked: gt({ context: "checker status" })`Check blocked`,
          unconfirmed: gt({ context: "checker status" })`Unconfirmed`,
          outdated: gt({ context: "checker status" })`Recheck needed`,
        }[member.verification];
  const findings =
    member.problems !== null && member.problems > 0
      ? gt({ context: "problems a checking agent found" })`Found: ${{ count: member.problems }}`
      : null;
  const remoteStop = remoteStopState(member.tasks);
  const held = heldRunTarget(member.tasks, chat?.runs);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const cancelQueuedRun = useAtomCommand(threadEnvironment.cancelQueuedRun);
  const [cancelling, setCancelling] = useState(false);
  const cancelHeld = async () => {
    if (!held || !canOperate || cancelling) return;
    setCancelling(true);
    try {
      await cancelQueuedRun({ environmentId, input: held });
    } finally {
      setCancelling(false);
    }
  };
  const status =
    remoteStop === "pending"
      ? gt`Stopping…`
      : remoteStop === "unconfirmed"
        ? gt`Stop not confirmed`
        : needsYou
          ? gt`Needs approval`
          : asks
            ? gt({ context: "agent that asked its lead a question" })`Has a question`
            : {
                working: gt({ context: "agent status" })`Working`,
                again: gt({ context: "agent that got a second task on the same part" })`Improving`,
                held: gt({ context: "agent status" })`Queued`,
                done: member.roleUnknown
                  ? gt({ context: "checker status" })`Unconfirmed`
                  : (findings ?? coverage ?? gt({ context: "agent status" })`Done`),
                failed: gt({ context: "agent status" })`Failed`,
                stopped: gt({ context: "agent status" })`Stopped`,
              }[member.state];
  const tone: Tone =
    remoteStop !== null ? "unverified" : needsYou ? "needsYou" : memberTone(member);
  return (
    <AgentCard
      icon={member.checker ? <ScanSearchIcon /> : <CodeXmlIcon />}
      title={member.title}
      threadRef={member.threadId === null ? null : scopeThreadRef(environmentId, member.threadId)}
      tone={tone}
      status={status}
      text={active ? (words ?? member.brief) : (member.report ?? member.brief)}
      meta={
        <span className="flex flex-wrap gap-x-1.5 tabular-nums">
          {findings && member.verification !== "complete" ? <span>{coverage}</span> : null}
          {files > 0 ? (
            <span>
              {gt`${plural(
                { count: files },
                {
                  one: part`${{ count: files }} file`,
                  other: part`${{ count: files }} files`,
                },
              )}`}
            </span>
          ) : null}
          {files > 0 ? <span aria-hidden>·</span> : null}
          <AgentElapsed compact agent={memberTiming(member)} />
          <Cost estimate={chatCost(chat, rates)} dot />
        </span>
      }
    >
      {held && canOperate ? (
        <Button
          size="sm"
          variant="outline"
          className="mt-2"
          disabled={cancelling}
          onClick={() => void cancelHeld()}
        >
          <T>Cancel queued task</T>
        </Button>
      ) : null}
    </AgentCard>
  );
}

function Party({
  party,
  members,
  environmentId,
  strong = false,
}: {
  readonly party: EnsembleParty;
  readonly members: ReadonlyArray<EnsembleMember>;
  readonly environmentId: EnvironmentId;
  readonly strong?: boolean;
}) {
  const className = cn("min-w-0 truncate", strong && "font-semibold text-foreground");
  if (party === "you") {
    return (
      <span className={className}>
        <T context="the user, as a side of a conversation between agents">You</T>
      </span>
    );
  }
  if (party === "lead") {
    return (
      <span className={className}>
        <T context="the agent that leads a team of agents">Lead</T>
      </span>
    );
  }
  const member = members.find((candidate) => candidate.key === party.member);
  if (member === undefined) return null;
  if (member.threadId === null) return <span className={className}>{member.title}</span>;
  return (
    <Link
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(scopeThreadRef(environmentId, member.threadId))}
      dir="auto"
      className={cn(
        className,
        "rounded-sm text-inherit no-underline outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
      )}
    >
      {member.title}
    </Link>
  );
}

function BoardMessage({
  message,
  members,
  environmentId,
}: {
  readonly message: EnsembleMessage;
  readonly members: ReadonlyArray<EnsembleMember>;
  readonly environmentId: EnvironmentId;
}) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const at = new Date(message.at).toISOString();
  return (
    <li>
      <div className="flex min-w-0 items-baseline gap-1.5 text-xs text-muted-foreground">
        <Party strong party={message.from} members={members} environmentId={environmentId} />
        <span aria-hidden>→</span>
        <Party party={message.to} members={members} environmentId={environmentId} />
        <time dateTime={at} className="ms-auto shrink-0 tabular-nums">
          {formatShortTimestamp(at, timestampFormat)}
        </time>
      </div>
      <p dir="auto" className="mt-0.5 mb-0 line-clamp-6 text-sm wrap-break-word">
        {message.text}
      </p>
    </li>
  );
}

/** Says before the start that the account may run out while the team works. */
function LowLimitNotice({
  environmentId,
  shell,
}: {
  readonly environmentId: EnvironmentId;
  readonly shell: EnvironmentThreadShell;
}) {
  const m = useMessages();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const { instanceId, model } = shell.modelSelection;
  const low = lowUsageLimit(
    providers?.find((provider) => provider.instanceId === instanceId),
    model,
    now,
  );
  if (low === null) return null;
  const reset = formatResetsIn(low.window, now, m, "in");
  return (
    <p className="m-0 rounded-lg bg-warning-surface px-3 py-2 text-sm text-warning-foreground">
      <T>
        Only <Var>{low.left}</Var>% of a usage limit is left. A team may not finish.
      </T>
      {reset === null ? null : (
        <>
          {" "}
          <T>
            Resets <Var>{reset}</Var>.
          </T>
        </>
      )}
    </p>
  );
}

/** A chat draft never becomes an answer to a question that arrived while typing. */
function LeadComposer({
  leadRef,
  shell,
  disabled,
}: {
  readonly leadRef: ScopedThreadRef;
  readonly shell: EnvironmentThreadShell;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const trimmed = text.trim();
  const label = gt`Message the lead`;

  const deliver = async (): Promise<boolean> => {
    // Re-read the queue: an incoming stop can arrive before the next render.
    const latest = appAtomRegistry.get(
      environmentThreadDetails.quietThreadAtom(leadRef),
    )?.projection;
    if (!latest || leadSendBlocked(latest.runs, disabled)) return false;
    const result = await startTurn({
      environmentId: leadRef.environmentId,
      input: {
        threadId: leadRef.threadId,
        message: { messageId: newMessageId(), role: "user", text: trimmed, attachments: [] },
        runtimeMode: shell.runtimeMode,
        interactionMode: shell.interactionMode,
        createdAt: new Date().toISOString(),
      },
    });
    if (result._tag !== "Failure") return true;
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add({ type: "error", title: gt`Could not send the message` });
    }
    return false;
  };
  const send = async () => {
    if (trimmed.length === 0 || sending || disabled) return;
    setSending(true);
    try {
      if (await deliver()) setText((current) => (current === text ? "" : current));
    } finally {
      setSending(false);
    }
  };

  return (
    <form
      className="mx-4 mb-4 flex shrink-0 items-center gap-2 rounded-2xl border bg-card py-2 ps-4 pe-2 focus-within:border-ring"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <input
        dir="auto"
        value={text}
        disabled={disabled}
        aria-label={label}
        placeholder={label}
        className="min-w-0 flex-1 border-0 bg-transparent text-sm text-foreground outline-none placeholder:text-placeholder"
        onChange={(event) => setText(event.target.value)}
      />
      <Button
        type="submit"
        size="icon-sm-pill"
        aria-label={gt`Send message`}
        disabled={disabled || sending || trimmed.length === 0}
      >
        {sending ? <Spinner size="sm" /> : <ArrowUpIcon />}
      </Button>
    </form>
  );
}

function HeldLeadQueue({
  leadRef,
  snapshot,
  disabled,
}: {
  readonly leadRef: ScopedThreadRef;
  readonly snapshot: EnsembleSnapshot;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const resume = useAtomCommand(threadEnvironment.resumeThreadQueue);
  const cancel = useAtomCommand(threadEnvironment.cancelQueuedRun);
  const [busy, setBusy] = useState(false);
  const held = snapshot.lead.runs.filter((run) => run.status === "queued" && run.queueHeld);
  if (!held.length) return null;
  const { environmentId, threadId } = leadRef;
  const act = async (runId?: (typeof held)[number]["id"]) => {
    if (disabled || busy) return;
    setBusy(true);
    try {
      if (runId !== undefined) await cancel({ environmentId, input: { threadId, runId } });
      else await resume({ environmentId, input: { threadId } });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="mx-4 mb-2 shrink-0 rounded-lg border border-warning/40 bg-warning-surface p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span role="status">
          <T>
            The lead queue is paused. Resume it or cancel pending tasks before sending a message.
          </T>
        </span>
        <Button size="sm" variant="outline" disabled={disabled || busy} onClick={() => void act()}>
          <T>Resume queue</T>
        </Button>
      </div>
      <ul className="mt-2 max-h-32 space-y-1 overflow-auto">
        {held.map((run) => {
          const message = snapshot.lead.messages.find((m) => m.id === run.userMessageId);
          return (
            <li key={run.id} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate" dir="auto">
                {(message?.role === "user" &&
                  !message.notification &&
                  !message.delegatedCompletion &&
                  message.text) ||
                  gt`Queued message`}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={disabled || busy}
                onClick={() => void act(run.id)}
              >
                <T>Cancel queued task</T>
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function EnsembleHeader({
  title,
  children,
}: {
  readonly title: string | null;
  readonly children?: ReactNode;
}) {
  const gt = useGT();
  return (
    <WorkspacePageHeader electron={isElectron} className="border-b">
      <WorkspaceBreadcrumb ariaLabel={gt`Ensemble breadcrumb`} className="flex-1">
        <WorkspaceBreadcrumbItem>
          <Link
            to="/agents"
            className="rounded-sm text-inherit no-underline outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <T>Agent map</T>
          </Link>
        </WorkspaceBreadcrumbItem>
        <WorkspaceBreadcrumbSeparator />
        <WorkspaceBreadcrumbItem current>
          <h1 dir="auto" className="truncate">
            {title ?? <T context="a lead agent with its team">Ensemble</T>}
          </h1>
        </WorkspaceBreadcrumbItem>
      </WorkspaceBreadcrumb>
      {children}
    </WorkspacePageHeader>
  );
}

export function EnsemblePage({ leadRef }: { readonly leadRef: ScopedThreadRef }) {
  // Finished agents are left out of the thread list until their family is asked for.
  useOpenThreadFamily(leadRef, true);
  const shell = useQuietThreadShell(leadRef);
  const snapshot = useEnsemble(leadRef);
  const status = useThreadStatus(leadRef);
  const error = useThreadError(leadRef);
  const offline = useAtomValue(environmentUnreachableAtom(leadRef.environmentId));
  const ready = snapshot !== null && shell !== null;
  const delayed = useDelayedStatus(leadRef.threadId, ready ? null : true, 12_000);
  const gt = useGT();
  const m = useMessages();
  const issue = loadIssue({
    ready,
    deleted:
      status === "deleted" || shell?.deletedAt != null || snapshot?.lead.thread.deletedAt != null,
    failed: error !== null,
    offline,
    delayed: delayed === true,
  });
  return (
    <SidebarInset
      {...workspaceAreaProps("agents", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      {issue !== null ? (
        <>
          <EnsembleHeader title={shell?.title ?? null} />
          <PageEmptyState
            className="flex-1 justify-center p-5"
            icon={<NetworkIcon />}
            title={issue === "failed" ? gt`Could not load this thread` : gt`Thread unavailable`}
            description={
              issue === "offline"
                ? gt`This thread is on an environment this app is not connected to.`
                : issue === "deleted"
                  ? gt`The lead thread has been deleted.`
                  : error
                    ? threadErrorText(error, m)
                    : gt`The lead is taking longer than expected to load.`
            }
          >
            <div className="flex gap-2">
              <Button size="sm" variant="outline" render={<Link to="/agents" />}>
                <T>Agent map</T>
              </Button>
              {issue === "offline" ? (
                <Button size="sm" render={<Link to="/settings/connections" />}>
                  <T>Open Environments</T>
                </Button>
              ) : issue !== "deleted" ? (
                <Button
                  size="sm"
                  render={
                    <Link to="/$environmentId/$threadId" params={buildThreadRouteParams(leadRef)} />
                  }
                >
                  <T>Open chat</T>
                </Button>
              ) : null}
            </div>
          </PageEmptyState>
        </>
      ) : shell === null || snapshot === null ? (
        <>
          <EnsembleHeader title={shell?.title ?? null} />
          <div className="flex flex-1 items-center justify-center p-6">
            <Spinner tone="muted" size="lg" />
          </div>
        </>
      ) : (
        <Ensemble key={leadRef.threadId} leadRef={leadRef} shell={shell} snapshot={snapshot} />
      )}
    </SidebarInset>
  );
}

function Ensemble({
  leadRef,
  shell,
  snapshot,
}: {
  readonly leadRef: ScopedThreadRef;
  readonly shell: EnvironmentThreadShell;
  readonly snapshot: EnsembleSnapshot;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environmentId } = leadRef;
  const { lead, members, chats, shells } = snapshot;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const respond = useOrchestrationCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const interrupt = useAtomCommand(threadEnvironment.interruptTurn, { reportFailure: false });
  const [answering, setAnswering] = useState(false);
  const [stopPhase, setStopPhase] = useState<"pending" | "unconfirmed" | null>(null);
  const supportsThreadStop =
    useAtomValue(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
      .threadStop === true;
  const [visibleCount, setVisibleCount] = useState(60);

  const workers = members.filter((member) => !member.checker);
  const checkers = members.filter((member) => member.checker);
  const planned = waitingParts(lead, members);
  const requests = derivePendingThreadRequests(lead).userInputs;
  const activeMembers = members.filter(isMemberActive);
  // The lead's row also shows its agents' requests; here each one has its own card.
  const leadStatus = resolveThreadListStatus({ ...shell, pendingSubagentRequest: null });
  // A lead that ended its turn to wait for its agents counts as waiting until the last one ends.
  const leadRuns =
    leadStatus === "preparing" ||
    leadStatus === "working" ||
    (leadStatus === "waiting" && activeMembers.length === 0);
  const leadActive =
    leadRuns || requests.length > 0 || shell.hasPendingApprovals || shell.hasPendingUserInput;
  const stopPlan = ensembleStopPlan(leadRef.threadId, leadActive, members, supportsThreadStop);
  const working = stopPlan.targets.length > 0 || stopPlan.unsupported;
  // Dispatch acknowledges the request. Keep waiting until the projection shows no outstanding work.
  if (!working && stopPhase !== null) setStopPhase(null);
  const stopping = stopPhase === "pending";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The stop acknowledgement timer must be cancelled on unmount or completion.
  useEffect(() => {
    if (!stopping) return;
    const timer = window.setTimeout(() => setStopPhase("unconfirmed"), 10_000);
    return () => window.clearTimeout(timer);
  }, [stopping]);
  const planning = members.length === 0;
  const heldQueue = leadSendBlocked(lead.runs, false);
  const finished = !working && !heldQueue && !planning && shell.latestRun?.status === "completed";
  const failed = !working && shell.latestRun?.status === "failed";
  const needsApproval = [
    ...(shell.hasPendingApprovals ? [{ key: "lead", member: null }] : []),
    ...members
      .filter((member) => shells.get(member.key)?.hasPendingApprovals === true)
      .map((member) => ({ key: member.key, member })),
  ];
  const board = ensembleBoard({ leadThreadId: leadRef.threadId, lead, members, chats });
  const lastReport = board.find(({ from, to }) => from === "lead" && to === "you")?.text;
  const timing = ensembleTiming(lead, working);
  const rates = useModelRates(environmentId);
  const leadCost = chatCost(lead, rates);
  const totalCost = teamCost([
    leadCost,
    ...members.map((member) => chatCost(chats.get(member.key), rates)),
  ]);
  const saveReport = () => {
    const report = ensembleReport(lead, members, chats, board, rates);
    const blob = new Blob([JSON.stringify(report, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "copse-" + new Date().toISOString().replaceAll(":", "-") + ".json";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  const showsChecker = checkers.length > 0 || isEnsembleChat(lead);
  const teamSize = workers.length + planned.length;
  const columns = Math.min(Math.max(teamSize, 1), TEAM_COLUMNS);

  const reportFailure = (result: AtomCommandResult<unknown, unknown>, title: string) => {
    if (result._tag !== "Failure") return true;
    if (!isAtomCommandInterrupted(result)) toastManager.add({ type: "error", title });
    return false;
  };
  const answer = async (
    request: ThreadPendingUserInput,
    answers: Record<string, PendingUserInputAnswer>,
  ) => {
    setAnswering(true);
    const result = await respond({
      environmentId,
      input: { threadId: leadRef.threadId, requestId: request.requestId, answers },
    });
    setAnswering(false);
    return reportFailure(result, gt`Could not send the answer`);
  };
  const stopAll = async () => {
    setStopPhase("pending");
    let incomplete = stopPlan.unsupported;
    for (const input of stopPlan.targets) {
      const result = await interrupt({ environmentId, input });
      if (result._tag === "Failure") incomplete = true;
    }
    if (incomplete) {
      setStopPhase("unconfirmed");
      toastManager.add({ type: "error", title: gt`Could not stop every agent` });
    }
  };
  const openChat = (threadId: ThreadId) =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
  const openChanges = () => {
    useRightPanelStore.getState().open(leadRef, "diff");
    openChat(leadRef.threadId);
  };

  const questions = (inline: boolean) =>
    requests.map((request) => (
      <EnsembleQuestion
        key={request.requestId}
        request={request}
        inline={inline}
        disabled={answering || !canOperate || stopping}
        onAnswer={(answers) => void answer(request, answers)}
      />
    ));
  // A fresh checker takes over after fixes. Earlier findings stay on their own cards.
  const finalCheck = latestChecker(checkers);
  const verified =
    !lead.historyIncomplete &&
    !members.some(
      (member) =>
        member.roleUnknown || remoteStopState(member.tasks) !== null || member.state === "held",
    ) &&
    (!showsChecker || (finalCheck !== undefined && memberTone(finalCheck) === "done"));
  const leadTone: Tone =
    requests.length > 0 || shell.hasPendingApprovals || shell.hasPendingUserInput
      ? "needsYou"
      : leadRuns
        ? "working"
        : failed
          ? "failed"
          : finished && verified
            ? "done"
            : "idle";
  const leadLabel =
    heldQueue && !leadRuns && leadTone !== "needsYou"
      ? gt({ context: "agent status" })`Queued`
      : leadTone === "needsYou"
        ? gt({ context: "agent that needs an answer from the user" })`Waiting for you`
        : leadRuns
          ? gt({ context: "agent status" })`Working`
          : activeMembers.length > 0
            ? gt({ context: "lead agent whose team is at work" })`Waiting for the team`
            : failed
              ? gt({ context: "agent status" })`Failed`
              : finished
                ? gt({ context: "agent status" })`Done`
                : gt({ context: "agent that has nothing to do" })`Idle`;
  const runningCount = activeMembers.length + (leadRuns ? 1 : 0);

  return (
    <>
      <EnsembleHeader title={shell.title}>
        <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
          {timing === null ? null : <AgentElapsed compact agent={timing} />}
          <Cost estimate={totalCost} />
          {runningCount > 0 ? (
            <span>
              <T>
                Running: <Var>{runningCount}</Var>
              </T>
            </span>
          ) : null}
        </span>
        {working && canOperate ? (
          <Button size="sm" variant="outline" disabled={stopping} onClick={() => void stopAll()}>
            {stopping ? <Spinner size="sm" /> : <SquareIcon />}
            {stopping ? gt`Stopping…` : <T>Stop all</T>}
          </Button>
        ) : null}
      </EnsembleHeader>
      <div className="@container/page min-h-0 flex-1">
        <div className="flex h-full flex-col overflow-y-auto @min-[50rem]/page:flex-row @min-[50rem]/page:overflow-hidden">
          <div className="@container/map scrollbar-gutter-both min-w-0 flex-1 @min-[50rem]/page:overflow-y-auto">
            <div className="mx-auto flex max-w-4xl flex-col p-4 @min-[35rem]/map:p-5">
              {snapshot.retryHistory ? (
                <div
                  role="alert"
                  className="mb-3 flex flex-wrap items-center gap-2 text-sm text-warning-foreground"
                >
                  <T>Some task history is unavailable.</T>
                  <Button variant="outline" size="sm" onClick={snapshot.retryHistory}>
                    <T>Retry loading history</T>
                  </Button>
                </div>
              ) : null}
              {stopPhase === "unconfirmed" ? (
                <p
                  role="alert"
                  className="mb-3 text-sm text-warning-foreground"
                >{gt`Stop not confirmed`}</p>
              ) : null}
              <AgentCard
                icon={<NetworkIcon />}
                title={gt({ context: "the agent that leads a team of agents" })`Lead`}
                threadRef={leadRef}
                tone={leadTone}
                status={leadLabel}
                text={
                  requests.length > 0 && !planning
                    ? gt`It has a question for you on the board.`
                    : finished
                      ? lastReport
                      : (latestWords(lead) ?? (working ? null : lastReport))
                }
                meta={members.length === 0 ? null : <Cost estimate={leadCost} />}
                className="mx-auto w-full max-w-md"
              >
                {planning && requests.length > 0 ? (
                  <div className="mt-3 flex flex-col gap-3">
                    <LowLimitNotice environmentId={environmentId} shell={shell} />
                    {questions(true)}
                  </div>
                ) : null}
                {finished ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button size="sm" onClick={openChanges}>
                      <T>View changes</T>
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => openChat(leadRef.threadId)}>
                      <T>Open chat</T>
                    </Button>
                  </div>
                ) : null}
              </AgentCard>
              {teamSize > 0 ? (
                <>
                  <Wires columns={columns} />
                  <div
                    className="grid gap-2.5 @min-[35rem]/map:grid-cols-[repeat(var(--team-columns),minmax(0,1fr))]"
                    style={{ "--team-columns": columns } as CSSProperties}
                  >
                    {workers.map((member) => (
                      <MemberCard
                        key={member.key}
                        member={member}
                        snapshot={snapshot}
                        environmentId={environmentId}
                        rates={rates}
                      />
                    ))}
                    {planned.map((plannedPart) => (
                      <AgentCard
                        key={plannedPart.title}
                        dashed
                        icon={<CodeXmlIcon />}
                        title={plannedPart.title}
                        threadRef={null}
                        tone="idle"
                        status={gt({ context: "part of a plan" })`Not started`}
                        text={plannedPart.brief}
                      />
                    ))}
                  </div>
                </>
              ) : null}
              {showsChecker && teamSize > 0 ? (
                <>
                  <Wires join columns={teamSize > TEAM_COLUMNS ? 1 : columns} />
                  <div className="mx-auto flex w-full max-w-md flex-col gap-2.5">
                    {checkers.map((member) => (
                      <MemberCard
                        key={member.key}
                        member={member}
                        snapshot={snapshot}
                        environmentId={environmentId}
                        rates={rates}
                      />
                    ))}
                    {checkers.length === 0 ? (
                      <AgentCard
                        dashed
                        icon={<ScanSearchIcon />}
                        title={gt({ context: "agent that checks the work of others" })`Checker`}
                        threadRef={null}
                        tone="idle"
                        status={
                          finished
                            ? gt({ context: "checker status" })`Unconfirmed`
                            : gt({ context: "checking agent" })`Starts last`
                        }
                        text={gt`Opens the finished result and looks for mistakes.`}
                      />
                    ) : null}
                  </div>
                </>
              ) : null}
              {teamSize === 0 && !leadRuns && requests.length === 0 ? (
                <PageEmptyState
                  className="pt-10"
                  icon={<NetworkIcon />}
                  title={gt`No team yet`}
                  description={gt`When the lead gives work to other agents, they appear here.`}
                />
              ) : null}
            </div>
          </div>
          <section
            aria-label={gt({ context: "messages between agents" })`Board`}
            className="shrink-0 border-t px-4 py-4 @min-[50rem]/page:w-72 @min-[50rem]/page:overflow-y-auto @min-[50rem]/page:border-s @min-[50rem]/page:border-t-0"
          >
            <h2 className="m-0 mb-3 flex items-center gap-2 text-sm font-semibold">
              <MessageSquareTextIcon aria-hidden className="size-4 text-muted-foreground" />
              <T context="messages between agents">Board</T>
              <span className="text-xs font-normal text-muted-foreground tabular-nums">
                {board.length}
              </span>
              <Button
                size="sm"
                className="ms-auto"
                variant="outline"
                onClick={saveReport}
                title={gt`Export loaded events without message text, paths or names`}
              >
                <DownloadIcon aria-hidden /> <T>Export JSON</T>
              </Button>
            </h2>
            {!planning && requests.length > 0 ? (
              <div className="mb-3 rounded-xl border border-warning/40 bg-warning-surface p-3">
                {questions(false)}
              </div>
            ) : null}
            {needsApproval.map(({ key, member }) => (
              <div
                key={key}
                className="mb-3 flex flex-col items-start gap-2 rounded-xl border border-warning/40 bg-warning-surface p-3 text-sm"
              >
                <span dir="auto">
                  {member === null ? (
                    <T>The lead needs your approval.</T>
                  ) : (
                    <T>
                      <Var>{member.title}</Var> needs your approval.
                    </T>
                  )}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => openChat(member?.threadId ?? leadRef.threadId)}
                >
                  <T>Open chat</T>
                </Button>
              </div>
            ))}
            {board.length === 0 ? (
              <p className="m-0 text-sm text-muted-foreground">
                <T>Nothing yet. Here you will see who wrote what to whom.</T>
              </p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-3 p-0">
                {board.slice(0, visibleCount).map((message) => (
                  <BoardMessage
                    key={message.key}
                    message={message}
                    members={members}
                    environmentId={environmentId}
                  />
                ))}
              </ul>
            )}
            {board.length > visibleCount ? (
              <Button
                size="sm"
                className="mt-3 w-full"
                variant="outline"
                onClick={() => setVisibleCount((n) => n + 60)}
              >
                <T>Show earlier events</T>
                <span className="tabular-nums">{board.length - visibleCount}</span>
              </Button>
            ) : null}
          </section>
        </div>
      </div>
      <HeldLeadQueue
        leadRef={leadRef}
        snapshot={snapshot}
        disabled={!canOperate || answering || stopPhase !== null}
      />
      <LeadComposer
        leadRef={leadRef}
        shell={shell}
        disabled={!canOperate || answering || stopPhase !== null || heldQueue}
      />
    </>
  );
}
