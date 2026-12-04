export type EditorIcon =
    | 'play'
    | 'file'
    | 'view'
    | 'translate'
    | 'rotate'
    | 'scale'
    | 'axes'
    | 'undo'
    | 'redo'
    | 'folder'
    | 'folder-open'
    | 'model'
    | 'script'
    | 'prefab'
    | 'audio'
    | 'image'
    | 'decal'
    | 'resolution'
    | 'transform'
    | 'camera'
    | 'light'
    | 'rigid-body'
    | 'collider'
    | 'animation'
    | 'controller'

const paths: Record<EditorIcon, string> = {
    play: '<path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none"/>',
    file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>',
    view: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    translate:
        '<path d="M12 2v20M2 12h20M9 5l3-3 3 3M9 19l3 3 3-3M5 9l-3 3 3 3M19 9l3 3-3 3"/>',
    rotate: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.1 8a7 7 0 0 1 11.8-1L20 12M4 12l2.1 5a7 7 0 0 0 11.8-1"/>',
    scale: '<path d="M4 14v6h6M20 10V4h-6M14 4h6v6M10 20H4v-6M8 16 20 4"/>',
    axes: '<circle cx="12" cy="17" r="2"/><path d="M12 15V3M10 16l-7 4M14 16l7 4M9 6l3-3 3 3M3 17v3h3M21 17v3h-3"/>',
    undo: '<path d="M9 7 4 12l5 5M4 12h9a7 7 0 0 1 7 7"/>',
    redo: '<path d="m15 7 5 5-5 5M20 12h-9a7 7 0 0 0-7 7"/>',
    folder: '<path d="M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    'folder-open':
        '<path d="M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v2M3 7v11a2 2 0 0 0 2 2h13l4-9H8l-3 7"/>',
    model: '<path d="m12 2 9 5v10l-9 5-9-5V7z"/><path d="m3 7 9 5 9-5M12 12v10M7.5 4.5l9 5"/>',
    script: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M9 12l-2 2 2 2M15 12l2 2-2 2M13 11l-2 8"/>',
    prefab: '<path d="m12 2 8 4.5v9L12 20l-8-4.5v-9z"/><path d="m4 6.5 8 4.5 8-4.5M12 11v9"/><path d="M17 3v5M14.5 5.5h5"/>',
    audio: '<path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15 9a4 4 0 0 1 0 6M18 6a8 8 0 0 1 0 12"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m4 18 5-5 4 4 3-3 4 4"/>',
    // a patch projected onto a surface — the decal's whole idea in one glyph
    decal: '<path d="m3 16 9 4 9-4-9-4z"/><ellipse cx="12" cy="13" rx="3.2" ry="1.5"/><path d="M12 3v6" stroke-dasharray="2 2"/>',
    // a frame inside a screen — the render target size
    resolution:
        '<rect x="2" y="4" width="20" height="13" rx="2"/><rect x="6.5" y="7.5" width="11" height="6"/><path d="M9 21h6"/>',
    transform: '<path d="M5 3v16M3 5h4M3 19h4M19 5v16M15 5h4M15 19h4M8 12h8"/>',
    camera: '<path d="m15 10 5-3v10l-5-3z"/><rect x="3" y="5" width="12" height="14" rx="2"/>',
    light: '<path d="M9 18h6M10 22h4M8.5 14.5a6 6 0 1 1 7 0L15 18H9z"/><path d="M12 2V0M4.9 4.9 3.5 3.5M19.1 4.9l1.4-1.4M2 12H0M24 12h-2"/>',
    'rigid-body':
        '<circle cx="12" cy="12" r="8"/><path d="M12 4v16M4 12h16M7 7l10 10M17 7 7 17"/>',
    collider:
        '<path d="m12 2 9 5v10l-9 5-9-5V7z"/><path d="m3 7 9 5 9-5M12 12v10" stroke-dasharray="2 2"/>',
    animation:
        '<path d="M4 19c3-9 6 0 9-9s5 0 7-5"/><circle cx="4" cy="19" r="2"/><circle cx="20" cy="5" r="2"/>',
    controller:
        '<path d="M7 8h10l3 5v5l-3 2-2-4H9l-2 4-3-2v-5z"/><path d="M7 11v4M5 13h4M15 12h1M18 14h1"/>',
}

export function icon(name: EditorIcon, size = 16): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('width', String(size))
    svg.setAttribute('height', String(size))
    svg.setAttribute('fill', 'none')
    svg.setAttribute('stroke', 'currentColor')
    svg.setAttribute('stroke-width', '1.7')
    svg.setAttribute('stroke-linecap', 'round')
    svg.setAttribute('stroke-linejoin', 'round')
    svg.setAttribute('aria-hidden', 'true')
    svg.dataset.icon = name
    svg.classList.add('ed-icon')
    svg.innerHTML = paths[name]
    return svg
}
