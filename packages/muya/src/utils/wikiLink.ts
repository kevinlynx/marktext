// Obsidian wikilink target (`note`, `folder/note#heading`, `#heading`) mapped
// to the href rendered in the editor and in exported HTML. The extension is
// appended only for note targets; the untouched target travels separately to
// the host, which resolves it against the document directory.
export function wikiLinkHref(target: string): string {
    const hashIndex = target.indexOf('#');
    const pathPart = (hashIndex === -1 ? target : target.slice(0, hashIndex)).trim();
    const anchor = hashIndex === -1 ? '' : target.slice(hashIndex + 1).trim();

    if (!pathPart)
        return anchor ? `#${encodeURI(anchor)}` : '';

    const withExtension = /\.[^./\\]+$/.test(pathPart) ? pathPart : `${pathPart}.md`;
    return `${encodeURI(withExtension)}${anchor ? `#${encodeURI(anchor)}` : ''}`;
}
