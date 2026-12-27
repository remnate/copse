#!/usr/bin/env python3
"""Opt-in Linux host sampling, independent of the agent terminal. Python 3.10+."""
import argparse
import fcntl
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import time


def location(name):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", name):
        raise ValueError("Use 1–80 letters, digits, underscores or hyphens for the run ID")
    state = Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local/state")
    if not state.is_absolute():
        raise ValueError("XDG_STATE_HOME must be absolute")
    return state / "copse" / "metrics" / name


def ticks():
    with open("/proc/stat", encoding="ascii") as src:
        # guest and guest_nice are already included in user and nice.
        values = [int(x) for x in src.readline().split()[1:9]]
    return sum(values), sum(values) - values[3] - values[4]


def memory():
    with open("/proc/meminfo", encoding="ascii") as src:
        values = {line.split(":")[0]: int(line.split()[1]) for line in src
                  if line.startswith(("MemTotal:", "MemAvailable:"))}
    return round((values["MemTotal"] - values["MemAvailable"]) / 1024)


def graphics(timeout):
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=utilization.gpu,memory.used", "--format=csv,noheader,nounits"],
            env={"PATH": os.defpath}, stderr=subprocess.DEVNULL, text=True, timeout=timeout)
        devices = [tuple(map(int, line.split(","))) for line in out.splitlines() if line.strip()]
        if any(not 0 <= usage <= 100 or vram < 0 for usage, vram in devices):
            return None, None
        return max(usage for usage, _ in devices), sum(vram for _, vram in devices)
    except (OSError, ValueError, subprocess.SubprocessError):
        return None, None


def samples(folder):
    # One JSON object per line. Ignore unfinished records without losing earlier samples.
    rows = {}
    with (folder / "samples.jsonl").open("rb") as stream:
        for line in stream:
            try:
                row = json.loads(line)
                if (isinstance(row, dict) and isinstance(row.get("slot"), int)
                        and row["slot"] >= 0 and isinstance(row.get("utc_s"), (float, int))):
                    rows[row["slot"]] = row
            except (UnicodeDecodeError, json.JSONDecodeError):
                continue
    return rows


def capture(folder, config):
    start, step = config["start"], config["interval"]
    remaining = config["end"] - time.time()
    deadline = time.monotonic() + remaining
    previous = None
    last_slot = max(samples(folder), default=-1)
    with (folder / "samples.jsonl").open("a+b", buffering=0) as stream:
        if stream.tell():
            stream.seek(-1, os.SEEK_END)
            if stream.read(1) != b"\n":
                stream.write(b"\n")
        while not (folder / "stop").exists():
            now = time.time()
            remaining = min(config["end"] - now, deadline - time.monotonic())
            if remaining <= 0:
                return
            slot = math.floor((now - start) / step)
            if slot <= last_slot:
                time.sleep(min(0.2, remaining))
                continue
            total, busy = ticks()
            cpu = None
            if previous and slot == last_slot + 1 and total > previous[0]:
                pct = 100 * (busy - previous[1]) / (total - previous[0])
                if 0 <= pct <= 100:
                    cpu = round(pct, 2)
            previous, last_slot = (total, busy), slot
            ram = memory()
            gpu, vram = graphics(min(4, remaining)) if config["gpu"] else (None, None)
            row = dict(utc_s=now, slot=slot, cpu_pct=cpu, ram_mib=ram,
                       gpu_max_pct=gpu, vram_sum_mib=vram)
            stream.write((json.dumps(row) + "\n").encode())
            os.fsync(stream.fileno())


def launch(folder, config):
    if config["end"] <= time.time():
        raise ValueError("Time limit reached. Start a new run ID")
    (folder / "stop").unlink(missing_ok=True)
    # The child inherits the exclusive flock until exit. No saved PIDs or kill-by-name.
    if os.fork() == 0:
        try:
            os.setsid()
            os.chdir(folder)
            with open(os.devnull, "r+b") as devnull:
                for fd in (0, 1, 2):
                    os.dup2(devnull.fileno(), fd)
            capture(folder, config)
        except BaseException:
            os._exit(1)
        os._exit(0)


