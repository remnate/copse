import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { makeWindow } from "@t3tools/shared/usageFormat";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { serverEnvironment } from "../../state/server";
import { modelRates, type ModelRates } from "./spend.logic";

// Prices hardly change, so an hour-old scan of the usage files is fresh enough.
const RATES_WINDOW = { ...makeWindow(30), maxStaleMs: 60 * 60_000 };

const modelRatesAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ReadonlyMap<string, ModelRates> => {
    const summary = get(serverEnvironment.usageSummary({ environmentId, input: RATES_WINDOW }));
    return modelRates(AsyncResult.getOrElse(summary, () => null)?.buckets ?? []);
  }).pipe(Atom.withLabel(`web-model-rates:${environmentId}`)),
);

/** Token prices by model, empty until T3 Code has read the usage files. */
export function useModelRates(environmentId: EnvironmentId): ReadonlyMap<string, ModelRates> {
  return useAtomValue(modelRatesAtom(environmentId));
}
