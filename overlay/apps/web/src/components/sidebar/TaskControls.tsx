import {
  scopeThreadRef,
  scopedThreadKey,
  parseScopedThreadKey,
} from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { Columns2Icon, MaximizeIcon, MinimizeIcon } from "lucide-react";

import { openLinkedThreadRead, openSideThread } from "~/lib/sideChatPane";
import { useLinkedEnvironmentLabel } from "~/state/peerLinks";
import { textDirection } from "~/textDirection";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useTaskNavigation } from "./useTaskNavigation";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { taskThreadKey, type NavigationTask } from "./taskNavigation.logic";

function OpenBeside({
  host,
  target,
  title,
}: {
  host: ScopedThreadRef;
  target: ScopedThreadRef;
  title: string;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const sameHost = host.environmentId === target.environmentId;
  const label = useLinkedEnvironmentLabel(
    sameHost ? null : host.environmentId,
    target.environmentId,
  );
  // A side pane resolves a local thread ID on its host. Other machines need a peer link.
  if (!sameHost && label === undefined) return null;
  const open = () => {
    if (sameHost) {
      openSideThread({
        panelRef: host,
        threadRef: target,
        intent: "panel",
        navigate: (ref) =>
          void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) }),
      });
    } else if (label !== undefined) {
      openLinkedThreadRead({
        panelRef: host,
        target: { ...target, viaEnvironmentId: host.environmentId, label, title },
        intent: "panel",
        navigate,
      });
    }
  };
  return (
    <MenuItem aria-label={gt`Open ${{ title }} in side panel`} onClick={open}>
      <span dir={textDirection(title)} className="max-w-64 truncate">
        {title}
      </span>
    </MenuItem>
  );
}

export function TaskControls({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const { enabled, focused, toggleFocus, task } = useTaskNavigation(threadRef);
  if (!enabled || !task) return null;
  const label = focused ? gt`Show all tasks` : gt`Focus on this task`;
  return (
    <div className="shrink-0 [-webkit-app-region:no-drag]">
      <SharedTooltipTrigger
        label={label}
        render={
          <Button
            size="compact"
            variant={focused ? "secondary" : "ghost-muted"}
            aria-pressed={focused}
            aria-label={label}
            onClick={toggleFocus}
          />
        }
      >
        {focused ? <MinimizeIcon aria-hidden /> : <MaximizeIcon aria-hidden />}
        <span className="hidden lg:inline">{focused ? gt`All tasks` : gt`Focus`}</span>
      </SharedTooltipTrigger>
    </div>
  );
}

export function TaskSplitMenu({ task, openKey }: { task: NavigationTask; openKey: string }) {
  const gt = useGT();
  const threadRef = parseScopedThreadKey(openKey);
  if (!threadRef) return null;
  const others = task.threads.filter((t) => taskThreadKey(t) !== scopedThreadKey(threadRef));
  if (!others.length) return null;
  return (
    <Menu>
      <SharedTooltipTrigger
        label={gt`Open in side panel`}
        render={
          <MenuTrigger
            render={
              <Button size="icon-xs" variant="ghost-muted" aria-label={gt`Open in side panel`} />
            }
          />
        }
      >
        <Columns2Icon aria-hidden className="size-3.5" />
      </SharedTooltipTrigger>
      <MenuPopup align="end">
        {others.map((t) => (
          <OpenBeside
            key={taskThreadKey(t)}
            host={threadRef}
            target={scopeThreadRef(t.environmentId, t.id)}
            title={t.title.trim() || gt`Untitled thread`}
          />
        ))}
      </MenuPopup>
    </Menu>
  );
}
