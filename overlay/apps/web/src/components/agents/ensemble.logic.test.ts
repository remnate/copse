import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  changedFileCount,
  ensembleBoard,
  ensembleMembers,
  ensembleTiming,
  ensembleTeam,
  excerpt,
  hasEnsemble,
  isEnsembleChat,
  latestChecker,
  latestWords,
  memberTiming,
  memberTone,
  plannedParts,
  questionText,
  taskBrief,
  waitingParts,
  visibleMember,
  type EnsembleChat,
  type EnsembleTask,
} from "./ensemble.logic";

const at = (minute: number) => DateTime.makeUnsafe(Date.UTC(2026, 11, 24, 14, minute));
const lead = ThreadId.make("lead");
const dataAgent = ThreadId.make("data");
const screenAgent = ThreadId.make("screen");
const WORKER = "Read /home/me/.claude/skills/ensemble/worker.md and work by it.\n\n";
const CHECKER = "Read /home/me/.claude/skills/ensemble/checker.md and work by it.\n\n";

type Message = EnsembleChat["messages"][number];
type Run = EnsembleChat["runs"][number];

const task = (input: Partial<EnsembleTask> & Pick<EnsembleTask, "childThreadId">): EnsembleTask =>
  ({
    id: `task-${input.childThreadId}`,
    origin: "app_owned",
    title: "Data",
    prompt: `${WORKER}Count the days.`,
    result: null,
    status: "running",
    startedAt: at(0),
    completedAt: null,
    ...input,
  }) as EnsembleTask;

const message = (input: { readonly id: string } & Omit<Partial<Message>, "id">): Message =>
  ({
    role: "user",
    creationSource: "web",
    text: "",
    runId: null,
    createdAt: at(0),
    ...input,
  }) as unknown as Message;

const run = (id: string, userMessageId: string, startedAt: number, completedAt: number | null) =>
  ({
    id,
    userMessageId,
    status: completedAt === null ? "running" : "completed",
    startedAt: at(startedAt),
    completedAt: completedAt === null ? null : at(completedAt),
  }) as unknown as Run;

const chat = (input: Partial<EnsembleChat>): EnsembleChat => ({
  messages: [],
  subagents: [],
  runs: [],
  runtimeRequests: [],
  turnItems: [],
  checkpoints: [],
  providerTurns: [],
  ...input,
});

const PLAN = `Three parts, no shared files.

1. **Data**: count the days
2. **Screen** — draw the page
3. **Tests:** check odd months`;

describe("plannedParts", () => {
  it("reads the parts of a numbered plan", () => {
    expect(plannedParts(PLAN)).toEqual([
      { title: "Data", brief: "count the days" },
      { title: "Screen", brief: "draw the page" },
      { title: "Tests", brief: "check odd months" },
    ]);
  });

  it("ignores a message with fewer than two parts or a long list", () => {
    expect(plannedParts("1. **Data**: count the days")).toEqual([]);
    expect(plannedParts("- **Point**: text\n".repeat(7))).toEqual([]);
  });
});

describe("excerpt", () => {
  it("keeps the first paragraph without markdown or the checker's count", () => {
    expect(excerpt("**Problems: 2**\n\n- The `month` page [fails](x.md)\n\nMore")).toBe(
      "The month page fails",
    );
    expect(excerpt("It works.\n- **Files:** a.js\n- **Branch:** b")).toBe("It works.");
    expect(excerpt("Left to do:\n\n1. Tests\n2. Docs")).toBe("Left to do: 1. Tests");
  });

  it("cuts a long paragraph at a word", () => {
    const text = excerpt("word ".repeat(100));
    expect(text.length).toBeLessThanOrEqual(281);
    expect(text.endsWith("word…")).toBe(true);
  });
});

it("takes a task's first line after the role file", () => {
  expect(taskBrief(`${WORKER}## Count the days\nDetails`)).toBe("Count the days");
  expect(taskBrief(`Act as the review sub-agent for this task.\n\n${CHECKER}Try it.`)).toBe(
    "Try it.",
  );
  expect(taskBrief(WORKER)).toBe("");
});

describe("questionText", () => {
  it("leaves the parts of a plan to their cards", () => {
    expect(questionText(`${PLAN}\n\n**Start?**`)).toBe("Three parts, no shared files.\n\nStart?");
  });

  it("keeps any other list", () => {
    expect(questionText("Which one?\n- red\n- blue")).toBe("Which one? red blue");
  });
});

it("retains older board events even when the visible page is full", () => {
  const messages = Array.from({ length: 131 }, (_, i) =>
    message({
      id: String(i),
      text: "Request " + i,
      createdAt: at(i),
    }),
  );
  const board = ensembleBoard({
    leadThreadId: lead,
    lead: chat({ messages }),
    members: [],
    chats: new Map(),
  });
  expect(board).toHaveLength(131);
  expect(board.at(-1)?.text).toBe("Request 0");
  expect(board[0]?.text).toBe("Request 130");
});

describe("latestWords", () => {
  const asked = message({ id: "asked" });
  const said = message({ id: "said", role: "assistant", text: "Two files.\n\n- a.js" });

  it("shows what the agent said last, without its list", () => {
    const empty = message({ id: "empty", role: "assistant", text: " " });
    expect(latestWords(chat({ messages: [asked, said, empty] }))).toBe("Two files.");
  });

  it("drops the words from before the last message to the agent", () => {
    expect(latestWords(chat({ messages: [said, asked] }))).toBeNull();
    expect(latestWords(chat({}))).toBeNull();
  });
});

describe("ensembleMembers", () => {
  it("distinguishes workers from the final checker in a Codex-led review", () => {
    const skill = "/home/me/.agents/skills/ensemble";
    const review = (file: string, brief: string) =>
      `Act as the review sub-agent for this task.\n\nRead ${skill}/${file}.md and work by it.\n${brief}`;
    const leadChat = chat({
      subagents: [
        task({ childThreadId: dataAgent, prompt: review("worker", "Review persistence.") }),
        task({ childThreadId: screenAgent, prompt: review("worker", "Review rendering.") }),
        task({
          childThreadId: ThreadId.make("checker"),
          prompt: review("checker", "Verify both findings."),
          status: "completed",
          completedAt: at(9),
          result: "Problems: 2\n\nBoth issues confirmed.",
        }),
      ],
    });
    expect(isEnsembleChat(leadChat)).toBe(true);
    expect(ensembleMembers(leadChat)).toMatchObject([
      { checker: false, brief: "Review persistence." },
      { checker: false, brief: "Review rendering." },
      { checker: true, brief: "Verify both findings.", problems: 2 },
    ]);
  });

  it("retains a compacted checker's findings before its thread is loaded", () => {
    const check = task({
      childThreadId: dataAgent,
      status: "completed",
      completedAt: at(7),
      prompt: "",
      promptOmitted: true,
      result: "Problems: 2\nVerification: complete\n\nTwo defects.",
    });
    const [member] = ensembleMembers({ subagents: [check] });
    expect(member).toMatchObject({ checker: true, problems: 2 });
    expect(memberTone(member!)).toBe("failed");
    const [short] = ensembleMembers({
      subagents: [
        {
          ...check,
          result: "Problems: 2 Verification: complete Two faults …",
          resultOmitted: true,
        },
      ],
    });
    expect(short).toMatchObject({ checker: true, problems: 2, verification: "unconfirmed" });
    const [unknown] = ensembleMembers({
      subagents: [{ ...check, result: "Compacted preview", resultOmitted: true }],
    });
    expect(memberTone(unknown!)).toBe("unverified");
  });

  it("joins the tasks of one agent and marks its second one", () => {
    const members = ensembleMembers({
      subagents: [
        task({
          childThreadId: dataAgent,
          status: "completed",
          completedAt: at(7),
          result: "Done.",
        }),
        task({ childThreadId: screenAgent, title: "Screen", origin: "provider_native" }),
        task({
          childThreadId: dataAgent,
          id: "again" as EnsembleTask["id"],
          prompt: "Fix the empty month.",
          startedAt: at(20),
        }),
      ],
    });
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({
      key: "data",
      title: "Data",
      checker: false,
      state: "again",
      brief: "Fix the empty month.",
      report: null,
    });
    expect(memberTiming(members[0]!)).toEqual({
      status: "running",
      startedAt: "2026-12-24T14:13:00.000Z",
      completedAt: null,
    });
  });

  it("knows the checker by its role file and reads how many problems it found", () => {
    const [checker] = ensembleMembers({
      subagents: [
        task({
          childThreadId: dataAgent,
          prompt: `${CHECKER}Check the page.`,
          status: "completed",
          completedAt: at(9),
          result: "Problems: 1\n\nAn empty month shows NaN.",
        }),
      ],
    });
    const emptied = task({ childThreadId: dataAgent, prompt: "", threadId: lead });
    const opened = message({ id: "task", senderThreadId: lead, text: `${CHECKER}Check the page.` });
    const chats = new Map([["data", chat({ messages: [opened] })]]);
    expect(ensembleMembers({ subagents: [emptied] }, chats)[0]).toMatchObject({
      checker: true,
      brief: "Check the page.",
    });
    expect(checker).toMatchObject({
      checker: true,
      problems: 1,
      report: "An empty month shows NaN.",
      state: "done",
    });
  });
});

