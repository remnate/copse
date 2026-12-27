import * as DateTime from "effect/DateTime";
import type {
  EnsembleChat,
  EnsembleMember,
  EnsembleMessage,
  EnsembleParty,
} from "./ensemble.logic";
import { teamCost, turnsCost, type ModelRates } from "./spend.logic";

function tokens(chat: EnsembleChat | undefined) {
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
      role: !member ? "Ведущий" : member.checker ? "Проверяющий" : "Исполнитель",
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
      turns: chat ? runs.length : null,
      tools: chat?.turnItems.filter((item) => item.type === "command_execution").length ?? null,
      sent: traffic.filter((item) => item.from === name).length,
      received: traffic.filter((item) => item.to === name).length,
      cost: turnsCost(chat?.providerTurns, rates),
      tokens: tokens(chat),
    };
  });
  const cost = teamCost(participants.map((p) => p.cost));
  const sum = (key: "tokens" | "tools") =>
    participants.reduce<number | null>(
      (total, p) => (total === null || p[key] === null ? null : total + p[key]),
      0,
    );
  const checks = members
    .filter((member) => member.checker)
    .map((member) => {
      const level = "verification" in member ? member.verification : null;
      const status =
        level === "outdated"
          ? "unknown"
          : (member.problems ?? 0) > 0
            ? "fail"
            : level === "partial" || level === "blocked"
              ? level
              : level === "complete" && member.problems === 0
                ? "pass"
                : "unknown";
      return {
        name: names.get(member.key)!,
        status,
        evidence:
          level === "outdated"
            ? "Нужна повторная проверка."
            : member.problems === null
              ? "Нет подтверждения."
              : `Проверяющий сообщил о проблемах (${member.problems}).`,
      };
    });
  return {
    status: "Снимок доски",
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
      "Учтены все доступные события доски, включая сообщения пользователя. Интервалы показывают завершённые ходы. Команды учитываются по записям command_execution.",
      `По тарифам API учтено ${cost.pricedTurns} ходов. Для ${cost.unpricedTurns} ходов нет полной цены. Недоступно чатов (${cost.missingChats}).`,
      ...(!cost.complete && cost.usd !== null
        ? [`Сумма за учтённые ходы составляет ${cost.usd.toFixed(6)} USD.`]
        : []),
    ],
  };
}
