# Gentle AI

[Gentle AI](https://github.com/santiago-ramos-02/gentle-ai) adds a
development workflow, subagents, skills, memory, and review to coding agents. It installs into each agent's own configuration, so threads get it
through whichever provider runs them: Claude, Codex, Cursor, OpenCode,
Antigravity, or Pi.

## Set up Gentle AI

Open **Settings > Gentle AI**. When gentle-ai is missing from the environment, or too
old for T3 Code to manage, choose **Install**: T3 Code downloads the latest release for
that computer, checks it, and installs it, with no restart. Then set it up in your
agents from the same page, under **Your agents > Add agent**. Setting it up in Pi also
installs the gentle-pi package; see [Pi](./providers-pi.md#gentle-ai). Remote clients,
including the mobile app, install it on the environment they are connected to; they
do not need their own copy.

What the page offers depends on the gentle-ai version.

With a gentle-ai that has the headless API, the page manages Gentle AI on the
environment it runs on:

- The top row checks for new versions when you open the page and says whether
  Gentle AI is up to date. **Update** appears when
  Gentle AI or its tools have a new version, and also brings your agents' files
  up to date; **Sync** appears when only the files are behind. Updating
  restarts your Pi threads so they run the new version, so it asks you to
  wait while a Pi thread is still working.
- **Your agents** lists the agents Gentle AI is set up in, each with the profile
  or model preset it runs and a switch for it. **Add agent** sets Gentle AI up
  in another agent found on the environment, with the setup your other agents
  use. **Open** shows one agent's page: its models or profiles, its plugins,
  gentle-pi's persona for Pi, and removing Gentle AI from that agent alone. Pi's **Claude Bridge** plugin runs Claude models in Pi
  on your Claude Pro or Max subscription through Claude Code, so sign in to
  Claude Code first; Pi must not have `ANTHROPIC_BASE_URL` or an Anthropic key
  set, or its requests go there instead.
- **Review** turns on an independent review of agents' code changes before
  delivery, in every project.
- **More** holds what you set once: the setup every agent shares (persona,
  preset, and components), custom agents written from your description,
  backups of the files Gentle AI changed, a health check, re-syncing, and
  removing Gentle AI from some or all agents.

### Commands Pi asks about

On Pi's page, **Commands** sets what gentle-pi does before Pi runs a guarded
shell command, such as `git push` or a recursive `rm`: ask, allow, or block.
Turn on **Use my command rules** first; while it is off, Pi asks before every
guarded command. **Command** adds a rule for one exact command, so you can allow
`rm -rf node_modules` without allowing every recursive delete. A `*` inside a
word matches within that word, and a `*` on its own matches any further
arguments. The **Always blocked** commands cannot be allowed, and subagents
still cannot run data-loss commands. The rules apply to Pi in every project; a
project's own `.pi/gentle-ai/runtime-guardrails.json` changes them there, and
the project's section says so.

### Settings for one project

Choose a project at the top of the page, as on other settings pages. A section
named after the project then holds what Gentle AI keeps for it on that
environment:

- **Review before delivery** follows the setting for every project until you
  turn it off here. The reset button returns it to the shared setting. A
  project cannot turn review on while it is off for every project.
- **Review without asking** skips the question an agent asks before reviewing
  each risky change in this project. Turn it off to be asked again. It needs a
  gentle-ai recent enough to keep it; older ones do not show the row.
- **Review history** shows what clearing it would remove, and clears it.
- **Pi profile** pins a gentle-pi profile for this checkout, and **Pi persona**
  overrides the persona for the project, when Pi has gentle-pi.
- Community tools such as CodeGraph install into the project's agents.

**Settings > Projects** links to this section from each project. Choosing **All
projects** at the top returns to the settings for every project.

Long tasks run on the environment and show their progress at the top of the
page, so you can leave and come back, or follow them from another device.
Setting up and other multi-step tasks open in place of the page; the back arrow
returns to it.

With an older gentle-ai, the page offers sync, update checks, upgrade, and
doctor, plus **Install** for the current release. Set **Binary path** to use a
particular gentle-ai. Left empty, T3 Code uses `gentle-ai` on the environment's
`PATH`, then the one it installed, then the copy gentle-pi bundles.

On mobile, **Settings > Gentle AI** shows task progress, updates, sync, your
agents with their model presets and Claude Code profile, and backups. A
project's **Project overview** has its review, review without asking, review history, and Pi profile
and persona. Add or
remove agents, edit profiles, models, and Pi command rules, and create agents from web or desktop.

## Other models in Claude Code

Claude Code picks one of four model slots, `fable`, `opus`, `sonnet`, and `haiku`, each
time it hands work to a subagent. Through a proxy that serves other providers' models,
such as [CLIProxyAPI](./cli-proxy.md), a Claude Code profile sets which model each slot
really runs and tells Claude what each slot is for, so it chooses a model per task: for
example Opus for design, Sonnet for code, and an inexpensive model behind `haiku` for
bounded tasks. Switch profiles from Claude Code's row under **Your agents**, or from the
Gentle AI chip in a CLIProxyAPI thread's composer. **Open** lists every profile: **Use**
switches to one, choosing a profile opens it for editing, and **New** starts a copy of the
one in use. The slot choices are the models your proxied Claude Code providers serve. Keep
one profile per situation, such as one for when an account is near its usage limit, and
switch when it is; **Default** puts Claude Code's own models back.

A profile applies only to Claude Code providers that go through a proxy, such as the
CLIProxyAPI provider that **Use in T3 Code** adds. Claude Code that reaches Anthropic
directly keeps its own models, and nothing changes in `~/.claude`. A profile can also pin
Gentle AI's phases to slots; phases are shared by every Claude Code, so a phase pinned to
`haiku` runs whatever `haiku` is on the provider running it.

## Delegated work

In a thread with Gentle AI on, Gentle AI's own subagents run the work the agent hands off, so
T3 Code's delegated tasks (`delegate_task`) decline there. To delegate through T3 Code instead,
for example to another provider, turn Gentle AI off for the thread.

In Pi threads, the subagents one turn starts appear together as an **ODD workflow**, grouped by
the phase each one works in, such as exploring, implementing, or checking. Open the workflow to
see its agents and open any agent's own thread.

## Control a running Pi thread

While a Pi thread with Gentle AI on is running, T3 Code reaches into its Gentle session:

- **Subagents and jobs.** In the subagent bar, open a Gentle subagent to follow its transcript
  as it works, or stop it. Background jobs in the thread's background work show their latest
  output and can be stopped.
- **Access mode.** The thread's access mode sets Gentle's permission mode for that session:
  supervised runs Gentle in Normal, auto-accept edits in Auto, and full access in YOLO. T3 Code
  never chooses Super-YOLO and never saves the mode as Gentle's default. A mode you change inside
  Gentle lasts until you next change the thread's access mode; the Gentle menu shows it while it
  differs.
- **This thread's profile.** The Gentle menu shows which profile the thread runs and why, and can
  use another profile in this thread only or clear that choice. The project and global profiles
  above it are unchanged.
- **Background subagents** turn on or off from the Gentle menu, after Gentle's own confirmation.
- **Credentials** lists each provider the session can use and reloads them, so a sign-in you
  just made in a terminal reaches the running session without a restart.
- **Open design** opens a design the agent is drawing in T3 Code's preview. On mobile it needs
  the environment's preview tunnel.

These controls appear once the thread's Pi session is running and its gentle-pi version offers
them.

## Turn Gentle AI off for a thread

In a new thread, open the Gentle AI chip in the composer and clear **Gentle AI**; the
chip's menu also shows the profile in use. Once the thread starts without Gentle AI, the chip
goes away. The thread's agent then runs on your own configuration without
anything Gentle AI added: its instructions, subagents, skills, commands, hooks,
and MCP servers. Your own settings, sign-in, and history are unchanged, and
Gentle AI stays on for your other threads. The choice is stored with the thread
when you send its first message. What gets left out is exactly what removing
Gentle AI from that agent would take out, so an agent Gentle AI has not set up
runs as it always does.

A few setups cannot run without Gentle AI:

- Cursor on macOS, where its sign-in is tied to your home folder.
- OpenCode connected to an external server, which loads its own configuration.

In a Claude thread with Gentle AI off, your own skills and commands are
available under the `user:` prefix, for example `/user:deploy`.

## Feature documents

With Organic Driven Development (ODD), Gentle AI keeps larger work in a feature
document under the project's `odd/tasks/` folder: the objective, scope, tasks
with acceptance criteria, and progress.

Open the Gentle AI dropdown in the composer and choose **Feature documents** to
see the project's unfinished features with their task progress. The ones the
current thread mentions or edits come first, under **In this thread**. Choose
one to continue it in a new thread, which references the document the way **@**
does, and Gentle AI resumes from it.
**New spec** opens a thread that asks Gentle AI to write only the feature
document for a feature you describe, without changing code. This lets someone
who plans work, such as a product manager, write specs that others then build.

The list appears with a gentle-ai that reports feature documents. ODD replaced the
earlier spec-driven development (SDD) workflow and needs no setup: there is no
artifact store or review budget to choose. Gentle AI keeps each document in the
project and, with Engram set up, a copy in Engram.