describe("a stopped agent", () => {
  const stopped = task({
    childThreadId: dataAgent,
    status: "interrupted",
    completedAt: at(3),
    result: "Child task ended with status interrupted.",
  });

  it("keeps its task on the card in place of T3 Code's notice", () => {
    const [member] = ensembleMembers(chat({ subagents: [stopped] }));
    expect(member).toMatchObject({ state: "stopped", brief: "Count the days.", report: null });
    const board = ensembleBoard({
      leadThreadId: lead,
      lead: chat({ subagents: [stopped] }),
      members: [member!],
      chats: new Map(),
    });
    expect(board.map(({ text }) => text)).toEqual(["Count the days."]);
  });
});

describe("waitingParts", () => {
  it("shows the entire new proposal while an earlier team is still on screen", () => {
    const turnItems = [
      {
        type: "user_input_request",
        status: "waiting",
        questions: [{ question: "1. **Screen**: New view\n2. **Docs**: Write help\nStart?" }],
      },
    ] as unknown as EnsembleChat["turnItems"];
    const parts = waitingParts({ messages: [], turnItems }, [
      { title: "Screen" },
      { title: "API" },
    ]);
    expect(parts.map((p) => p.title)).toEqual(["Screen", "Docs"]);
  });
  const messages = [message({ id: "plan", role: "assistant", text: PLAN })];
  const turnItems: EnsembleChat["turnItems"] = [];

  it("shows the whole plan until work starts, then only what no agent took", () => {
    expect(waitingParts({ messages, turnItems }, []).map((part) => part.title)).toEqual([
      "Data",
      "Screen",
      "Tests",
    ]);
    expect(
      waitingParts({ messages, turnItems }, [{ title: "data" }, { title: "Tests" }]).map(
        ({ title }) => title,
      ),
    ).toEqual(["Screen"]);
  });

  it("reads the plan out of the question whether to start", () => {
    const asked = {
      type: "user_input_request",
      questions: [{ id: "q", question: `${PLAN}\n\nStart?`, options: [] }],
    } as unknown as EnsembleChat["turnItems"][number];
    const parts = waitingParts({ messages: [], turnItems: [asked] }, [{ title: "Screen" }]);
    expect(parts.map((part) => part.title)).toEqual(["Data", "Tests"]);
  });

  it("keeps old results on the board without crediting a new plan for them", () => {
    const leadChat = chat({
      messages: [
        message({ id: "ask", text: "$ensemble next", createdAt: at(10) }),
        message({ id: "parts", role: "assistant", text: PLAN, createdAt: at(11) }),
      ],
      subagents: [
        task({
          childThreadId: dataAgent,
          status: "completed",
          completedAt: at(5),
          result: "Old data.",
        }),
        task({
          childThreadId: screenAgent,
          title: "Checker",
          prompt: CHECKER,
          status: "completed",
          completedAt: at(9),
        }),
      ],
    });
    const members = ensembleMembers(leadChat);
    expect(members.filter(visibleMember)).toEqual([]);
    expect(ensembleTeam(leadChat, members)).toMatchObject({
      planning: true,
      verified: false,
      workers: [],
      checkers: [],
    });
    expect(latestChecker(members)).toBeUndefined();
    expect(waitingParts(leadChat, members)).toEqual(plannedParts(PLAN));
    expect(
      ensembleBoard({ leadThreadId: lead, lead: leadChat, members, chats: new Map() }).some(
        (m) => m.text === "Old data.",
      ),
    ).toBe(true);
    const next = {
      ...leadChat,
      subagents: [...leadChat.subagents, task({ childThreadId: screenAgent, startedAt: at(12) })],
      messages: [
        ...leadChat.messages,
        message({
          id: "summary",
          role: "assistant",
          text: "1. **Data**: done\n2. **Notes**: done",
          createdAt: at(15),
        }),
      ],
    };
    const team = ensembleMembers(next);
    expect(team.filter(visibleMember)).toMatchObject([{ title: "Data", checker: false }]);
    expect(waitingParts(next, team).map((p) => p.title)).toEqual(["Screen", "Tests"]);
  });

  it("switches only when the queued command runs, leaving earlier live work stoppable", () => {
    const leadChat = chat({
      messages: [message({ id: "next", text: "/ensemble more", createdAt: at(5) })],
      runs: [
        { ...run("second", "next", 9, null), status: "queued", startedAt: null, queueHeld: true },
      ],
      subagents: [
        task({ childThreadId: dataAgent }),
        task({
          childThreadId: screenAgent,
          startedAt: at(6),
          status: "completed",
          completedAt: at(7),
        }),
      ],
    });
    expect(ensembleMembers(leadChat).filter(visibleMember)).toHaveLength(2);
    const members = ensembleMembers({ ...leadChat, runs: [run("second", "next", 9, null)] });
    expect(members.filter(visibleMember)).toMatchObject([
      { key: "data", state: "working", earlier: true },
    ]);
  });

  it("uses the last approval after a page of older history is appended", () => {
    const proposal = (ordinal: number, name: string) =>
      ({
        type: "user_input_request",
        status: "completed",
        ordinal,
        questions: [{ question: "1. **Data**: load\n2. **" + name + "**: edit" }],
      }) as unknown as EnsembleChat["turnItems"][number];
    const items = [proposal(5, "New"), proposal(1, "Old")];
    expect(waitingParts({ messages: [], turnItems: items }, [{ title: "Data" }])).toEqual([
      { title: "New", brief: "edit" },
    ]);
    const approved = chat({
      turnItems: [
        { ...items[0]!, startedAt: at(5) },
        { ...items[1]!, startedAt: at(1) },
      ],
      subagents: [task({ childThreadId: dataAgent, status: "completed", completedAt: at(4) })],
    });
    expect(waitingParts(approved, ensembleMembers(approved)).map((p) => p.title)).toEqual([
      "Data",
      "New",
    ]);
  });

  it("does not take a list in another chat for a plan", () => {
    expect(waitingParts({ messages, turnItems }, [{ title: "Research" }])).toEqual([]);
  });
});

