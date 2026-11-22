/**
 * Undoable editor command: `do` applies, `undo` reverts. Both may be async
 * (model instantiation re-uploads a GLB). Commands are expected to be
 * re-executable (redo = do again) — capture "before" state lazily on the
 * first `do`, and keep created ids stable across undo/redo cycles.
 */
export interface IEditorCommand {
    readonly label: string
    do: () => void | Promise<void>
    undo: () => void | Promise<void>
}

/**
 * Linear undo/redo stack with a re-entrancy guard (executing a command may
 * trigger UI refreshes that must not feed back into the stack) and an
 * `onChange` hook the toolbar uses to keep the undo/redo buttons enabled.
 */
export class CommandStack {
    onChange?: () => void

    #undoStack: IEditorCommand[] = []
    #redoStack: IEditorCommand[] = []
    #busy = false

    get canUndo(): boolean {
        return this.#undoStack.length > 0
    }

    get canRedo(): boolean {
        return this.#redoStack.length > 0
    }

    get busy(): boolean {
        return this.#busy
    }

    get undoLabel(): string | undefined {
        return this.#undoStack[this.#undoStack.length - 1]?.label
    }

    get redoLabel(): string | undefined {
        return this.#redoStack[this.#redoStack.length - 1]?.label
    }

    async execute(command: IEditorCommand) {
        if (this.#busy) {
            return
        }
        this.#busy = true
        try {
            await command.do()
            this.#undoStack.push(command)
            this.#redoStack.length = 0
        } finally {
            this.#busy = false
        }
        this.onChange?.()
    }

    async undo() {
        const command = this.#undoStack.pop()
        if (!command || this.#busy) {
            if (command) {
                this.#undoStack.push(command)
            }
            return
        }
        this.#busy = true
        try {
            await command.undo()
            this.#redoStack.push(command)
        } finally {
            this.#busy = false
        }
        this.onChange?.()
    }

    async redo() {
        const command = this.#redoStack.pop()
        if (!command || this.#busy) {
            if (command) {
                this.#redoStack.push(command)
            }
            return
        }
        this.#busy = true
        try {
            await command.do()
            this.#undoStack.push(command)
        } finally {
            this.#busy = false
        }
        this.onChange?.()
    }

    clear() {
        this.#undoStack.length = 0
        this.#redoStack.length = 0
        this.onChange?.()
    }
}
