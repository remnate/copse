import { RunId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { useUsageLimitRecoveryBannerItem } from "./UsageLimitRecoveryBanner";

function Notice(props: {
  readonly resetAt: string | null;
  readonly requestPending?: boolean;
  readonly onContinue: () => void;
}) {
  const item = useUsageLimitRecoveryBannerItem({
    runId: RunId.make("run:limited"),
    errorCode: "api_error_429",
    resetAt: props.resetAt,
    isRetry: false,
    stoppedAt: "2020-01-01T10:00:00.000Z",
    settled: false,
    requestPending: props.requestPending ?? false,
    recovery: null,
    snoozedUntil: null,
    timestampFormat: "24-hour",
    onContinue: props.onContinue,
  });
  return (
    <div>
      <p>{item?.title}</p>
      {item?.actions}
    </div>
  );
}

const PASSED = "2020-01-01T11:00:00.000Z";
const AHEAD = "2999-01-01T11:00:00.000Z";

it("offers to go on once the limit has reset", async () => {
  const onContinue = vi.fn();
  await using screen = await render(<Notice resetAt={PASSED} onContinue={onContinue} />);

  await expect.element(screen.getByText("Usage limit reached")).toBeVisible();
  await screen.getByRole("button", { name: "Resume now" }).click();

  expect(onContinue).toHaveBeenCalledOnce();
});

it("shows only the notice until the reset, or while a question waits", async () => {
  const onContinue = vi.fn();
  await using screen = await render(<Notice resetAt={AHEAD} onContinue={onContinue} />);

  await expect.element(screen.getByText("Usage limit reached")).toBeVisible();
  expect(screen.getByRole("button").elements()).toHaveLength(0);

  await screen.rerender(<Notice resetAt={PASSED} requestPending onContinue={onContinue} />);
  expect(screen.getByRole("button").elements()).toHaveLength(0);
});
