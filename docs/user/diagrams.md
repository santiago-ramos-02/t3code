# Diagrams

You and your agent can draw together: how a system fits together, a flowchart, a state machine or a mind map. The agent puts a diagram in the conversation, you change it on the canvas, and your changes go back to the agent as a list it can act on. Diagrams work in the web and desktop apps, with every provider that gets T3 Code's tools.

## Starting a diagram

- **Ask for one**, such as "draw how checkout works". Agents may also draw one unasked when how several parts fit together is the point of their answer. Ask for a visualization instead and you get a [visual reply](./html-renders.md), which is a finished page rather than something you edit.
- **Start your own** from **Diagrams** in the side panel's `+` menu, blank or from a template.

To change when agents draw, open **Settings → Threads → Diagrams** and choose **Automatic**, **When I ask**, or **Off**.

## Editing

| To                          | Do this                                                               |
| --------------------------- | --------------------------------------------------------------------- |
| Move a part                 | Drag it. Drop it on a group to add it, or outside to take it out.     |
| Rename a part               | Double-click it, or select it and press `Enter`.                      |
| Connect two parts           | Drag from the dot on a selected part's edge to another part.          |
| Change its kind or status   | Select it and use the details that open.                              |
| Loop a part back to itself  | Drag from one of its dots to its other dot.                           |
| Drop the arrowhead          | Select the connection and set its style to **Line**.                  |
| Select several              | `Shift`-drag around them. You can then group or delete them together. |
| Zoom                        | `Ctrl`-scroll (`⌘`-scroll on macOS), pinch, or press `+` and `-`.     |
| Go from part to part        | Focus the canvas and use the arrow keys.                              |
| Look around without editing | Use the lock next to the zoom controls.                               |
| See what the symbols mean   | Choose **Legend** next to the zoom controls.                          |

Selecting a part fades everything it isn't connected to, so you can follow one path through a busy diagram.

**Ask about this** puts the selected part in the composer, so you can ask about exactly that.

## Diagrams inside parts

When a part needs its own drawing, select it and choose **Add a diagram** next to **Inside**. Draw it yourself, or choose **Ask the agent to draw it**. The part then shows a button that opens its diagram, and the back arrow returns to the one around it. Agents can add these too, so an overview can stay small.

## Sending changes to the agent

Your changes wait at the bottom of the diagram until you choose **Send to agent**. You can add a note that says what you want done with them.

If the agent changed the diagram in the meantime, yours are kept and moved onto its new version. T3 Code tells you when some of them no longer fit. An agent can't overwrite a change it hasn't seen: it has to read your version first.

## Keeping a diagram

- **Beside the chat**: pin it to the side panel. It updates there as the agent works.
- **In the project**: open the diagram's menu and save it as Mermaid or SVG, or ask the agent to add it to the docs.
- **For another thread**: save it as a template, then start from it in the **Diagrams** tab.

Closing a diagram removes it from the thread for you and the agent. Files and templates you saved stay.

## Opening the code

A part can point to the file it stands for. Its file button opens that file in the side panel, at the right line when the agent gave one. A faded button means the file isn't in the project yet.

Diagrams don't follow the code on their own. When one looks out of date, open its menu and choose **Ask the agent to match it to the code**.