it("tells an ensemble from other chats", () => {
  const asked = [message({ id: "ask", text: "$ensemble build the month page" })];
  expect(isEnsembleChat(chat({ messages: asked }))).toBe(true);
  const delegated = chat({ subagents: [task({ childThreadId: dataAgent, prompt: "Look it up" })] });
  expect(isEnsembleChat(delegated)).toBe(false);
  expect(hasEnsemble(delegated)).toBe(true);
  expect(hasEnsemble(chat({ messages: [message({ id: "ask", text: "My ensemble" })] }))).toBe(
    false,
  );
});

it("puts every message on the board once, newest first", () => {
  const leadChat = chat({
    messages: [
      message({ id: "ask", text: "/ensemble Build the month page" }),
      message({
        id: "started",
        role: "assistant",
        text: "Two agents started.",
        runId: "r1" as never,
      }),
      message({
        id: "wake",
        creationSource: "server",
        text: "Delegated task finished",
        createdAt: at(7),
      }),
      message({
        id: "waits",
        role: "assistant",
        text: "Waiting for Screen.",
        runId: "r2" as never,
      }),
      message({
        id: "question",
        creationSource: "mcp",
        senderThreadId: screenAgent,
        text: "Which hours?",
        createdAt: at(10),
      }),
      message({ id: "report", role: "assistant", text: "All done.", runId: "r3" as never }),
    ],
    runs: [run("r1", "ask", 0, 2), run("r2", "wake", 7, 8), run("r3", "wake", 20, 22)],
    subagents: [
      task({
        childThreadId: dataAgent,
        status: "completed",
        completedAt: at(7),
        result: "Counted.",
      }),
      task({
        childThreadId: screenAgent,
        title: "Screen",
        prompt: `${WORKER}Draw the page.`,
        startedAt: at(1),
        status: "completed",
        completedAt: at(20),
        result: "Drawn.",
      }),
    ],
  });
  // The lead's record of a finished task is cut on the wire; the agent's chat has all of it.
  const screenChat = chat({
    runs: [run("s1", "task", 1, 20)],
    messages: [
      message({
        id: "drawn",
        role: "assistant",
        text: "The page is drawn.\n\nFiles: a, b",
        runId: "s1" as never,
      }),
      message({
        id: "task",
        creationSource: "mcp",
        senderThreadId: lead,
        text: `${WORKER}Draw the page.`,
        createdAt: at(1),
      }),
      message({
        id: "reply",
        creationSource: "mcp",
        senderThreadId: lead,
        text: "From the timer.",
        createdAt: at(12),
      }),
    ],
  });
  const chats = new Map([["screen", screenChat]]);
  expect(ensembleMembers(leadChat, chats)[1]?.report).toBe("The page is drawn.");
  const board = ensembleBoard({
    leadThreadId: lead,
    lead: leadChat,
    members: ensembleMembers(leadChat, chats),
    chats,
  });
  const name = (party: (typeof board)[number]["from"]) =>
    typeof party === "string" ? party : party.member;
  expect(board.map(({ from, to, text }) => `${name(from)} > ${name(to)}: ${text}`)).toEqual([
    "lead > you: All done.",
    "screen > lead: The page is drawn.",
    "lead > screen: From the timer.",
    "screen > lead: Which hours?",
    "data > lead: Counted.",
    "lead > you: Two agents started.",
    "lead > screen: Draw the page.",
    "you > lead: Build the month page",
    "lead > data: Count the days.",
  ]);
});

it("puts an answered question on the board and leaves an open one to its card", () => {
  const item = (requestId: string) => ({
    type: "user_input_request",
    requestId,
    questions: [
      { id: "q", question: "Which hours?", options: [{ label: "Timer", value: "timer" }] },
    ],
  });
  const request = (id: string, status: string) => ({
    id,
    kind: "user_input",
    status,
    createdAt: at(1),
    resolvedAt: status === "resolved" ? at(2) : null,
    ...(status === "resolved" ? { answers: { q: "timer" } } : {}),
  });
  const leadChat = chat({
    messages: [message({ id: "copy", text: "Which hours?\nTimer", createdAt: at(2) })],
    turnItems: [item("one"), item("two")] as unknown as EnsembleChat["turnItems"],
    runtimeRequests: [
      request("one", "resolved"),
      request("two", "pending"),
    ] as unknown as EnsembleChat["runtimeRequests"],
  });
  const board = ensembleBoard({
    leadThreadId: lead,
    lead: leadChat,
    members: [],
    chats: new Map(),
  });
  expect(board.map(({ from, to, text }) => [from, to, text])).toEqual([
    ["you", "lead", "Timer"],
    ["lead", "you", "Which hours?"],
  ]);
});

it("attributes replies to the answering agent and preserves similar user text", () => {
  const leadChat = chat({
    messages: [
      message({ id: "async-answer:req", text: "Start?\nYes", createdAt: at(3) }),
      message({ id: "independent", text: "Start? Another task.", createdAt: at(4) }),
    ],
    runtimeRequests: [
      {
        id: "req",
        kind: "user_input",
        createdAt: at(1),
        resolvedAt: at(2),
        status: "resolved",
        answers: { q: "Yes" },
      },
    ] as unknown as EnsembleChat["runtimeRequests"],
    turnItems: [
      {
        type: "user_input_request",
        requestId: "req",
        questions: [{ question: "Start?", id: "q", options: [] }],
        answeredBy: { threadId: dataAgent },
      },
    ] as unknown as EnsembleChat["turnItems"],
  });
  const board = ensembleBoard({
    leadThreadId: lead,
    lead: leadChat,
    members: [],
    chats: new Map(),
  });
  expect(board.map(({ from, to, text }) => [from, to, text])).toEqual([
    ["you", "lead", "Start? Another task."],
    [{ member: dataAgent }, "lead", "Yes"],
    ["lead", { member: dataAgent }, "Start?"],
  ]);
});

it("counts each changed file once, also when the list arrives cut", () => {
  const checkpoint = (paths: ReadonlyArray<string>, extra: object = {}) => ({
    status: "ready",
    appRunOrdinal: 1,
    files: paths.map((path) => ({ path })),
    ...extra,
  });
  const count = (checkpoints: ReadonlyArray<object>) =>
    changedFileCount({ checkpoints: checkpoints as unknown as EnsembleChat["checkpoints"] });
  expect(count([])).toBe(0);
  expect(count([checkpoint(["a", "b"]), checkpoint(["b", "c"])])).toBe(3);
  expect(count([checkpoint(["a"], { appRunOrdinal: null })])).toBe(0);
  expect(count([checkpoint(["a"], { filesTotal: { count: 40 } })])).toBe(40);
});

