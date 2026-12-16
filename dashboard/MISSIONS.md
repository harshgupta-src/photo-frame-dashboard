# Missions tab

Missions turns life goals into a few concrete things to do, and has a concierge you chat with that plans
across all of them. It's on phones, iPads and browsers; the frame never shows it (`js/views/missions.js`
removes the tab when the kiosk's `window.HomeHQ` bridge is there).

The data and the concierge live in **Life OS** ([harshgupta-src/life-os](https://github.com/harshgupta-src/life-os)),
a separate service on the same Azure VM. This repo has only the tab and a thin proxy in the Worker.

```
phone ──/missions/api/* (X-Frame-Key + X-HA-Token)──▶ frame-data Worker ──(+ LIFE_OS_KEY)──▶ Life OS 127.0.0.1:8792
                                                                                               ├─ SQLite: missions, items, check-ins, focus, plans, chat
                                                                                               ├─ checks the HA token with HA → which person
                                                                                               └─ concierge (Copilot SDK) ──▶ Home Brain gateway (calendar, Lifelog, vault; read-only)
```

## The model

- **Mission**: a life goal that is never done (Career progression, Health & wellness…). Private to one
  person or **joint** (the whole household sees and edits it). Each has a **season**: *primary* (gets
  spare capacity), *maintenance* (keep its weekly **floor**), or *paused*. Plus an **outcome** (what
  success looks like in 6–12 months) and a vault note with its playbook.
- **Deliverable**: a finishable outcome inside a mission (weeks). **Task**: one sitting, usually inside a
  deliverable. **Habit**: recurring, counted per week against a target.
- **Today's focus**: the 1–3 things to actually do today. Without one, the tab suggests some (due tasks,
  habits behind pace, the next step on the primary mission).
- **Inbox**: proposals from the concierge and background agents (e.g. job-market-daily) wait here for a yes
  or no. Nothing an agent invents becomes work until someone accepts it.

## Who sees what

The Worker only proxies for callers with the dashboard key, and passes on the person's own Home Assistant
access token (`App.ha.web.token()`, from the phone's HA sign-in). Life OS checks that token with HA
(`auth/current_user`) and maps the HA user to a person: a pinned id in its config, else the first word of
the HA user's name ("Harsh" → harsh). So each person sees their own missions plus the joint ones, and the
tab asks to sign in to HA if the phone isn't. A browser without HA sign-in can't open it.

## In the tab

- **Today**: tap the circle to finish a task or log a habit for today (Undo in the toast). "Use these" turns
  the suggestions into today's focus.
- **Missions**: one card per mission with its season, outcome, floor, habits this week and open work. Tap
  one to change the season, outcome or floor, add deliverables/tasks/habits, tick things off or drop them,
  or hand it to the concierge to break down.
- **Inbox**: Add or Dismiss each proposal.
- **Concierge**: chat, streamed as it writes. It reads your calendar, Lifelog and the mission's vault note
  before asking you things, keeps the workload small, and writes only what you agree to. "New chat" starts
  over. On an iPad in landscape the chat stays open next to the other panes.

## Worker secrets

| Name          | Value                                        |
| ------------- | -------------------------------------------- |
| `LIFE_OS_URL` | `http://127.0.0.1:8792` (Life OS on the VM)  |
| `LIFE_OS_KEY` | Life OS's `serviceKey` (`/etc/life-os/config.json`) |

They're base secrets in `/etc/frame-data/secrets.env` on the VM. Without them `/missions/api/*` returns 503.
