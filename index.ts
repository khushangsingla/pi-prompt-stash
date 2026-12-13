import { AsyncLocalStorage } from "node:async_hooks";
import { CustomEditor, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { EditorComponent } from "@earendil-works/pi-tui";

const ENTRY_TYPE = "prompt-stash";
const POP_COMMAND = /^\/stash-pop(?::\d+)?(?:\s|$)/;
// Don't move a draft into another session or a different history branch.
const NAVIGATION_COMMAND = /^\/(?:new|resume|fork|clone|tree|import|quit)(?:\s|$)/;

interface SavedStash {
	version: 1;
	stack: string[];
}

function isSavedStash(data: unknown): data is SavedStash {
	if (!data || typeof data !== "object") return false;
	const state = data as Partial<SavedStash>;
	return state.version === 1 && Array.isArray(state.stack) && state.stack.every((text) => typeof text === "string");
}

export default function promptStash(pi: ExtensionAPI) {
	let stack: string[] = [];
	let revision = 0;
	let active = false;
	const submissions = new AsyncLocalStorage<{ restored: boolean }>();

	function updateStatus(ctx: ExtensionContext) {
		if (ctx.mode !== "tui") return;
		ctx.ui.setStatus(ENTRY_TYPE, stack.length ? `stash: ${stack.length}` : undefined);
	}

	function save(ctx: ExtensionContext, nextStack: string[]) {
		// Commit only after persistence succeeds, so a failed write cannot lose
		// a draft or leave a phantom item in the in-memory stack.
		pi.appendEntry(ENTRY_TYPE, { version: 1, stack: [...nextStack] } satisfies SavedStash);
		stack = nextStack;
		revision++;
		updateStatus(ctx);
	}

	function reconstruct(ctx: ExtensionContext) {
		stack = [];
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type === "custom" && entry.customType === ENTRY_TYPE && isSavedStash(entry.data)) {
				stack = [...entry.data.stack];
			}
		}
		revision++;
		updateStatus(ctx);
	}

	function restore(ctx: ExtensionContext, manual = false): boolean {
		if (!active || ctx.mode !== "tui") return false;
		if (!stack.length) {
			if (manual) ctx.ui.notify("Prompt stash is empty.", "info");
			return false;
		}
		// Never overwrite text placed here by the user or another extension.
		if (ctx.ui.getEditorText().length) {
			if (manual) ctx.ui.notify("Editor is not empty. Stash or clear it first.", "warning");
			return false;
		}
		const text = stack[stack.length - 1]!;
		save(ctx, stack.slice(0, -1));
		ctx.ui.setEditorText(text);
		return true;
	}

	function observeSubmissions(editor: EditorComponent, ctx: ExtensionContext): EditorComponent {
		const originalSetText = editor.setText.bind(editor);
		editor.setText = (text) => {
			// Some async command handlers clear the editor again when they finish.
			// Only suppress clears belonging to a submission that already restored
			// a draft. User Ctrl+C and unrelated editor changes still work normally.
			if (text === "" && submissions.getStore()?.restored) return;
			originalSetText(text);
		};

		const originalSubmit = editor.onSubmit;
		let wrappedSubmit: EditorComponent["onSubmit"];
		// Pi assigns onSubmit after constructing a custom editor. Observe the
		// callback itself, not Enter: autocomplete, multiline input and remapped
		// submit keys must not accidentally pop the stack.
		Object.defineProperty(editor, "onSubmit", {
			configurable: true,
			enumerable: true,
			get: () => wrappedSubmit,
			set: (handler: EditorComponent["onSubmit"]) => {
				wrappedSubmit = handler && ((text: string) => {
					if (!text.trim() || POP_COMMAND.test(text) || NAVIGATION_COMMAND.test(text)) {
						return handler.call(editor, text);
					}
					const expectedRevision = revision;
					const submission = { restored: false };
					const restoreOnce = () => {
						if (!submission.restored && revision === expectedRevision) {
							submission.restored = restore(ctx);
						}
					};
					return submissions.run(submission, () => {
						const result = handler.call(editor, text) as unknown;
						restoreOnce();
						// Fallback for a custom editor/handler that clears asynchronously.
						// Revision + active guards keep stale callbacks from popping a
						// newer stash or touching a replaced session/branch.
						if (result && typeof (result as PromiseLike<unknown>).then === "function") {
							void Promise.resolve(result).then(restoreOnce, () => {});
						}
						return result;
					});
				});
			},
		});
		editor.onSubmit = originalSubmit;
		return editor;
	}

	pi.registerShortcut("ctrl+s", {
		description: "Stash the current prompt and clear the editor (LIFO)",
		handler: async (ctx) => {
			if (!active || ctx.mode !== "tui") return;
			const text = ctx.ui.getEditorText(); // Expands collapsed paste markers.
			if (!text.trim()) return;
			save(ctx, [...stack, text]);
			ctx.ui.setEditorText("");
		},
	});

	pi.registerCommand("stash-pop", {
		description: "Restore the latest stashed prompt without sending it",
		handler: async (args, ctx) => {
			if (ctx.mode !== "tui") {
				if (ctx.hasUI) ctx.ui.notify("Prompt stash requires interactive terminal mode.", "warning");
				return;
			}
			if (args.trim()) {
				ctx.ui.notify("Usage: /stash-pop", "warning");
				return;
			}
			restore(ctx, true);
		},
	});

	pi.on("session_start", (_event, ctx) => {
		active = true;
		reconstruct(ctx);
	});
	// This event follows ALL session_start handlers. Installing earlier lets
	// a later editor extension (e.g. pi-vim-flash) replace our submission hook.
	pi.on("resources_discover", (_event, ctx) => {
		if (!active || ctx.mode !== "tui") return;
		const previousFactory = ctx.ui.getEditorComponent();
		ctx.ui.setEditorComponent((tui, theme, keybindings) =>
			observeSubmissions(previousFactory?.(tui, theme, keybindings) ?? new CustomEditor(tui, theme, keybindings), ctx),
		);
	});
	pi.on("session_tree", (_event, ctx) => reconstruct(ctx));
	pi.on("session_shutdown", () => {
		active = false;
		revision++;
	});
}
