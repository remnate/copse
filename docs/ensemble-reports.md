# Local Ensemble reports

Click **Export JSON** on the board. **Show earlier events** displays older messages in groups of 60. The export always covers the entire loaded board even when older rows are collapsed. It records event times and pseudonymous senders and recipients, counts, closed run intervals, check summaries and pricing coverage. It omits message contents, commands, file paths and chat identifiers. The export covers the selected lead chat and available direct participants. It cannot recover events absent from T3. Use a new lead chat for each experiment.

Estimated cost is a sum at API rates. The card marks partial estimates and shows the number of known turns and missing chats on hover. JSON leaves the full cost null when coverage is incomplete and gives any known subtotal separately. A subscription bill may differ.

## Optional host measurements

For Linux with Python 3.11+, choose a new ID for each run. Start before the work and stop after it. Omit `--gpu` to skip NVIDIA polling.

```sh
python3 tools/ensemble-metrics.py start trial01 --gpu
python3 tools/ensemble-metrics.py status trial01
python3 tools/ensemble-metrics.py stop trial01
python3 tools/ensemble-metrics.py summary trial01
```

The detached recorder saves one sample every ten seconds by default, for up to four hours. Set `--interval` and `--seconds` to change these limits. It writes in the user's private state directory. Check sample count and age during longer runs. If the state is `stale`, stop the stalled recorder first. For an interruption, use `resume trial01` before the original deadline. Gaps remain visible. The recorder survives the parent command ending. A machine shutdown or session-wide process cleanup can still stop it.

These are whole-computer samples. Idle GPU percentage is the fraction of valid readings where all observed devices reported zero utilization. It does not measure a particular agent or billed server time.

## Optional PDF

The local Russian-language renderer uses Python 3.11+, pycairo and Noto Sans. Replace `run.json` with the downloaded file and use a new output path. No content is uploaded.

```sh
python3 tools/ensemble-report.py run.json report.pdf
python3 tools/ensemble-report.py run.json measured.pdf --metrics "${XDG_STATE_HOME:-$HOME/.local/state}/copse/metrics/trial01"
```

You can add a title, version, summary, recommendations and verified findings to a copy of the export. Preserve unknowns. For an experiment compare the same starting revision, acceptance checks and brief with a single agent. Check that the tests detect a known failure. A count of command records does not measure all tool calls or prove correctness.