def locked(stream, *, claim=False):
    try:
        mode = fcntl.LOCK_EX if claim else fcntl.LOCK_SH
        fcntl.flock(stream, mode | fcntl.LOCK_NB)
        if not claim:
            fcntl.flock(stream, fcntl.LOCK_UN)
        return False
    except BlockingIOError:
        return True


def report(folder, config, running):
    rows = samples(folder)
    now, step = time.time(), config["interval"]
    stop = folder / "stop"
    stopped = stop.exists()
    end = min(now, config["end"], stop.stat().st_mtime if stopped else now)
    # A pending sample might still be in nvidia-smi. Count only finished slots while running.
    slots = (end - config["start"]) / step
    expected = math.floor(slots) if running else math.ceil(slots)
    missed = max(0, expected - sum(slot < expected for slot in rows))
    latest = max((row["utc_s"] for row in rows.values()), default=None)
    age = now - (latest if latest is not None else config["start"])
    if running:
        state = "stopping" if stopped else ("running" if rows else "starting")
        if not stopped and age > 2 * step + 4:
            state = "stale"
    else:
        state = "stopped" if stopped else "expired" if now >= config["end"] else "interrupted"

    def values(key):
        return [r[key] for r in rows.values() if r.get(key) is not None]

    gpu, cpu = values("gpu_max_pct"), values("cpu_pct")
    return dict(scope="whole_host", state=state, directory=str(folder), start_utc_s=config["start"],
                deadline_utc_s=config["end"], interval_s=step, samples=len(rows),
                missing_samples=missed, last_sample_age_s=round(age, 2) if rows else None,
                cpu_samples=len(cpu), cpu_mean_pct=round(sum(cpu)/len(cpu), 2) if cpu else None,
                ram_peak_mib=max(values("ram_mib"), default=None), gpu_requested=config["gpu"],
                gpu_samples=len(gpu), gpu_idle_sample_pct=round(100 * gpu.count(0)/len(gpu), 2) if gpu else None,
                vram_peak_mib=max(values("vram_sum_mib"), default=None))


def command(args):
    folder = location(args.run_id)
    if args.action == "start":
        if not (1 <= args.seconds <= 86400 and 1 <= args.interval <= 3600):
            raise ValueError("Duration must be 1–86400 seconds and interval 1–3600 seconds")
        ticks()
        memory()
        folder.mkdir(parents=True, mode=0o700)
        now = time.time()
        with (folder / "config.json").open("x") as stream:
            json.dump(dict(start=now, end=now+args.seconds, interval=args.interval, gpu=args.gpu), stream)
        (folder / "samples.jsonl").touch(exist_ok=False)
    if folder.is_symlink() or folder.stat().st_uid != os.getuid() or folder.stat().st_mode & 0o077:
        raise ValueError("Run directory must be private")
    if any((folder / filename).is_symlink() for filename in ("config.json", "samples.jsonl", "stop")):
        raise ValueError("Unexpected symlink in run directory")
    with (folder / "config.json").open() as stream:
        config = json.load(stream)
        launching = args.action in ("start", "resume")
        running = locked(stream, claim=launching)
        if launching:
            if running:
                raise ValueError("A recorder is already active")
            launch(folder, config)
            running = True
        elif args.action == "stop" and running:
            try:
                (folder / "stop").touch(exist_ok=False)
            except FileExistsError:
                pass
            until = time.monotonic()+5
            while (running := locked(stream)) and time.monotonic() < until:
                time.sleep(0.05)
        return report(folder, config, running)


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    for action in ("start", "resume", "status", "stop", "summary"):
        sub = commands.add_parser(action)
        sub.add_argument("run_id")
        if action == "start":
            sub.add_argument("--gpu", action="store_true", help="Poll NVIDIA GPU counters")
            sub.add_argument("--seconds", type=int, default=14400)
            sub.add_argument("--interval", type=int, default=10)
    try:
        print(json.dumps(command(parser.parse_args()), indent=2))
    except (OSError, ValueError, KeyError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
