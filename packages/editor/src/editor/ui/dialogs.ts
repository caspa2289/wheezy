export interface ITextDialogOptions {
    title: string
    label: string
    value?: string
    confirmLabel?: string
    cancelLabel?: string
}

export interface IConfirmDialogOptions {
    title: string
    message: string
    confirmLabel?: string
    cancelLabel?: string
    danger?: boolean
}

interface DialogParts {
    backdrop: HTMLDivElement
    form: HTMLFormElement
    cancel: HTMLButtonElement
    confirm: HTMLButtonElement
    actions: HTMLDivElement
    close: () => void
}

function createDialog(
    title: string,
    confirmLabel: string,
    cancelLabel: string,
    onClose: () => void
): DialogParts {
    const previousFocus = document.activeElement as HTMLElement | null
    const backdrop = document.createElement('div')
    backdrop.className = 'ed-modal-backdrop'
    backdrop.dataset.dialog = 'true'
    const form = document.createElement('form')
    form.className = 'ed-modal'
    form.setAttribute('role', 'dialog')
    form.setAttribute('aria-modal', 'true')
    const heading = document.createElement('div')
    heading.className = 'ed-modal-title'
    heading.textContent = title
    const headingId = `ed-dialog-title-${crypto.randomUUID()}`
    heading.id = headingId
    form.setAttribute('aria-labelledby', headingId)
    const actions = document.createElement('div')
    actions.className = 'ed-modal-actions'
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'ed-btn'
    cancel.dataset.dialogCancel = 'true'
    cancel.textContent = cancelLabel
    const confirm = document.createElement('button')
    confirm.type = 'submit'
    confirm.className = 'ed-btn'
    confirm.dataset.dialogConfirm = 'true'
    confirm.textContent = confirmLabel
    actions.append(cancel, confirm)
    form.append(heading)
    backdrop.append(form)
    let closed = false
    const close = () => {
        if (closed) return
        closed = true
        backdrop.remove()
        previousFocus?.focus()
        onClose()
    }
    cancel.addEventListener('click', close)
    backdrop.addEventListener('pointerdown', (event) => {
        if (event.target === backdrop) close()
    })
    backdrop.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            event.preventDefault()
            close()
        }
    })
    return { backdrop, form, cancel, confirm, actions, close }
}

export function showTextDialog(
    options: ITextDialogOptions
): Promise<string | null> {
    return new Promise((resolve) => {
        let result: string | null = null
        const dialog = createDialog(
            options.title,
            options.confirmLabel ?? 'Create',
            options.cancelLabel ?? 'Cancel',
            () => resolve(result)
        )
        const label = document.createElement('label')
        label.textContent = options.label
        const input = document.createElement('input')
        input.name = 'value'
        input.dataset.dialogInput = 'true'
        input.value = options.value ?? ''
        input.autocomplete = 'off'
        input.required = true
        label.htmlFor = input.id = `ed-dialog-input-${crypto.randomUUID()}`
        const error = document.createElement('div')
        error.className = 'ed-modal-error'
        error.setAttribute('role', 'alert')
        dialog.form.append(label, input, error, dialog.actions)
        dialog.form.addEventListener('submit', (event) => {
            event.preventDefault()
            const value = input.value.trim()
            if (!value) {
                error.textContent = 'Enter a name.'
                input.focus()
                return
            }
            result = value
            dialog.close()
        })
        document.body.append(dialog.backdrop)
        input.focus()
        input.select()
    })
}

export function showConfirmDialog(
    options: IConfirmDialogOptions
): Promise<boolean> {
    return new Promise((resolve) => {
        let confirmed = false
        const dialog = createDialog(
            options.title,
            options.confirmLabel ?? 'Confirm',
            options.cancelLabel ?? 'Cancel',
            () => resolve(confirmed)
        )
        const message = document.createElement('div')
        message.className = 'ed-modal-message'
        message.textContent = options.message
        if (options.danger) dialog.confirm.classList.add('ed-danger')
        dialog.form.append(message, dialog.actions)
        dialog.form.addEventListener('submit', (event) => {
            event.preventDefault()
            confirmed = true
            dialog.close()
        })
        document.body.append(dialog.backdrop)
        dialog.confirm.focus()
    })
}
