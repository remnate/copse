import { threadKey } from "@t3tools/client-runtime/state/entities";
import { makeThreadRequestsResolvedAnnouncer } from "@t3tools/client-runtime/state/thread-requests";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { EnsembleQuestion, LeadMessageField } from "./EnsembleQuestion";
import { editAnswer, editLeadMessage, useEnsembleDrafts } from "./ensembleSession";

it("restores a draft on the board after a chat visit and dismisses without replying", async () => {
  onTestFinished(() => useEnsembleDrafts.setState(new Map(), true));
  const onAnswer = vi.fn();
  const onDismiss = vi.fn();
  const question = (host: string, inline: boolean) => (
    <EnsembleQuestion
      leadRef={{ environmentId: EnvironmentId.make(host), threadId: ThreadId.make("lead") }}
      request={{
        requestId: RuntimeRequestId.make("ask"),
        createdAt: "2026-12-28T00:00:00Z",
        responseCapability: "message",
        dismissible: true,
        questions: [
          { id: "notes", header: "Notes", question: "Details?", options: [], multiSelect: false },
        ],
      }}
      inline={inline}
      disabled={false}
      onAnswer={onAnswer}
      onDismiss={onDismiss}
    />
  );
  await using screen = await render(<article>{question("host", true)}</article>, { router: false });
  const input = screen.getByRole("textbox", { name: "Details?" });
  await input.fill("On the lead card");
  await screen.rerender(<aside>{question("host", false)}</aside>);
  await expect.element(input).toHaveValue("On the lead card");
  await input.fill("On the board");
  await screen.rerender(null);
  await screen.rerender(question("remote", true));
  await expect.element(input).toHaveValue("");
  await input.fill("Another environment");
  await screen.rerender(question("host", true));
  await expect.element(input).toHaveValue("On the board");
  await screen.getByRole("button", { name: "Dismiss question without answering" }).click();
  expect(onDismiss).toHaveBeenCalledOnce();
  expect(onAnswer).not.toHaveBeenCalled();
});

it("lets the user edit recovered paragraphs and send them only on Enter", async () => {
  onTestFinished(() => useEnsembleDrafts.setState(new Map(), true));
  const lead = { environmentId: EnvironmentId.make("host"), threadId: ThreadId.make("lead") };
  const id = RuntimeRequestId.make("ask");
  const announce = makeThreadRequestsResolvedAnnouncer(lead.environmentId, lead.threadId);
  const send = vi.fn();
  function Composer() {
    const text = useEnsembleDrafts((drafts) => drafts.get(threadKey(lead))?.message ?? "");
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          send(text);
        }}
      >
        <LeadMessageField
          text={text}
          disabled={false}
          onChange={(next) => editLeadMessage(lead, next)}
        />
      </form>
    );
  }
  announce([{ id, status: "pending" }]);
  editAnswer(lead, id, "notes", { customAnswer: "One\nTwo" });
  await using screen = await render(<Composer />, { router: false });
  const field = screen.getByRole("textbox", { name: "Message the lead" });
  await field.fill("Draft");
  await act(() => announce([{ id, status: "cancelled" }]));
  await expect.element(field).toHaveValue("Draft\n\nOne\nTwo");
  await act(() => {
    field
      .element()
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }),
      );
  });
  await userEvent.keyboard("{Control>}{End}{/Control}{Shift>}{Enter}{/Shift}Three");
  await expect.element(field).toHaveValue("Draft\n\nOne\nTwo\nThree");
  expect(send).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");
  expect(send).toHaveBeenCalledExactlyOnceWith("Draft\n\nOne\nTwo\nThree");
});
