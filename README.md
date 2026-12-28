# <img src="docs/icon.svg" width="28" alt=""> Copse

A map of your running coding agents: which chats are working, which subagents they started, and what each one is doing. Click a node to open that conversation.

> **Unofficial.** Copse is an unofficial fork based on the T3 Code source code. It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.

![A chat on the agent map with lines to its five subagents. Two are working and three have finished.](docs/agent-map.png)

- **Running** shows the agents at work now. **Recent** adds finished ones, up to 30 chats.
- Open it from the sidebar or the command palette. The interface is in English and Russian.

The screenshot shows replayed demo agents.

## Find a chat

The desktop app starts in task view. Expand a project and pick a task to return to the chat you last opened there. A task brings together chats in the same group or isolated worktree within a project. Expand **Subagents** below an open task to see its helpers. A question stays visible on the task even when the helpers are collapsed. Unrelated chats on the same branch stay separate.

- Click the clock beside Search or press **Alt+J** outside a text field to switch chats. Questions come first. Search by title, project, group or branch.
- Switch chats in the sidebar. To read two at once, use the split button beside the project name and pick a chat.
- Choose **Focus** in the chat header to keep only the current task in view. **All tasks** restores the list.
- Use the list button beside Search to switch back to the classic sidebar with drag-and-drop, group management and compact rows. The choice stays on this device.

## Connection notices

A notice above the composer shows when your device goes offline or the current agent reports a retry. A provider can lose its connection while the desktop app still reaches its local server.

If your device is back online while T3 is still reconnecting, pressing Enter in an existing idle chat can hold one plain-text message for up to 15 seconds. The notice lets you cancel. Editing the draft, switching chats or going offline again also cancels the wait. If the wait expires, review the draft and send it yourself. Attachments, commands and messages to an active agent are excluded.

Copse releases the send button when the server records the exact message, even if the reply to the send request was lost. Server acceptance does not guarantee the agent read it. If a follow-up remains unconfirmed or a running agent stays silent after reconnection, you can stop the turn from the warning. Stopping may cancel pending instructions. Check the chat before sending them again. Copse never stops a turn or replays an acknowledged message on its own.

## Install

Copse replaces only the web interface of the T3 Code desktop app. The app, its server and your data stay as they are.

You need Linux or macOS, Git, Node 26.15.1 and about 4 GB of disk space. Install the T3 Code desktop version listed in [`UPSTREAM_VERSION`](UPSTREAM_VERSION), then run these commands.

```sh
git clone https://github.com/remnate/copse.git
cd copse
./build.sh
```

In the desktop app choose **View → Use Custom Frontend…** (on Linux, tap Alt to show the menu) and paste the full path of the new `dist` folder. A custom frontend runs with the app's permissions, so read the code first. To go back, switch the frontend in the same menu.

To turn off T3 Code's usage analytics, start the app with `T3CODE_TELEMETRY_ENABLED=false`. Copse sends no usage data of its own.

## What is in here

| Path | Content |
|---|---|
| [`overlay/`](overlay) | New and replaced files: the map, the group tabs, their tests, the Copse mark and icons |
| [`patches/hooks.patch`](patches/hooks.patch) | Changes to the web interface and the shared client code that handles resuming chats |
| `build.sh` | Fetches T3 Code, applies the overlay and patch, tests thread execution, agents and the sidebar, then builds the interface |
| `export.sh` | Rewrites `overlay/` and `patches/` from committed changes in `apps/web` and `packages/client-runtime` |

There is no copy of T3 Code in this repository, so a new release only needs a new `UPSTREAM_VERSION` and, if upstream changed the same lines, a refreshed patch.

## Status

Built and tested on Linux with T3 Code 0.1.18. macOS remains untested.

## License

[MIT](LICENSE), the same as T3 Code. The license covers the code, not T3 Tools' names and logos.
