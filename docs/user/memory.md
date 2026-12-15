# Memory

Memory shows what your agents remember between sessions. It reads
[Engram](https://github.com/Gentleman-Programming/engram), the memory agents use when Gentle AI
sets it up. Open **Memory** from the sidebar or the command palette, or press `mod+shift+u` on web
and desktop when the terminal is not focused. Customize `memory.open` in
**Settings → Keybindings**.

Memory appears once a connected environment has Engram installed. Install it with Gentle AI in
**Settings → Gentle AI**. T3 Code starts Engram's local server on that environment when it is not
already running, so there is nothing else to configure. With several environments, pick one next
to the project name.

## Read what agents remember

Pick a memory type on the **Map** to see examples of what agents can use in a new session.
**Bugfix** shows past fixes, while **Preference** shows choices an agent can carry into its next
task. Each type an agent saved has its own region on the brain, including custom types. Open an
example or a dot to read the memory, its connections, and what else the agent saved around it.

Drag the timeline or use the arrow keys to step through saves and changes to connections.
Faint lines join memories saved in the same session. A faded dot means a newer memory replaced
it. Choose **Latest** to return to the present. The timeline tracks saves and connections.
Opening an older point still shows the current wording.

The map starts with the latest 2,000 memories on the selected environment. If Engram supports
pagination, older memories load automatically. Otherwise the timeline shows the limit.
Pick a project to narrow that view. **Explore** lets you browse the list, read recent session
summaries, filter by type, and search across the entire store.

## Settle memories that disagree

When a new memory may contradict an older one, Engram asks for a verdict. **Needs your call** lists
each pair. Choose **First replaces second**, **They contradict**, **Both hold**,
**Different situations**, or **Unrelated**. Engram records the verdict for the agents that recall
either memory.

Select the Engram version at the bottom of the page to check its health and see suggested fixes.

## In threads

When an agent saves, updates, searches, or reads a memory, the activity log says what it saved or
searched for. Choose **Open in Memory** to see that memory. The thread details panel lists the
memories saved in the thread.

## Export to Obsidian

Choose **Export to Obsidian** and enter the vault folder on that environment. On desktop, choose
**Choose…** to pick a folder on this computer. Each memory becomes a note linked to its session. Exporting again adds only what is new. When a project is picked in the
header, only that project's memories are exported.
