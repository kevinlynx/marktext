// Link renderers store raw text and ranges in dataset attributes for the link popover.

export interface IExtractedLinkInfo {
    href: string | null;
    raw: string;
    text: string;
    range: { start: number; end: number } | null;
    // Obsidian wikilink destination as written (`note#heading`), resolved by
    // the host against the document directory.
    wikiTarget?: string;
}

function readHref(el: HTMLElement): string | null {
    const attr = el.getAttribute('href');
    if (attr)
        return attr;

    // snabbdom stores href as a custom property on Markdown span wrappers, not as an attribute.
    const prop = (el as HTMLElement & { href?: unknown }).href;
    if (typeof prop === 'string' && prop)
        return prop;

    return null;
}

function parseRange(startStr: string | undefined, endStr: string | undefined): { start: number; end: number } | null {
    // Number('') is zero; reject empty offsets before conversion.
    if (!startStr || !endStr)
        return null;

    const start = Number(startStr);
    const end = Number(endStr);
    if (!Number.isFinite(start) || !Number.isFinite(end))
        return null;

    return { start, end };
}

// Wikilinks keep the raw `[[target|alias]]` as DOM text so source offsets and
// editing stay exact, but "unlink" must leave the rendered label behind.
function wikiVisibleText(raw: string, target: string): string {
    const inner = raw.startsWith('[[') && raw.endsWith(']]') ? raw.slice(2, -2) : raw;
    const pipe = inner.indexOf('|');
    const alias = pipe === -1 ? '' : inner.slice(pipe + 1);

    return alias.trim() ? alias : target;
}

export function getLinkInfo(el: HTMLElement): IExtractedLinkInfo | null {
    const raw = el.dataset.raw;
    if (!raw)
        return null;

    const wikiTarget = el.dataset.wikiTarget;

    return {
        href: readHref(el),
        raw,
        text: wikiTarget !== undefined ? wikiVisibleText(raw, wikiTarget) : (el.textContent ?? ''),
        range: parseRange(el.dataset.start, el.dataset.end),
        ...(wikiTarget !== undefined ? { wikiTarget } : {}),
    };
}
