# Fytmi

Your own fitness log: goal, weight, food, workouts, measurements and progress photos, with an agent you can tell anything.

## Start it

Double-click **Start Fytmi.command**. It opens http://localhost:4545 in your browser. Close its window to stop.

Or in Terminal:

```bash
npm start
```

It needs Node.js 22.13 or newer. There is nothing to install.

## Accounts

The first time you open it, you create an account. Everyone who signs up gets a log of their own, and nobody can see or change anyone else's. If this Mac already has a log from before there were accounts, the sign-up form offers it to you.

You stay logged in for 30 days after your last visit. To log out or change your password, go to **Goal and me**, then Settings. In a narrow window that is the round button with your initials at the top right.

Forgot your password? Choose a new one in Terminal, on the Mac that Fytmi runs on:

```bash
./fit --password you@example.com
```

## The agent

Write to it in the panel on the right of any screen, or in Terminal:

```bash
./fit "had 2 rotis and dal, then 45 minutes of push day"
```

```bash
./fit
```

With more than one account on this Mac, or an older log that nobody has signed up for, say whose log it is for:

```bash
./fit --as you@example.com "had 2 rotis and dal"
```

Say what you ate in plain words. It works out the calories, protein, carbs and fat, and tells you how much protein you've had that day against how much you need. These are estimates; tap a food to change its numbers.

Both share the same log, memory and conversation. It runs on the Claude CLI already signed in on this Mac and uses that account's limits. It can only use the actions in `lib/mcp.mjs`: it can't open your files, run commands or browse the web.

If it says Claude isn't signed in, run `claude` in Terminal once and sign in.

## Where your data is

In `~/Library/Application Support/Repbook`:

- `accounts.db` holds the emails, and the passwords in a form that can't be turned back into the password.
- `mine/` is the log of the account that was first, or that took over the log that was already here.
- `users/` has a folder for every other account, with their log in its own `mine/`.

In each `mine/` folder, `repbook.db` holds everything they log and `photos/` their photos, with location and other hidden data removed. The files themselves aren't locked: whoever can use this Mac as you can open them.

The folder keeps the app's first name, Repbook, so nothing you logged had to move. It isn't in this folder, so deleting or moving the app doesn't touch it. To back it up, copy that folder.

The page only opens on this Mac. What you write to the agent, the parts of your log it needs to answer, and photos you attach or ask it to look at are sent to Claude. Nothing else leaves the Mac.

## For changing the app

| File | What it does |
| --- | --- |
| `lib/goal.mjs` | Calories, trend, pace and dates |
| `lib/store.mjs` | All reading and saving, checks and undo |
| `lib/agent.mjs` | The agent's instructions and how it is run |
| `lib/mcp.mjs` | What the agent is allowed to do |
| `lib/accounts.mjs` | Signing up, logging in and staying logged in |
| `lib/people.mjs` | Opens each person's own log, and no other |
| `server.mjs` | The local web server |
| `public/` | The screens. `styles.css` has the glass, its colours and the font |
| `public/lib/glass.js` | The bent edge of the glass, in Chrome and Edge |
| `public/lib/motion.js`, `public/lib/effects.js`, `public/motion/` | The animations |

The animations use no outside code. If your Mac is set to reduce motion, the screens stay still, and with less transparency the glass turns solid. The font is San Francisco, which comes with Macs, iPhones and iPads; other devices show their own.

Some names inside the code still say `repbook`, the app's first name: the data folder, the database, the `x-repbook` header and the `REPBOOK_` settings. Run the tests with `npm test`. `PORT` changes the port and `REPBOOK_DATA` the data folder.
