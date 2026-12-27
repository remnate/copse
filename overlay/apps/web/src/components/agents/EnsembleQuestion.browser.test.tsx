import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { EnsembleQuestion } from "./EnsembleQuestion";
import { useEnsembleDrafts } from "./ensembleSession";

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
