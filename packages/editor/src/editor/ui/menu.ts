export interface IContextMenuItem {
    label: string
    action: () => void
    disabled?: boolean
    danger?: boolean
}

export type ContextMenuEntry = IContextMenuItem | 'separator'

export function showContextMenu(
    entries: ContextMenuEntry[],
    clientX: number,
    clientY: number
): void {
    const menu = document.createElement('div')
    menu.className = 'ed-menu ed-context-menu'
    menu.setAttribute('role', 'menu')

    const close = () => {
        menu.remove()
        document.removeEventListener('pointerdown', onOutside, true)
        window.removeEventListener('blur', close)
        window.removeEventListener('resize', close)
    }
    const onOutside = (event: Event) => {
        if (!menu.contains(event.target as Node)) {
            close()
        }
    }

    for (const entry of entries) {
        if (entry === 'separator') {
            menu.append(document.createElement('hr'))
            continue
        }
        const item = document.createElement('button')
        item.type = 'button'
        item.textContent = entry.label
        item.disabled = entry.disabled ?? false
        item.setAttribute('role', 'menuitem')
        if (entry.danger) {
            item.className = 'ed-danger'
        }
        item.addEventListener('click', (event) => {
            event.stopPropagation()
            close()
            entry.action()
        })
        menu.append(item)
    }

    menu.style.position = 'fixed'
    document.body.append(menu)
    const rect = menu.getBoundingClientRect()
    menu.style.left = `${Math.max(4, Math.min(clientX, window.innerWidth - rect.width - 4))}px`
    menu.style.top = `${Math.max(4, Math.min(clientY, window.innerHeight - rect.height - 4))}px`
    document.addEventListener('pointerdown', onOutside, true)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
}
