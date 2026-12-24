# <img src="docs/icon.svg" width="28" alt=""> Copse

A map of your running coding agents: which chats are working, which subagents they started, and what each one is doing. Click a node to open that conversation.

> **Unofficial.** Copse is an unofficial fork based on the T3 Code source code. It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc.

![A chat on the agent map with lines to its five subagents. Two are working and three have finished.](docs/agent-map.png)

- **Running** shows the agents at work now. **Recent** adds finished ones, up to 30 chats.
- Open it from the sidebar or the command palette. The interface is in English and Russian.

It also adds tabs for thread groups under the chat list, so you can look at one group at a time, and a button that shows each chat on a single line.

The screenshot shows replayed demo agents.

## Install

Copse replaces only the web interface of the T3 Code desktop app. The app, its server and your data stay as they are.

You need Linux or macOS, Git, Node 26.14 and about 4 GB of disk space. Install the T3 Code desktop version written in [`UPSTREAM_VERSION`](UPSTREAM_VERSION), then:

```sh
git clone https://github.com/remnate/copse.git
cd copse
./build.sh
```

In the desktop app choose **View → Use Custom Frontend…** (on Linux, tap Alt to show the menu) and paste the full path of the new `dist` folder. A custom frontend runs with the app's permissions, so read the code first. To go back, switch the frontend in the same menu.

To turn off T3 Code's usage analytics, start the app with `T3CODE_TELEMETRY_ENABLED=false`. Copse adds no analytics of its own.

## What is in here

| Path | Content |
|---|---|
| [`overlay/`](overlay) | New and replaced files: the map, the group tabs, their tests, the Copse mark and icons |
| [`patches/hooks.patch`](patches/hooks.patch) | Small edits to existing files: the menu entries, the route, the name, Russian strings |
| `build.sh` | Fetches the T3 Code release, applies both, runs the map's and the sidebar's tests and builds |
| `export.sh` | Rewrites `overlay/` and `patches/` from a working checkout |

There is no copy of T3 Code in this repository, so a new release only needs a new `UPSTREAM_VERSION` and, if upstream changed the same lines, a refreshed patch.

## Status

Built and tested on Linux with T3 Code 0.1.17. The map was checked in a browser with replayed agents, not yet in the desktop window. macOS is untested.

## License

[MIT](LICENSE), the same as T3 Code. The license covers the code, not T3 Tools' names and logos.
