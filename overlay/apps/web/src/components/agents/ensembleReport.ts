import * as DateTime from "effect/DateTime";
import type {
  EnsembleChat,
  EnsembleMember,
  EnsembleMessage,
  EnsembleParty,
} from "./ensemble.logic";
import { teamCost, chatCost, hasUsageGap, type ModelRates } from "./spend.logic";

function tokens(chat: EnsembleChat | undefined) {
  if (chat && hasUsageGap(chat)) return null;
  let total: number | null = null;
  for (const { turnTokenUsage: usage, promptDropped } of chat?.providerTurns ?? []) {
    if (promptDropped || usage?.localCommand) continue;
    if (usage?.usageStatus !== "complete" || (usage.hasSubagents && !usage.otherUsage)) return null;
    total =
      (total ?? 0) +
      usage.inputTokens +
      usage.outputTokens +
      (usage.otherUsage?.inputTokens ?? 0) +
      (usage.otherUsage?.outputTokens ?? 0);
  }
  return total;
}

function incompleteHistory(chat: EnsembleChat | undefined) {
  return (
    !chat ||
    ("historyIncomplete" in chat && chat.historyIncomplete === true) ||
    chat.turnItems.some((item) => item.deferredWork !== undefined)
  );
}

/** Export a projection of the entire loaded board. Never serialize messages, paths or agent IDs. */
export function ensembleReport(
  lead: EnsembleChat,
  members: ReadonlyArray<EnsembleMember>,
  chats: ReadonlyMap<string, EnsembleChat>,
  board: ReadonlyArray<EnsembleMessage>,
  rates: ReadonlyMap<string, ModelRates>,
) {
  const names = new Map(members.map((member, i) => [member.key, `Агент ${i + 1}`]));
  const label = (party: EnsembleParty) =>
    party === "you"
      ? "Пользователь"
      : party === "lead"
        ? "Ведущий"
        : (names.get(party.member) ?? "Другой участник");
  const traffic = board.map(({ at, from, to }) => ({
    at: new Date(at).toISOString(),
    from: label(from),
    to: label(to),
  }));
  const participants = [undefined, ...members].map((member) => {
    const name = member ? names.get(member.key)! : label("lead");
    const chat = member ? chats.get(member.key) : lead;
    const runs = chat?.runs ?? [];
    const historyIncomplete = incompleteHistory(chat);
    const intervals = runs.flatMap(({ startedAt, completedAt }) =>
      startedAt && completedAt
        ? [[DateTime.formatIso(startedAt), DateTime.formatIso(completedAt)]]
        : [],
    );
    const running =
      runs.some((run) => run.completedAt === null) ||
      member?.state === "working" ||
      member?.state === "again";
    const state = member?.state ?? runs.at(-1)?.status;
    return {
      name,
      role: !member
        ? "Ведущий"
        : "roleUnknown" in member && member.roleUnknown
          ? "Роль неизвестна"
          : member.checker
            ? "Проверяющий"
            : "Исполнитель",
      status: running
        ? "В работе"
        : state === "failed"
          ? "Ошибка"
          : state === "completed" || state === "done"
            ? "Завершено"
            : state
              ? "Остановлено"
              : null,
      start:
        runs
          .flatMap((run) => (run.startedAt ? [DateTime.formatIso(run.startedAt)] : []))
          .sort()[0] ?? null,
      end: running
        ? null
        : (intervals
            .map((span) => span[1]!)
            .sort()
            .at(-1) ?? null),
      intervals,
      intervalsComplete: !running && !historyIncomplete && runs.length === intervals.length,
      historyIncomplete,
      turns: chat ? runs.length : null,
      tools: historyIncomplete
        ? null
        : (chat?.turnItems.filter((item) => item.type === "command_execution").length ?? null),
      sent: traffic.filter((item) => item.from === name).length,
      received: traffic.filter((item) => item.to === name).length,
      cost: chatCost(chat, rates),
      tokens: tokens(chat),
    };
  });
  const cost = teamCost(participants.map((p) => p.cost));
  const historyIncomplete = participants.some((p) => p.historyIncomplete);
  const sum = (key: "tokens" | "tools") =>
    participants.reduce<number | null>(
      (total, p) => (total === null || p[key] === null ? null : total + p[key]),
      0,
    );
  const checks = members
    .filter((member) => member.checker || ("roleUnknown" in member && member.roleUnknown))
    .map((member) => {
      const level = "verification" in member ? member.verification : null;
      const status =
        level === "outdated"
          ? "unknown"
          : (member.problems ?? 0) > 0
            ? "fail"
            : level === "partial" || level === "blocked"
              ? level
              : !historyIncomplete &&
                  member.checker &&
                  level === "complete" &&
                  member.problems === 0
                ? "pass"
                : "unknown";
      return {
        name: names.get(member.key)!,
        status,
        evidence:
          level === "outdated"
            ? "Нужна повторная проверка."
            : status === "unknown" || member.problems === null
              ? "Нет подтверждения."
              : member.problems === 0
                ? "Проблем не заявлено."
                : `Проверяющий сообщил о проблемах (${member.problems}).`,
      };
    });
  return {
    status: "Снимок доски",
    historyIncomplete,
    start: participants.flatMap((p) => (p.start ? [p.start] : [])).sort()[0] ?? null,
    end: participants.every((p) => p.end)
      ? participants
          .map((p) => p.end!)
          .sort()
          .at(-1)
      : null,
    toolKind: "command_execution",
    metrics: {
      messages: traffic.length,
      tools: sum("tools"),
      tokens: sum("tokens"),
      cost_usd: cost.complete ? cost.usd : null,
      files: null,
      commits: null,
    },
    cost,
    participants,
    traffic,
    checks,
    notes: [
      ...(historyIncomplete
        ? ["История неполная. Часть событий недоступна, поэтому точное число команд неизвестно."]
        : []),
      "Учтены все доступные события доски, включая сообщения пользователя. Интервалы показывают завершённые ходы. Команды учитываются по записям command_execution.",
      `По тарифам API учтено ${cost.pricedTurns} ходов. Для ${cost.unpricedTurns} ходов нет полной цены. Недоступно чатов (${cost.missingChats}).`,
      ...(!cost.complete && cost.usd !== null
        ? [`Сумма за учтённые ходы составляет ${cost.usd.toFixed(6)} USD.`]
        : []),
    ],
  };
}
