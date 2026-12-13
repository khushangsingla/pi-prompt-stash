# Pi prompt stash

Installed globally at `~/.pi/agent/extensions/prompt-stash/index.ts`.
Run `/reload` in Pi to enable it in your current session.

## Usage

- **Ctrl+S** saves the current editor text and clears the editor.
- Type and submit another prompt, slash command, or `!` / `!!` shell command.
  The most recently stashed draft immediately returns to the editor. It is
  **not sent automatically** and you don't have to wait for the agent's reply.
- **`/stash-pop`** restores the top item without sending a prompt to the model.
- Each submission or manual recovery pops **one** item; the stack is **LIFO**.
- The footer shows `stash: N` while items remain.
- Empty or whitespace-only input is not stashed. Newlines and expanded pasted
  text are preserved. Restoration never overwrites a nonempty editor.

Example:

```text
Write a long prompt A → Ctrl+S
Write another draft B → Ctrl+S
Send a side question  → B is restored; A remains stashed
Send B                → A is restored
```

Alternatively, type `/stash-pop` to recover B immediately, without asking a
side question. Clear or stash B before recovering A if you haven't sent B yet.

## Persistence and boundaries

Stash snapshots are stored as custom entries in the **current Pi session**,
not in model context. Reloading or resuming a saved session restores the stack.
History navigation reconstructs state from the active branch, not abandoned
branches. A new session starts with its own stash.

Session/history navigation commands (`/new`, `/resume`, `/fork`, `/clone`,
`/tree`, `/import`) and `/quit` do not auto-pop: drafts stay associated with
the original session/branch. `/reload` does auto-pop like a normal command.

Pi must save the session for data to survive a process restart. `--no-session`
is ephemeral, and a brand-new session with no conversation is not yet saved by
Pi. Once a user message has been recorded, Pi persists these entries normally.

**Privacy:** Saved stashes contain the complete draft text in the session's
JSONL file. They are not included in model requests, but session files/backups
can contain sensitive draft content.

## Compatibility

This extension uses Pi's public extension APIs. It installs its submission
hook during `resources_discover`, after all `session_start` handlers finish,
so it wraps the final editor—including `pi-vim-flash`—regardless of startup
load order. Extensions that replace the editor dynamically after startup
must preserve the previous factory. The plugin is terminal-only;
RPC/print/JSON modes do not manipulate an editor.

Ctrl+S retains its normal meaning in Pi's model/session pickers. If your
terminal intercepts Ctrl+S for software flow control, disable that in the
terminal (commonly `stty -ixon` before starting Pi).

## Tests in this workspace

```sh
node --test /workspace/prompt-stash.test.mjs
python3 /workspace/prompt-stash.smoke.py
PI_TEST_EXTRA_EXTENSION=~/.pi/agent/npm/node_modules/pi-vim-flash/src/index.ts \
  python3 /workspace/prompt-stash.smoke.py
```

The unit tests load the actual extension through Pi's loader and exercise Pi's
real editor. The smoke test launches an isolated Pi terminal, uses only control
commands, and makes no model calls or changes to your settings.
