import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { NetworkIcon } from "lucide-react";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useHasEnsemble } from "./ensembleState";

/** Opens the ensemble page of a chat whose agent has a team; nothing for any other chat. */
export function EnsembleLink({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  if (!useHasEnsemble(threadRef)) return null;
  const label = gt`Open ensemble`;
  return (
    <SharedTooltipTrigger
      label={label}
      side="bottom"
      render={
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={label}
          className="shrink-0 [-webkit-app-region:no-drag]"
          render={<Link to="/agents" search={{ lead: scopedThreadKey(threadRef) }} />}
        />
      }
    >
      <NetworkIcon className="size-4" />
    </SharedTooltipTrigger>
  );
}
