import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";

import { EnsembleQuestion } from "./EnsembleQuestion";
import { acceptsText, questionForm } from "./ensembleQuestion.logic";

const choice = {
  id: "action",
  header: "Plan",
  question: "1. **Frontend**: add form\n2. **Docs**: add guide\nStart?",
  options: [
    { label: "Start", value: "start", description: "Start" },
    { label: "Change", value: "change", description: "Change" },
  ],
  allowCustomAnswer: false,
  multiSelect: false,
};
const text = {
  id: "notes",
  header: "Notes",
  question: "Which details?",
  options: [],
  multiSelect: false,
  required: true,
};

it("shows the full new plan and the text field inside the pending request", () => {
  const html = renderToStaticMarkup(
    createElement(EnsembleQuestion, {
      leadRef: { environmentId: EnvironmentId.make("host"), threadId: ThreadId.make("lead") },
      request: {
        requestId: RuntimeRequestId.make("new"),
        createdAt: "2026-12-28T00:00:00Z",
        responseCapability: "live",
        dismissible: false,
        questions: [choice, text],
      },
      disabled: true,
      onDismiss: () => {
        throw new Error("no dismiss on render");
      },
      onAnswer: () => {
        throw new Error("no response on render");
      },
    }),
  );
  expect(html).toContain("add form");
  expect(html).toContain("add guide");
  expect(html).toContain("Start?");
  expect(html.match(/<textarea/g)).toHaveLength(1);
  expect(html).toMatch(/<textarea[^>]*disabled/);
  expect(html).not.toContain("Dismiss question without answering");
});

it("offers dismissal separately from an answer for an async question", () => {
  const html = renderToStaticMarkup(
    createElement(EnsembleQuestion, {
      leadRef: { environmentId: EnvironmentId.make("host"), threadId: ThreadId.make("lead") },
      request: {
        requestId: RuntimeRequestId.make("async"),
        createdAt: "2026-12-28T00:00:00Z",
        responseCapability: "message",
        dismissible: true,
        questions: [choice],
      },
      disabled: false,
      onDismiss: () => {
        throw new Error("no dismiss on render");
      },
      onAnswer: () => {
        throw new Error("no response on render");
      },
    }),
  );
  expect(html).toContain("Dismiss question without answering");
});

it("submits a choice and a required free answer together", () => {
  const selection = { action: { selectedOptionValues: ["change"] } };
  expect(questionForm([choice, text], selection, false)).toMatchObject({
    sendsAtOnce: false,
    answers: null,
  });
  expect(
    questionForm([choice, text], { ...selection, notes: { customAnswer: "  Add tests  " } }, false)
      .answers,
  ).toEqual({ action: "change", notes: "Add tests" });
  expect(questionForm([choice, { ...text, required: false }], selection, false).answers).toEqual({
    action: "change",
    notes: "",
  });
});

it("sends a single choice immediately and supports typed alternatives only when allowed", () => {
  expect(acceptsText(choice)).toBe(false);
  expect(questionForm([choice], {}, false)).toMatchObject({ sendsAtOnce: true, showSend: false });
  const alternative = { ...choice, allowCustomAnswer: true };
  expect(questionForm([alternative], { action: { customAnswer: "Later" } }, true)).toMatchObject({
    showSend: true,
    answers: { action: "Later" },
  });
  expect(questionForm([text], {}, false)).toMatchObject({ showSend: true, answers: null });
});

it("honours multiple-choice minimums and optional skips", () => {
  const many = {
    ...choice,
    multiSelect: true,
    minSelections: 2,
    required: true,
    allowCustomAnswer: true,
  };
  expect(acceptsText(many)).toBe(false);
  expect(
    questionForm([many], { action: { selectedOptionValues: ["start"] } }, false).answers,
  ).toBeNull();
  expect(
    questionForm([many], { action: { selectedOptionValues: ["start", "change"] } }, false),
  ).toMatchObject({
    sendsAtOnce: false,
    showSend: true,
    answers: { action: ["start", "change"] },
  });
  expect(questionForm([{ ...choice, required: false }], {}, false)).toMatchObject({
    showSend: true,
    skip: true,
  });
  expect(questionForm([{ ...text, required: false }], {}, true).answers).toBeNull();
});

it("keeps literal initial answers until the user edits them", () => {
  const seeded = { ...text, initialAnswer: "  draft\n" };
  expect(questionForm([seeded], {}, false).answers).toEqual({ notes: seeded.initialAnswer });
  expect(questionForm([seeded], { notes: { customAnswer: "new" } }, false).answers).toEqual({
    notes: "new",
  });
});
