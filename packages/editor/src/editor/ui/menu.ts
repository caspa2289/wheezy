export interface IContextMenuItem {
    label: string
    action: () => void
    disabled?: boolean
    danger?: boolean
}

export type ContextMenuEntry = IContextMenuItem | 'separator'

export function positionMenu(
    menu: HTMLElement,
    anchor: HTMLElement,
    minWidth = 170
) {
    const hostDocument = anchor.ownerDocument
    const hostWindow = hostDocument.defaultView!
    menu.style.position = 'fixed'
    menu.style.minWidth = `${minWidth}px`
    menu.style.visibility = 'hidden'
    hostDocument.body.append(menu)

    const anchorRect = anchor.getBoundingClientRect()
    const menuRect = menu.getBoundingClientRect()
    const margin = 8
    const gap = 2
    const below = Math.max(
        0,
        hostWindow.innerHeight - anchorRect.bottom - margin - gap
    )
    const above = Math.max(0, anchorRect.top - margin - gap)
    const openBelow = below >= Math.min(menuRect.height, 240) || below >= above
    const available = openBelow ? below : above
    const height = Math.min(menuRect.height, available)
    const width = Math.min(menuRect.width, hostWindow.innerWidth - margin * 2)
    const top = openBelow
        ? anchorRect.bottom + gap
        : anchorRect.top - gap - height
    const left = Math.max(
        margin,
        Math.min(anchorRect.left, hostWindow.innerWidth - width - margin)
    )

    menu.style.maxHeight = `${available}px`
    menu.style.left = `${left}px`
    menu.style.top = `${Math.max(margin, Math.min(top, hostWindow.innerHeight - height - margin))}px`
    menu.style.visibility = 'visible'
}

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

    const anchor = document.createElement('div')
    anchor.style.position = 'fixed'
    anchor.style.left = `${clientX}px`
    anchor.style.top = `${clientY}px`
    anchor.style.width = '0'
    anchor.style.height = '0'
    document.body.append(anchor)
    positionMenu(menu, anchor)
    anchor.remove()
    document.addEventListener('pointerdown', onOutside, true)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
}