it("measures from the first run to the last end", () => {
  const runs = [run("r1", "ask", 0, 2), run("r2", "wake", 7, 9)];
  expect(ensembleTiming({ runs }, false)).toEqual({
    status: "completed",
    startedAt: "2026-12-24T14:00:00.000Z",
    completedAt: "2026-12-24T14:09:00.000Z",
  });
  expect(ensembleTiming({ runs }, true)?.completedAt).toBeNull();
  expect(ensembleTiming({ runs: [] }, true)).toBeNull();
});

describe("checker evidence", () => {
  const checked = "Problems: 0\nVerification: complete\n\nThe fresh build passed.";
  const finding = "Problems: 2\nVerification: complete\n\nTwo broken paths.";
  const review = (result: string | null, input: Partial<EnsembleTask> = {}) =>
    task({
      childThreadId: dataAgent,
      threadId: lead,
      status: "completed",
      prompt: CHECKER + "Test it.",
      completedAt: at(5),
      result,
      ...input,
    });
  const recheck = (result: string | null) =>
    review(result, {
      id: "again" as EnsembleTask["id"],
      prompt: "Check the fix.",
      startedAt: at(7),
      completedAt: at(9),
    });
  const oldRun = run("first", "q1", 0, 5);
  const oldAnswer = message({ id: "answer", role: "assistant", text: checked, runId: oldRun.id });
  const staleChat = chat({ runs: [oldRun], messages: [oldAnswer] });

  it.each([
    [null, null, "unconfirmed"],
    ["Child task ended with status completed.", null, "unconfirmed"],
    ["I couldn't run the tests.", null, "unconfirmed"],
    ["Problems: 0\n\nNo test access.", 0, "unconfirmed"],
    ["Problems: 0.5\nVerification: complete\n\nBad count.", null, "unconfirmed"],
    ["Problems: 0\nVerification: complete", 0, "unconfirmed"],
    ["Problems: 0\nVerification: complete-ish\n\nMaybe.", 0, "unconfirmed"],
    ["Problems: 0\nVerification: partial\n\nSkipped mobile.", 0, "partial"],
    ["Problems: 0\r\nVerification: blocked\r\n\r\nNo access.", 0, "blocked"],
    ["Problems: 1\nVerification: partial\n\nA crash.", 1, "partial"],
    [checked, 0, "unconfirmed"],
    ["Problems: 0\nVerification: complete\n\nТесты не запускались.", 0, "unconfirmed"],
    [finding, 2, "complete"],
  ] as const)("reads %s conservatively", (result, problems, verification) => {
    expect(ensembleMembers({ subagents: [review(result)] })[0]).toMatchObject({
      problems,
      verification,
    });
  });

  it("only marks a complete check with zero issues as successful", () => {
    const tone = (result: string | null, input?: Partial<EnsembleTask>) =>
      memberTone(ensembleMembers({ subagents: [review(result, input)] })[0]!);
    expect(tone(null)).toBe("unverified");
    expect(tone("Problems: 0\n\nLooks good.")).toBe("unverified");
    expect(tone("Problems: 0\nVerification: blocked\n\nNo access.")).toBe("unverified");
    expect(tone("Problems: 1\nVerification: partial\n\nA crash.")).toBe("failed");
    expect(tone(checked)).toBe("unverified");
    expect(tone(finding)).toBe("failed");
    expect(tone(checked, { status: "failed" })).toBe("failed");
    expect(tone(checked, { status: "cancelled" })).toBe("idle");
    expect(tone(checked, { status: "running", completedAt: null })).toBe("working");
  });

  it("shows the evidence in the excerpt", () => {
    expect(excerpt(checked)).toBe("The fresh build passed.");
    expect(excerpt("Verification: complete\n\nOrdinary text.")).toContain("Verification: complete");
  });

  it("uses the latest task even when the child chat is behind", () => {
    const [current] = ensembleMembers(
      { subagents: [review(checked), recheck(finding)] },
      new Map([[dataAgent, staleChat]]),
    );
    expect(current).toMatchObject({
      problems: 2,
      report: "Two broken paths.",
      brief: "Check the fix.",
    });
  });

  it("keeps the current result when earlier task records are absent", () => {
    const [current] = ensembleMembers(
      { subagents: [review(null, { startedAt: at(7), completedAt: at(9) })] },
      new Map([[dataAgent, staleChat]]),
    );
    expect(current).toMatchObject({ problems: null, report: null, verification: "unconfirmed" });
  });

  it("does not replace a final verdict with an earlier message in the same chat", () => {
    const [current] = ensembleMembers(
      { subagents: [review(finding)] },
      new Map([[dataAgent, staleChat]]),
    );
    expect(current).toMatchObject({ problems: 2, report: "Two broken paths." });
  });

  it("treats shell wrapping and successful guard receipts as equivalent evidence", () => {
    const wrapped = { ...cmd, input: "/bin/zsh -lc '" + cmd.input + "'" };
    expect(memberTone(checkedMember([wrapped]))).toBe("done");
    expect(memberTone(checkedMember([{ ...wrapped, input: wrapped.input + "; true" }]))).toBe(
      "unverified",
    );
    expect(
      memberTone(
        checkedMember([{ ...cmd, input: cmd.input.replace(".local/share/copse", "project") }]),
      ),
    ).toBe("unverified");
    const claude = {
      ...cmd,
      exitCode: undefined,
      outputOmitted: false,
      output: "All tests passed\nVerified snapshot " + digest + "\n",
    };
    expect(memberTone(checkedMember([claude]))).toBe("done");
    expect(
      memberTone(checkedMember([{ ...claude, output: "Verified snapshot " + "0".repeat(64) }])),
    ).toBe("unverified");
    expect(memberTone(checkedMember([{ ...claude, exitCode: 1 }]))).toBe("unverified");
  });

  it("accepts a Claude receipt with a trailing Node warning but never a failed or conflicting check", () => {
    const ok = {
      ...cmd,
      exitCode: undefined,
      outputOmitted: false,
      output:
        "Verified snapshot " +
        digest +
        "\n(node:123) ExperimentalWarning: VM Modules is experimental\n(Use `node --trace-warnings ...` to show where the warning was created)",
    };
    expect(memberTone(checkedMember([ok]))).toBe("done");
    expect(memberTone(checkedMember([{ ...ok, status: "failed" }]))).toBe("unverified");
    expect(memberTone(checkedMember([{ ...ok, output: ok.output + "\nCheck failed" }]))).toBe(
      "unverified",
    );
    expect(
      memberTone(
        checkedMember([{ ...ok, output: ok.output + "\nVerified snapshot " + "0".repeat(64) }]),
      ),
    ).toBe("unverified");
  });

  it("keeps findings while a compact child has its prompt but no final message", () => {
    const compressed = review("Problems: 2 Verification: complete Two issues…", {
      prompt: "",
      promptOmitted: true,
      resultOmitted: true,
    });
    const child = chat({
      runs: [oldRun],
      messages: [message({ id: "q1", text: assignment, senderThreadId: lead })],
    });
    const [m] = ensembleMembers({ subagents: [compressed] }, new Map([[dataAgent, child]]));
    expect(m).toMatchObject({ checker: true, problems: 2 });
    expect(memberTone(m!)).toBe("failed");
  });

  it("tracks a restart chain using the original brief but only the final execution", () => {
    const stopped = { ...oldRun, status: "interrupted" as const };
    const next = {
      ...run("r2", "q2", 5, 6),
      restartContinuationOfRunId: stopped.id,
      status: "interrupted" as const,
    };
    const final = { ...run("r3", "q3", 7, 8), restartContinuationOfRunId: next.id };
    const verdict = (items: object[]) => {
      const child = chat({
        runs: [stopped, next, final],
        messages: [
          message({ id: "q1", text: assignment, senderThreadId: lead }),
          message({ id: "q2", text: "Continue after restart", creationSource: "server" }),
          message({ id: "q3", text: "Continue after restart", creationSource: "server" }),
        ],
        turnItems: items as EnsembleChat["turnItems"],
      });
      return memberTone(
        ensembleMembers(
          { subagents: [review(receipt, { completedAt: at(9) })] },
          new Map([[dataAgent, child]]),
        )[0]!,
      );
    };
    const last = { ...cmd, runId: final.id, completedAt: at(8) };
    expect(verdict([cmd, { ...last, exitCode: 1, status: "failed" }])).toBe("unverified");
    expect(verdict([cmd])).toBe("unverified");
    expect(verdict([last])).toBe("done");
  });

  it("requires both the command and a restored answer to belong to the final attempt", () => {
    const active = { ...oldRun, activeAttemptId: "second" as Run["activeAttemptId"] };
    const providerTurns = [
      { id: "old-turn", runAttemptId: "first", status: "interrupted" },
      { id: "new-turn", runAttemptId: "second", status: "completed" },
    ] as unknown as EnsembleChat["providerTurns"];
    const verdict = (commandTurn: string | null, answerTurn: string) => {
      const child = chat({
        runs: [active],
        providerTurns,
        messages: [{ ...oldAnswer, text: receipt }],
        turnItems: [
          { ...cmd, providerTurnId: commandTurn, ordinal: 3 },
          {
            type: "assistant_message",
            messageId: oldAnswer.id,
            runId: active.id,
            providerTurnId: answerTurn,
            ordinal: 4,
          },
        ] as unknown as EnsembleChat["turnItems"],
      });
      return memberTone(
        ensembleMembers(
          { subagents: [review(null, { prompt: assignment, resultOmitted: true })] },
          new Map([[dataAgent, child]]),
        )[0]!,
      );
    };
    expect(verdict("old-turn", "new-turn")).toBe("unverified");
    expect(verdict(null, "new-turn")).toBe("unverified");
    expect(verdict("new-turn", "old-turn")).toBe("unverified");
    expect(verdict("new-turn", "new-turn")).toBe("done");
  });

  it("does not pair a previous attempt's full task summary with a new guard", () => {
    const active = { ...oldRun, activeAttemptId: "second" as Run["activeAttemptId"] };
    const providerTurns = [
      { id: "old", runAttemptId: "first", status: "interrupted" },
      { id: "new", runAttemptId: "second", status: "completed" },
    ] as unknown as EnsembleChat["providerTurns"];
    const verdict = (fresh: string | null) => {
      const answers = [
        { ...oldAnswer, text: receipt },
        ...(fresh ? [{ ...oldAnswer, id: "new-msg" as Message["id"], text: fresh }] : []),
      ];
      const child = chat({
        runs: [active],
        providerTurns,
        messages: answers,
        turnItems: [
          {
            type: "assistant_message",
            runId: active.id,
            providerTurnId: "old",
            messageId: oldAnswer.id,
            ordinal: 1,
            status: "interrupted",
          },
          { ...cmd, providerTurnId: "new", ordinal: 2 },
          ...(fresh
            ? [
                {
                  type: "assistant_message",
                  runId: active.id,
                  providerTurnId: "new",
                  messageId: "new-msg",
                  ordinal: 3,
                  status: "completed",
                },
              ]
            : []),
        ] as unknown as EnsembleChat["turnItems"],
      });
      const [m] = ensembleMembers(
        { subagents: [review(receipt, { prompt: assignment })] },
        new Map([[dataAgent, child]]),
      );
      return memberTone(m!);
    };
    expect(verdict(null)).toBe("unverified");
    expect(verdict(finding)).toBe("failed");
    expect(verdict(receipt)).toBe("done");
  });

  it("uses the actual final execution when a queued recheck runs out of submission order", () => {
    const latest = { ...recheck(receipt), startedAt: at(4) };
    const moved = { ...run("moved", "q2", 7, 9), delegatedTaskId: latest.id, ordinal: 2 };
    const previous = review(finding, {
      id: "earlier" as EnsembleTask["id"],
      startedAt: at(5),
      completedAt: at(6),
    });
    const earlier = { ...run("earlier", "q3", 5, 6), delegatedTaskId: previous.id, ordinal: 3 };
    const child = chat({
      runs: [oldRun, moved, earlier],
      turnItems: [
        { ...cmd, runId: moved.id, completedAt: at(8) },
      ] as unknown as EnsembleChat["turnItems"],
    });
    const [current] = ensembleMembers(
      { subagents: [review(finding), { ...latest, prompt: assignment }, previous] },
      new Map([[dataAgent, child]]),
    );
    expect(memberTone(current!)).toBe("done");
  });

  it("does not certify an older parent task over a newer child edit", () => {
    const other = { ...run("next", "q2", 6, 8), delegatedTaskId: "other" as EnsembleTask["id"] };
    const child = chat({
      runs: [oldRun, other],
      turnItems: [
        cmd,
        { type: "file_change", runId: other.id, completedAt: at(7) },
      ] as unknown as EnsembleChat["turnItems"],
    });
    const [m] = ensembleMembers(
      { subagents: [review(receipt, { prompt: assignment })] },
      new Map([[dataAgent, child]]),
    );
    expect(memberTone(m!)).toBe("unverified");
  });

  it("allows a new successful check after a closed team, but never for failed or stopped work", () => {
    const leadChat = chat({
      messages: [message({ id: "cmd", text: "/ensemble run", createdAt: at(0) })],
      subagents: [
        task({
          childThreadId: screenAgent,
          startedAt: at(-4),
          completedAt: at(-1),
          status: "completed",
        }),
        review(receipt, { prompt: assignment }),
      ],
    });
    const chats = new Map([
      [
        dataAgent,
        chat({ runs: [oldRun], turnItems: [cmd] as unknown as EnsembleChat["turnItems"] }),
      ],
    ]);
    // The only worker belongs to the earlier team.
    expect(ensembleTeam(leadChat, ensembleMembers(leadChat, chats)).verified).toBe(false);
    chats.set(screenAgent, chat({}));
    for (const status of ["failed", "cancelled", "completed"] as const) {
      const current = {
        ...leadChat,
        subagents: [
          ...leadChat.subagents,
          task({ childThreadId: screenAgent, status, completedAt: at(0), result: "Implemented." }),
        ],
      };
      expect(ensembleTeam(current, ensembleMembers(current, chats)).verified).toBe(
        status === "completed",
      );
    }
  });

  it("withholds success until the worker's history is available", () => {
    const work = task({
      childThreadId: screenAgent,
      status: "completed",
      startedAt: at(0),
      completedAt: at(0),
    });
    const check = review(receipt, { prompt: assignment });
    const chats = new Map([
      [
        dataAgent,
        chat({ runs: [oldRun], turnItems: [cmd] as unknown as EnsembleChat["turnItems"] }),
      ],
    ]);
    const verdict = () => memberTone(ensembleMembers({ subagents: [check, work] }, chats)[0]!);
    expect(verdict()).toBe("unverified");
    chats.set(screenAgent, chat({ historyIncomplete: true }));
    expect(verdict()).toBe("unverified");
    chats.set(screenAgent, chat({}));
    expect(verdict()).toBe("done");
    chats.set(
      screenAgent,
      chat({
        turnItems: [
          { type: "file_change", completedAt: at(6) },
        ] as unknown as EnsembleChat["turnItems"],
      }),
    );
    expect(verdict()).toBe("unverified");
  });

  it("withholds success while a later edit could be folded away", () => {
    const folded = { ...cmd, deferredWork: { cursor: "hidden", itemCount: 151, lastOrdinal: 151 } };
    expect(memberTone(checkedMember([folded]))).toBe("unverified");
    expect(memberTone(checkedMember([folded, cmd]))).toBe("unverified");
    const child = chat({
      runs: [oldRun],
      turnItems: [cmd] as unknown as EnsembleChat["turnItems"],
    });
    const [m] = ensembleMembers(
      { subagents: [review(receipt, { prompt: assignment })] },
      new Map([[dataAgent, { ...child, historyIncomplete: true }]]),
    );
    expect(memberTone(m!)).toBe("unverified");
  });

  it("uses event order after history pages are appended", () => {
    const change = { type: "file_change", runId: oldRun.id, ordinal: 12, completedAt: at(3) };
    expect(memberTone(checkedMember([change, { ...cmd, ordinal: 11 }]))).toBe("unverified");
    expect(memberTone(checkedMember([{ ...cmd, ordinal: 13 }, change]))).toBe("done");
  });

  it("does not reuse an old answer when the latest run has no report", () => {
    const latest = recheck(null);
    const child = chat({
      ...staleChat,
      runs: [oldRun, { ...run("second", "q2", 7, 9), delegatedTaskId: latest.id }],
    });
    for (const snapshot of [staleChat, child]) {
      const [current] = ensembleMembers(
        { subagents: [review(checked), latest] },
        new Map([[dataAgent, snapshot]]),
      );
      expect(current).toMatchObject({ problems: null, report: null, verification: "unconfirmed" });
    }
  });

  it("restores a compacted recheck only from its own run", () => {
    const latest = recheck(null);
    const second = { ...run("second", "q2", 7, 9), delegatedTaskId: latest.id };
    const child = chat({
      runs: [oldRun, second, run("other", "unrelated", 10, 12)],
      messages: [
        oldAnswer,
        message({ id: "secondAnswer", role: "assistant", text: finding, runId: second.id }),
        message({ id: "otherAnswer", role: "assistant", text: checked, runId: "other" as never }),
      ],
    });
    const [current] = ensembleMembers(
      { subagents: [review(checked), latest] },
      new Map([[dataAgent, child]]),
    );
    expect(current).toMatchObject({ problems: 2, report: "Two broken paths." });
  });

  const digest = "d".repeat(64);
  const assignment = CHECKER + "Check this version.\nSnapshot: " + digest + "\nCheck: npm test";
  const receipt = checked.replace("complete", "complete\nSnapshot: " + digest);
  const cmd = {
    type: "command_execution",
    input:
      "python3 -I /home/me/.local/share/copse/ensemble-guard.py verify " + digest + " -- npm test",
    runId: oldRun.id,
    status: "completed",
    exitCode: 0,
    completedAt: at(4),
    outputOmitted: true,
  };
  function checkedMember(items: object[], result = receipt, prompt = assignment) {
    const child = chat({ runs: [oldRun], turnItems: items as EnsembleChat["turnItems"] });
    return ensembleMembers(
      { subagents: [review(result, { prompt })] },
      new Map([[dataAgent, child]]),
    )[0]!;
  }

  it("trusts a final guard receipt over a word in a test title when the provider omitted the exit code", () => {
    const verified = {
      ...cmd,
      exitCode: undefined,
      outputIndicatesFailure: true,
      outputOmitted: false,
      output:
        "ok 1 - returns ENOENT for missing file\n# pass 1\n# fail 0\nVerified snapshot " +
        digest +
        "\n",
    };
    expect(memberTone(checkedMember([verified]))).toBe("done");
    for (const change of [
      { exitCode: 1 },
      { status: "failed" },
      { outputOmitted: true },
      { output: verified.output + "Exit code 1" },
      { output: "ENOENT\n" },
      { output: verified.output.replace(digest, "a".repeat(64)) },
    ]) {
      expect(memberTone(checkedMember([{ ...verified, ...change }]))).toBe("unverified");
    }
  });

  describe("team verdict", () => {
    const proposal = (time: number, text: string) =>
      ({
        type: "user_input_request",
        status: "completed",
        ordinal: time,
        startedAt: at(time),
        questions: [{ question: text }],
      }) as unknown as EnsembleChat["turnItems"][number];
    const plan = proposal(-4, "1. **API**: handle requests\n2. **UI**: render results\nStart?");
    const format = proposal(-1, "Export format?\n1. **JSON**: objects\n2. **CSV**: spreadsheet");
    const api = task({
      childThreadId: ThreadId.make("api"),
      title: "API",
      result: "Implemented.",
      status: "completed",
      startedAt: at(-3),
      completedAt: at(-2),
    });
    const ui = task({ ...api, childThreadId: ThreadId.make("ui"), title: "UI" });
    const checker = review(receipt, { title: "Checker", prompt: assignment });
    const verdict = (workers: EnsembleTask[], checks = [checker], items = [plan]) => {
      const source = chat({
        messages: [message({ id: "ask", text: "$ensemble integrate", createdAt: at(-5) })],
        turnItems: items,
        subagents: [...workers, ...checks],
      });
      const chats = new Map<string, EnsembleChat>(
        source.subagents.map((t) => [t.childThreadId!, chat({})]),
      );
      chats.set(
        dataAgent,
        chat({ runs: [oldRun], turnItems: [cmd] as unknown as EnsembleChat["turnItems"] }),
      );
      return ensembleTeam(source, ensembleMembers(source, chats));
    };
    it.each([
      null,
      "",
      "  ",
      "Child task ended with status completed.",
      "Child task completed without an assistant result.",
      "Child task completed without an assistant result.\n\nThe provider stopped.",
    ])("requires a real worker result instead of %j", (result) => {
      const team = verdict([{ ...api, result }, ui]);
      expect(team.verified).toBe(false);
      expect(memberTone(team.workers[0]!)).toBe("unverified");
      expect(team.workers[0]?.report).toBeNull();
    });
    it("rejects a mismatched worker, while accepting T3 thinking suffixes and model aliases", () => {
      const requested = { ...api, model: "claude-opus-5-6" };
      expect(verdict([{ ...requested, executedModel: "claude-sonnet-5-6" }, ui]).verified).toBe(
        false,
      );
      expect(verdict([{ ...requested, executedModel: "claude-opus-5-6-xhigh" }, ui]).verified).toBe(
        true,
      );
      expect(verdict([{ ...api, model: "gpt-5.4", executedModel: "5.4" }, ui]).verified).toBe(true);
      expect(
        verdict([{ ...api, model: "gpt-5.4", executedModel: "gpt-5.4-mini" }, ui]).verified,
      ).toBe(false);
    });
    it("keeps a checker model warning on the card and board despite a clean child answer", () => {
      const requested = "gpt-6.3-astra";
      const actual = "gpt-6.2-sol";
      const warning =
        "Requested model " + requested + "; the provider reported running " + actual + ".";
      for (const source of ["notice", "turn", "task"]) {
        const reviewTask = {
          ...checker,
          model: requested,
          result: source === "notice" ? warning + "\n\n" + receipt : receipt,
          ...(source === "task" ? { executedModel: actual } : {}),
        };
        const leadChat = chat({ subagents: [api, ui, reviewTask] });
        const attempt = {
          ...oldRun,
          activeAttemptId: "active" as NonNullable<Run["activeAttemptId"]>,
        };
        const child = chat({
          runs: [attempt],
          messages: [{ ...oldAnswer, text: receipt }],
          providerTurns: [
            {
              id: "turn",
              runAttemptId: "active",
              ordinal: 1,
              model: source === "turn" ? actual : requested,
            },
          ] as unknown as EnsembleChat["providerTurns"],
          turnItems: [
            { ...cmd, providerTurnId: "turn", ordinal: 1 },
            {
              type: "assistant_message",
              providerTurnId: "turn",
              runId: attempt.id,
              messageId: oldAnswer.id,
              ordinal: 2,
            },
          ] as unknown as EnsembleChat["turnItems"],
        });
        const chats = new Map<string, EnsembleChat>([
          [dataAgent, child],
          [api.childThreadId!, chat({})],
          [ui.childThreadId!, chat({})],
        ]);
        const members = ensembleMembers(leadChat, chats);
        const team = ensembleTeam(leadChat, members);
        expect(team.verified).toBe(false);
        expect(team.checkers[0]).toMatchObject({
          modelWarning: { requested, actual },
          verification: "unconfirmed",
        });
        expect(
          ensembleBoard({ leadThreadId: lead, lead: leadChat, members, chats }).filter(
            (event) => event.text.includes(requested) && event.text.includes(actual),
          ),
        ).toHaveLength(1);
      }
    });
    it("keeps the previous mismatch on the board after a corrected follow-up", () => {
      const old = { ...api, model: "claude-opus-5-6", executedModel: "claude-sonnet-5-6" };
      const next = {
        ...api,
        id: "retry" as EnsembleTask["id"],
        startedAt: at(0),
        completedAt: at(1),
      };
      const source = chat({ subagents: [old, next] });
      const members = ensembleMembers(source);
      expect(members[0]?.modelWarning).toBeNull();
      expect(
        ensembleBoard({ leadThreadId: lead, lead: source, members, chats: new Map() }).filter(
          (event) => event.text.includes("claude-sonnet-5-6"),
        ),
      ).toHaveLength(1);
    });

    it("can expand an empty compacted worker summary from the linked run", () => {
      const work = task({
        childThreadId: dataAgent,
        status: "completed",
        completedAt: at(5),
        result: "",
        resultOmitted: true,
      });
      const real = chat({ runs: [oldRun], messages: [{ ...oldAnswer, text: "Work delivered." }] });
      const [worker] = ensembleMembers(chat({ subagents: [work] }), new Map([[dataAgent, real]]));
      expect(worker?.report).toBe("Work delivered.");
      expect(memberTone(worker!)).toBe("done");
    });

    it("accounts for each approved worker even when no worker matches", () => {
      expect(verdict([api, ui]).verified).toBe(true);
      expect(verdict([])).toMatchObject({
        planned: [{ title: "API" }, { title: "UI" }],
        verified: false,
      });
      expect(verdict([{ ...api, title: "Unrelated" }]).verified).toBe(false);
      expect(verdict([api], [{ ...checker, title: "UI" }])).toMatchObject({
        planned: [{ title: "UI" }],
        verified: false,
      });
      expect(
        verdict([api], [checker], [proposal(-4, "1. **API**: first\n2. **API**: second")]).verified,
      ).toBe(false);
    });
    it("does not reassign workers after a follow-up question or lose a failed assignment", () => {
      const failed = { ...ui, status: "failed" as const };
      expect(verdict([api, failed], [checker], [format, plan])).toMatchObject({
        workers: [{ title: "API" }, { title: "UI", state: "failed" }],
        verified: false,
      });
      expect(verdict([api, ui], [checker], [plan, format]).verified).toBe(true);
      expect(verdict([api, failed], [checker], [format]).verified).toBe(false);
    });
    it("starts the explicitly labelled next plan even after an earlier assignment", () => {
      const next = proposal(-1, "Ensemble\n1. **Test**: check\n2. **Docs**: explain");
      expect(verdict([api, ui], [checker], [next, plan])).toMatchObject({
        workers: [],
        planned: [{ title: "Test" }, { title: "Docs" }],
        verified: false,
      });
    });
    it("requires a fresh review after overlapping findings independent of reply order", () => {
      const trouble = review(finding, {
        childThreadId: screenAgent,
        startedAt: at(1),
        completedAt: at(3),
      });
      expect(verdict([api, ui], [trouble, checker]).verified).toBe(false);
      expect(verdict([api, ui], [checker, { ...trouble, completedAt: at(6) }]).verified).toBe(
        false,
      );
      expect(
        verdict([api, ui], [{ ...trouble, startedAt: at(-2), completedAt: at(-1) }, checker])
          .verified,
      ).toBe(true);
    });
  });

  it("matches the assigned check to the observed command and current snapshot", () => {
    expect(memberTone(checkedMember([cmd]))).toBe("done");
    expect(checkedMember([cmd]).report).toBe("The fresh build passed.");
    expect(memberTone(checkedMember([]))).toBe("unverified");
    expect(memberTone(checkedMember([cmd], checked))).toBe("unverified");
    expect(memberTone(checkedMember([cmd], receipt, CHECKER))).toBe("unverified");
    expect(memberTone(checkedMember([cmd], receipt.replace(digest, "a".repeat(64))))).toBe(
      "unverified",
    );
    expect(
      memberTone(checkedMember([cmd], receipt, assignment.replace("npm test", "npm run build"))),
    ).toBe("unverified");
  });

  it.each([
    { status: "failed" },
    { exitCode: 1 },
    { exitCode: undefined },
    { runId: "other" },
    { input: cmd.input + " || true" },
    { input: "echo " + cmd.input },
    { outputIndicatesFailure: true },
    { completedAt: null },
  ])("rejects missing or contradictory command evidence %j", (patch) => {
    expect(memberTone(checkedMember([{ ...cmd, ...patch }]))).toBe("unverified");
  });

  it("does not reuse an earlier check after a failure or file change", () => {
    expect(memberTone(checkedMember([cmd, { ...cmd, exitCode: 1 }]))).toBe("unverified");
    expect(
      memberTone(
        checkedMember([cmd, { type: "file_change", runId: oldRun.id, completedAt: at(4) }]),
      ),
    ).toBe("unverified");
  });

  it("marks a stale review after the lead edits the result", () => {
    const turnItems = [
      { type: "file_change", status: "completed", completedAt: at(8) },
    ] as unknown as EnsembleChat["turnItems"];
    expect(ensembleMembers({ subagents: [review(checked)], turnItems })[0]?.verification).toBe(
      "outdated",
    );
  });

  it("chooses the latest checker assignment even when it reuses the first chat", () => {
    const first = review(checked);
    const second = review(checked, {
      childThreadId: screenAgent,
      startedAt: at(6),
      completedAt: at(7),
    });
    const checkers = ensembleMembers({ subagents: [first, second, recheck(finding)] });
    expect(latestChecker(checkers)).toMatchObject({ threadId: dataAgent, problems: 2 });
    expect(latestChecker([])).toBeUndefined();
  });

  it("selects the final assistant turn item when messages share a timestamp", () => {
    const child = chat({
      runs: [oldRun],
      messages: [
        message({ id: "final", runId: oldRun.id, role: "assistant", text: receipt }),
        message({ id: "progress", runId: oldRun.id, role: "assistant", text: "Working." }),
      ],
      turnItems: [
        cmd,
        {
          type: "assistant_message",
          messageId: "final",
          runId: oldRun.id,
          ordinal: 9,
          phase: "final_answer",
        },
        {
          type: "assistant_message",
          messageId: "progress",
          runId: oldRun.id,
          ordinal: 7,
          phase: "commentary",
        },
      ] as unknown as EnsembleChat["turnItems"],
    });
    const [m] = ensembleMembers(
      {
        subagents: [
          review("Problems: 0 Verification: complete…", {
            prompt: assignment,
            resultOmitted: true,
          }),
        ],
      },
      new Map([[dataAgent, child]]),
    );
    expect(m).toMatchObject({ report: "The fresh build passed.", verification: "complete" });
  });

  it("invalidates a check on a later changed checkpoint, not a late capture of the original run", () => {
    const check = review(receipt, { prompt: assignment, startedAt: at(1) });
    const checkRun = run("check", "q", 1, 5);
    const checkedChat = chat({
      runs: [checkRun],
      turnItems: [{ ...cmd, runId: checkRun.id }] as unknown as EnsembleChat["turnItems"],
    });
    const source = (start: number, count: number) =>
      chat({
        runs: [{ ...run("edit", "edit", start, 8), ordinal: 2 }],
        checkpoints: [
          {
            status: "ready",
            appRunOrdinal: 2,
            files: [],
            filesTotal: { count },
            capturedAt: at(8),
          },
        ] as unknown as EnsembleChat["checkpoints"],
      });
    const chats = new Map([[dataAgent, checkedChat]]);
    const verdict = (start: number, count: number) =>
      ensembleMembers({ ...source(start, count), subagents: [check] }, chats)[0]?.verification;
    expect(verdict(0, 1)).toBe("complete");
    expect(verdict(6, 0)).toBe("complete");
    expect(verdict(6, 1)).toBe("outdated");
    const work = task({ childThreadId: screenAgent, status: "completed", completedAt: at(1) });
    chats.set(screenAgent, source(6, 1));
    expect(ensembleMembers({ subagents: [check, work] }, chats)[0]?.verification).toBe("outdated");
    chats.set(dataAgent, {
      ...checkedChat,
      runs: [checkRun, ...source(6, 1).runs],
      checkpoints: source(6, 1).checkpoints,
    });
    expect(ensembleMembers({ subagents: [check] }, chats)[0]?.verification).toBe("outdated");
  });

  it("invalidates an intermediate snapshot even if shell commands cancel each other out", () => {
    const child = chat({
      runs: [oldRun],
      turnItems: [cmd] as unknown as EnsembleChat["turnItems"],
    });
    const change = { ...cmd, runId: "edit", input: "sed -i s/a/b/ file", completedAt: at(1) };
    const restore = { ...change, input: "git restore file", completedAt: at(8) };
    const verdict = (items: object[]) =>
      ensembleMembers(
        chat({
          subagents: [review(receipt, { prompt: assignment })],
          runs: [run("edit", "q", 0, 9)],
          turnItems: items as EnsembleChat["turnItems"],
          checkpoints: [
            { runId: "edit", status: "ready", files: [] },
          ] as unknown as EnsembleChat["checkpoints"],
        }),
        new Map([[dataAgent, child]]),
      )[0]?.verification;
    expect(verdict([change])).toBe("complete");
    expect(verdict([restore, change])).toBe("outdated");
    expect(verdict([{ ...restore, input: "./reset-local.sh" }])).toBe("outdated");
  });

  it("times shell edits in an overlapping lead run even without a net diff", () => {
    const check = review(receipt, { prompt: assignment });
    const child = chat({
      runs: [oldRun],
      turnItems: [cmd] as unknown as EnsembleChat["turnItems"],
    });
    const leadRun = { ...run("edit", "q", -1, 9), ordinal: 3 };
    const verdict = (time: number, count: number) => {
      const source = chat({
        runs: [leadRun],
        subagents: [check],
        checkpoints: [
          {
            status: "ready",
            appRunOrdinal: 3,
            files: [],
            filesTotal: { count },
            capturedAt: at(9),
          },
        ] as unknown as EnsembleChat["checkpoints"],
        turnItems: [
          {
            type: "command_execution",
            input: "make",
            runId: leadRun.id,
            status: "completed",
            completedAt: at(time),
          },
        ] as unknown as EnsembleChat["turnItems"],
      });
      return ensembleMembers(source, new Map([[dataAgent, child]]))[0]?.verification;
    };
    expect(verdict(2, 1)).toBe("complete");
    expect(verdict(7, 0)).toBe("outdated");
    expect(verdict(7, 1)).toBe("outdated");
  });

  it("counts edits by a parallel checker only against guards finished before the edit", () => {
    const checks = [
      review(receipt, { prompt: assignment }),
      review(receipt, { childThreadId: screenAgent, prompt: assignment, completedAt: at(9) }),
    ];
    const chats = new Map([
      [
        dataAgent,
        chat({ runs: [oldRun], turnItems: [cmd] as unknown as EnsembleChat["turnItems"] }),
      ],
      [
        screenAgent,
        chat({
          runs: [run("parallel", "q", 0, 9)],
          turnItems: [
            {
              type: "file_change",
              runId: "parallel",
              ordinal: 1,
              status: "completed",
              completedAt: at(6),
            },
            { ...cmd, runId: "parallel", ordinal: 2, completedAt: at(8) },
          ] as unknown as EnsembleChat["turnItems"],
        }),
      ],
    ]);
    const members = ensembleMembers({ subagents: checks }, chats);
    expect(members.map((m) => m.verification)).toEqual(["outdated", "complete"]);
    expect(latestChecker(members)?.key).toBe(screenAgent);
  });

  it("sees a later child run before the lead receives its new task", () => {
    const work = task({
      childThreadId: screenAgent,
      status: "completed",
      completedAt: at(0),
      result: "Old result",
    });
    const check = review(receipt, { prompt: assignment });
    const chats = new Map([
      [screenAgent, chat({ runs: [run("next", "edit", 6, null)] })],
      [
        dataAgent,
        chat({ runs: [oldRun], turnItems: [cmd] as unknown as EnsembleChat["turnItems"] }),
      ],
    ]);
    const [worker, checker] = ensembleMembers({ subagents: [work, check] }, chats);
    expect(worker).toMatchObject({ state: "again", report: null });
    expect(checker?.verification).toBe("outdated");
  });

  it("requires a fresh check after later worker activity", () => {
    const work = task({
      childThreadId: screenAgent,
      startedAt: at(6),
      completedAt: at(7),
      status: "completed",
    });
    expect(ensembleMembers({ subagents: [review(checked), work] })[0]?.verification).toBe(
      "outdated",
    );
    expect(
      ensembleMembers(
        { subagents: [review(checked), work, { ...recheck(receipt), prompt: assignment }] },
        new Map([
          [screenAgent, chat({})],
          [
            dataAgent,
            chat({
              runs: [{ ...run("r2", "q2", 7, 9), delegatedTaskId: recheck(null).id }],
              turnItems: [
                { ...cmd, runId: "r2", completedAt: at(8) },
              ] as unknown as EnsembleChat["turnItems"],
            }),
          ],
        ]),
      )[0]?.verification,
    ).toBe("complete");
  });
});
