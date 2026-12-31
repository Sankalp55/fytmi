# Fytmi

Your own fitness log: goal, weight, food, workouts, measurements and progress photos, with an agent you can tell anything.

It runs in one of two ways: on your own Mac, for whoever uses that Mac, or online on Vercel, for people you invite. The screens and the rules are the same.

## Start it on your Mac

Double-click **Start Fytmi.command**. It opens http://localhost:4545 in your browser. Close its window to stop.

Or in Terminal:

```bash
npm start
```

It needs Node.js 22.13 or newer. There is nothing to install.

## Put it online

Online, the logs are in a Postgres database and the photos in a private Vercel Blob store. The agent answers from your own Mac, with the Claude you are signed in to there, so it needs no key and costs nothing extra. In your Vercel project:

1. **Storage** → add **Neon** (Postgres). Region Singapore, plan Free, Auth off. It sets `DATABASE_URL`.
2. **Storage** → create a **Blob** store. Access **Private**, region Singapore. It sets `BLOB_STORE_ID`.
3. **Settings** → **Environment Variables**, for Production:
   - `FYTMI_INVITE_CODE`: make one up, at least 8 letters and digits. Only people who have it can sign up. You can send them `https://your-address/signup#invite=THE-CODE`.
4. **Deployments** → **Redeploy**. A site only sees new settings after that.
5. Open the site, sign up, and connect your Mac (below).

Until all of it is there, the site shows what is still missing and lets nobody in. If the invite code gets around, change `FYTMI_INVITE_CODE` and redeploy: everyone who has an account keeps it. `vercel.json` puts the app in Singapore, next to the database; if you choose another region for the database, change it there as well.

### The agent, online

Install Claude Code on your Mac, type `claude` in Terminal and sign in. It also needs Node.js 22.13 or newer. Then run this in the Fytmi folder, with the main address of your site (in Vercel: your project, under Domains):

```bash
./fit --online --agent https://your-fytmi
```

It asks for the email and password you use on the site, and whether it should start by itself whenever you log in to your Mac. From then on you can write to the agent from any device, while that Mac is on, awake and online. When it isn't, everything else on the site still works and you type the numbers yourself.

A Mac goes to sleep by itself when nobody uses it. To keep it answering, leave it plugged in with the lid open, and switch on "Prevent automatic sleeping on power adapter when the display is off" in System Settings, under Battery, Options (on a desktop Mac: "Prevent automatic sleeping when the display is off", under Energy).

- It answers for your account only. Somebody else who signs up has no agent, unless they connect a Mac of their own, with their own Claude and a copy of the Fytmi folder. Every Mac that is connected asks the site all day whether there is something to do. Vercel's free plan has room for one or two of them; with more, Vercel can close the whole site. That usually lasts at least 30 days, and it doesn't open again by itself: you have to write to Vercel's support or move the project to a paid plan.
- It counts towards the limits of your Claude plan, like using Claude Code yourself. You choose the model on the site, under **Goal and me**, then Settings.
- Nothing on your Mac is opened to the internet: a small program there (`lib/helper.mjs`) asks the site whether you wrote something. Claude gets Fytmi's own tools and nothing else: no files, no Terminal, no web.
- Your password isn't kept on the Mac. A login is, in `~/Library/Application Support/Repbook/online`, readable by you only. Changing your password on the site ends it.
- After you update the Fytmi folder, run the command again and answer `y`. The program in the background is a copy, and this renews it.
- To end it: `./fit --online --agent stop`

If you would rather have an agent for everybody who signs up, without a Mac, add `ANTHROPIC_API_KEY` in Vercel. Then all of them get answers through the Claude API, which you pay for, so set a spend limit in the Claude Console too. `FYTMI_MODEL` can be `haiku` (the default and by far the cheapest), `sonnet` or `opus`. `FYTMI_DAILY_MESSAGES` is how many messages each person may send in a day: 40 if you leave it out, and 0 switches the agent off. Everybody together can send ten times as many.

### Good to know

The free plans have limits. Photos stop at 150 a month for each person, 900 for everybody and 950 MB in all, because going over Vercel's own limit would close the photos for 30 days (`lib/online/person.mjs`). If the site says the database has used up its free allowance, the logs are still there: it opens again next month, or as soon as you move Neon to a paid plan.

A log on your Mac and one online are two separate logs. If somebody forgets their password online, set a new one from your Mac. It asks for the address of the database, which Neon shows under Connect:

```bash
npm install
```

```bash
./fit --online --password them@example.com
```

To try the online version on your Mac first, with a pretend Claude and nothing kept, you need Postgres (`brew install postgresql`) and `npm install`. Then run this and open http://localhost:4600:

```bash
npm run try-online
```

With `npm run try-online -- --mac` you connect a Mac to it yourself, the same way as to the real one.

## Accounts

The first time you open it, you create an account. Everyone who signs up gets a log of their own, and nobody can see or change anyone else's. If this Mac already has a log from before there were accounts, the sign-up form offers it to you.

You stay logged in for 30 days after your last visit. To log out or change your password, go to **Goal and me**, then Settings. In a narrow window that is the round button with your initials at the top right.

Forgot your password? Choose a new one in Terminal, on the Mac that Fytmi runs on:

```bash
./fit --password you@example.com
```

## The agent on your Mac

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

Both share the same log, memory and conversation. It runs on the Claude CLI already signed in on this Mac and uses that account's limits. It can only use the actions in `lib/tools.mjs`: it can't open your files, run commands or browse the web.

If it says Claude isn't signed in, run `claude` in Terminal once and sign in.

## Where your data is on your Mac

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
| `lib/tools.mjs` | What the agent is allowed to do. `lib/mcp.mjs` offers it to the Claude CLI |
| `lib/accounts.mjs` | Signing up, logging in and staying logged in |
| `lib/people.mjs` | Opens each person's own log, and no other |
| `server.mjs` | The web server, on your Mac and online |
| `lib/mac.mjs` | What only the Mac version has: files on disk and the Claude CLI |
| `lib/claude.mjs` | Runs the Claude CLI for one answer |
| `lib/online/` | What only the online version has: the database, photo storage, limits, and the agent: through a Mac (`macs.mjs`) or the Claude API (`agent.mjs`) |
| `lib/helper.mjs`, `lib/connect.mjs` | The Mac's side of the online agent, and `./fit --online --agent`, which sets it up |
| `stand-ins/` | A pretend database, photo storage and Claude, for the tests and for trying it |
| `pages/`, `public/` | The screens. Anyone can download what is in `public/`; the two pages in `pages/` go through the server. `styles.css` has the glass, its colours and the font |
| `public/lib/glass.js` | The bent edge of the glass, in Chrome and Edge |
| `public/lib/motion.js`, `public/lib/effects.js`, `public/motion/` | The animations |

The animations use no outside code. If your Mac is set to reduce motion, the screens stay still, and with less transparency the glass turns solid. The font is San Francisco, which comes with Macs, iPhones and iPads; other devices show their own.

Some names inside the code still say `repbook`, the app's first name: the data folder, the database, the `x-repbook` header and the `REPBOOK_` settings. Run the tests with `npm test`; those of the online version are skipped without `npm install` and Postgres. `PORT` changes the port and `REPBOOK_DATA` the data folder.
