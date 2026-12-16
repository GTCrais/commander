# Commander

A desktop app for running your projects' dev commands, organised into groups you can start, stop and restart on their own. Its built-in MCP server lets AI agents run them too.

Built with Electron, Vue 3 and TypeScript. Each command runs in a real terminal session (node-pty, with ConPTY on Windows) and its output is shown with xterm.js.

## Install on Windows

You need [Node.js](https://nodejs.org) 20.19+ or 22.12+.

```powershell
git clone https://github.com/GTCrais/commander.git
cd commander
npm install
npm run dist
```

This builds `dist\Commander Setup <version>.exe` for 64-bit (x64) Windows. Running it installs Commander for your user and adds Start menu and desktop shortcuts. The installer isn't code-signed, so the first time you run it Windows SmartScreen may say it "protected your PC". Choose **More info → Run anyway**.

## Run from source

After `npm install`:

```powershell
npm start
```

That builds the app and opens it. For working on the app itself, `npm run dev` opens it with live reload. Electron downloads its runtime the first time it starts.

## macOS

Commander is written to run on macOS too, but it hasn't been tested on a Mac yet. The Mac build has to be made on a Mac: Apple's packaging and signing tools only exist there.

1. On the Mac, clone the repo and run `npm install`. This also makes node-pty's macOS helper executable.
2. Run `npm run dist`. You get `dist/Commander-<version>-arm64.dmg` for Apple Silicon and `dist/Commander-<version>.dmg` for Intel.

The build has an ad-hoc signature, which is enough on the Mac that built it. To give it to other people, you need an Apple Developer ID and notarization (see the comments in `electron-builder.yml`).

On macOS, commands run through your login shell (`zsh -ilc`), so the PATH from `~/.zshrc` (Homebrew, nvm, fnm, Herd) applies. Copy and paste in the terminal use Cmd+C / Cmd+V, and Ctrl+C interrupts the command.

## Using it

- **Projects.** Add one with the **+** next to *Projects*: a name and a folder. Drag projects to reorder them, and right-click one for more options.
- **Commands.** Use **+ Command** in a project. A command runs in the project folder, or in its own working folder if you set one, with optional environment variables (`KEY=value`, one per line). Commands run through `cmd.exe` on Windows and your login shell on macOS.
  - *Start with the project*: the project's **Start** button starts it. Leave it off for one-off commands like `pnpm install`.
  - *Restart automatically*: starts it again whenever it exits on its own. The wait grows (1s, 2s, 4s… up to 30s) while it keeps failing.
- **Groups.** Use **+ Group**, then drag commands between groups. To take a command out of a group, drag it to the *Ungrouped* area, which appears while you drag. Drag a group by its handle (⠿) to reorder groups.
  - ▶ starts the group's commands that aren't running, and ■ stops the group.
  - ↻ restarts the group's running and crashed commands. Commands you stopped yourself stay stopped, and other groups keep running.
- **Terminal.** Shows the selected command's output, and you can type into it. On Windows, Ctrl+C copies when text is selected and otherwise interrupts the command, and Ctrl+V pastes. Right-click shows more options, and links open in your browser.
- **Stopping.** Commander sends Ctrl+C, and on Windows it answers cmd's "Terminate batch job (Y/N)?" for you. If the command is still running after 3 seconds, Commander kills its whole process tree. Quitting asks first if anything is running, then stops everything.
- **Closing.** On Windows, the close button hides Commander to the system tray, and your commands and the agents' MCP server keep running. Windows may put the icon behind the **^** arrow next to the clock; drag it out to keep it visible. Click the icon (or open Commander again) to bring the window back. Right-click it to quit, or to turn off *Keep running when the window is closed*, so that the close button quits instead. On macOS, closing the window quits.

## AI agents (MCP)

Commander has a built-in MCP server, so coding agents such as Claude Code can work with your commands. An agent can:

- list projects and their groups and commands, with each command's status (running, stopped, crashed…), process id and uptime
- read a command's settings and recent output, as plain text
- create a command, in an existing group or a new one
- start, stop and restart a command
- start, stop and restart a whole group, like the group buttons: a group restart only restarts the commands that were running or crashed

What an agent does shows up in the window right away, like anything you do yourself.

To connect your agents, click **Agents** at the bottom of the sidebar. The dialog lists the agents it finds on this computer. **Add** puts Commander in that agent's own MCP settings:

| Agent | Settings file | Then |
| :- | :- | :- |
| Claude Code (CLI, and the Claude desktop app's Code tab) | `~/.claude.json`, for all projects | Start a new session |
| Codex (app, CLI and IDE extension) | `~/.codex/config.toml` | Restart Codex |
| Antigravity | `~/.gemini/config/mcp_config.json` | Restart Antigravity |

Only Commander's entry is added. Everything else in the file stays as it was, and Commander checks each edit before saving it. **Remove** takes the entry out again. If Commander's address or token changes, the row says so and offers **Update**.

For any other agent, add an HTTP (streamable) MCP server with the address and header shown in the same dialog.

- **Open Commander first.** Agents connect when they start. If one started before Commander, reconnect it (in Claude Code: `/mcp`).
- **Only this computer.** The server listens on 127.0.0.1 and answers only requests that send the token. Requests from web pages are refused. Anyone with the token can run commands on your computer, so keep it private.
- **Settings** are in `mcp.json`, next to `commander.json`: `enabled`, `port` (7340) and `token`. The Agents dialog turns the server off and on. If port 7340 is taken, change `port` and click **Try again** in the dialog. For a new token, remove `token` from the file and restart Commander, then set up your agents again.

## Where things are saved

Plain JSON files. You can back them up, or edit them while the app is closed.

- Windows: `%APPDATA%\Commander\commander.json`
- macOS: `~/Library/Application Support/Commander/commander.json`

In the same folder, `mcp.json` holds the MCP server's settings and token, and `settings.json` the close-to-tray setting.

## Tests

`npm run test:e2e` builds the app and drives it with Playwright, using a temporary data folder, never the real one. The test covers:

- creating projects, groups and commands
- restarting a group without touching the other groups
- stopping `.cmd` wrappers and process trees that ignore Ctrl+C
- auto-restart
- drag and drop
- quitting with nothing left behind

`npm run test:mcp` checks the MCP server the same way. It connects like an agent and uses every tool, group restarts included. It also checks that requests are refused when they have no token, come from a web page, or use another host name. It adds Commander to, updates and removes it from Claude Code, Codex and Antigravity settings in a fake home folder (`COMMANDER_AGENT_HOME`), checking that nothing else in those files changes.

`npm run test:tray` checks closing to the tray: a running command keeps running and isn't sent to the hidden window, opening Commander again brings the window back with every line in place, and quitting from the tray stops everything.

The tests run the MCP server on a free port (`COMMANDER_MCP_PORT=0`), so they don't clash with a Commander you have open. To test an installed or packaged build instead, set `COMMANDER_EXE` to its `Commander.exe` and run `node tests/e2e.mjs`, `node tests/mcp.mjs` or `node tests/tray.mjs`.

## Notes

- `node-pty` ships ready-made builds, so its install script, which would compile from source, is turned off in `allowScripts` in `package.json`. Commander's own `postinstall` only fixes the macOS helper's file permission.
- The app icon is drawn in `build/icon.svg`, and the simpler tray icon in `build/tray.svg`. After editing them, run `npx electron scripts/make-icon.js` to render `build/icon.png`, or `npx electron scripts/make-tray-icon.js` to render `build/tray.ico`.
