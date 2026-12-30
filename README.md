# Fytmi

Your own fitness log: goal, weight, food, workouts, measurements and progress photos, with an agent you can tell anything.

## Start it

Double-click **Start Fytmi.command**. It opens http://localhost:4545 in your browser. Close its window to stop.

Or in Terminal:

```bash
npm start
```

It needs Node.js 22.5 or newer. There is nothing to install.

## The agent

Write to it in the dark panel on any screen, or in Terminal:

```bash
./fit "had 2 rotis and dal, then 45 minutes of push day"
```

```bash
./fit
```

Say what you ate in plain words. It works out the calories, protein, carbs and fat, and tells you how much protein you've had that day against how much you need. These are estimates; tap a food to change its numbers.

Both share the same log, memory and conversation. It runs on the Claude CLI already signed in on this Mac and uses that account's limits. It can only use the actions in `lib/mcp.mjs`: it can't open your files, run commands or browse the web.

If it says Claude isn't signed in, run `claude` in Terminal once and sign in.

## Where your data is

`~/Library/Application Support/Repbook/mine`

- `repbook.db` holds everything you log.
- `photos/` holds your photos, with location and other hidden data removed.

The folder keeps the app's first name, Repbook, so nothing you logged had to move. It isn't in this folder, so deleting or moving the app doesn't touch it. To back it up, copy that folder.

The page only opens on this Mac. What you write to the agent, the parts of your log it needs to answer, and photos you attach or ask it to look at are sent to Claude. Nothing else leaves the Mac.

## For changing the app

| File | What it does |
| --- | --- |
| `lib/goal.mjs` | Calories, trend, pace and dates |
| `lib/store.mjs` | All reading and saving, checks and undo |
| `lib/agent.mjs` | The agent's instructions and how it is run |
| `lib/mcp.mjs` | What the agent is allowed to do |
| `server.mjs` | The local web server |
| `public/` | The screens |
| `public/lib/motion.js`, `public/lib/effects.js`, `public/motion/` | The animations |

The animations use no outside code. If your Mac is set to reduce motion, the screens stay still.

Some names inside the code still say `repbook`, the app's first name: the data folder, the database, the `x-repbook` header and the `REPBOOK_` settings. Run the tests with `npm test`. `PORT` changes the port and `REPBOOK_DATA` the data folder.
