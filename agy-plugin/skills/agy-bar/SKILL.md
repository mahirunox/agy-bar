---
name: agy-bar
description: Inspect Antigravity local context window usage, token consumption, cache savings, effective speed, and Developer API equivalent cost via the AGY Bar panel or CLI. Use when the user asks about their current context occupancy, token stats, API cost estimate, cache hit rate, or wants to open AGY Bar.
---

# AGY Bar

AGY Bar is a zero-invasive local telemetry tool built for macOS Antigravity users. It reads Antigravity's native local `transcript.jsonl` logs and enriches conversation titles via the documented `ConversationService` without touching `app.asar` or injecting CDP scripts.

## Opening the side panel

When the `agy-bar` plugin is enabled and running, offer a clickable pill to toggle its auxiliary pane:

`[AGY Bar](sidecar://agy-bar/agy_bar_panel/?view=aux)`

## Running CLI snapshots

To query exact numbers in chat without opening the panel:

```bash
~/.agy-bar/bin/agy-bar snapshot
~/.agy-bar/bin/agy-bar snapshot --json
```

## Boundaries

- Context usage, token counts, cache hit rate, compaction events, and Developer API equivalent USD/CNY costs are calculated from local `transcript.jsonl` logs.
- 5-hour and 7-day rolling meters track local burn against user-configured reference budgets (not official cloud remaining percentage).
- Speed (`tok/s`) represents effective turn output throughput including thinking time, measured from consecutive non-user step timestamps.
