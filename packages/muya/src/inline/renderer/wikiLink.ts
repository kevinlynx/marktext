import type { WikiLinkToken } from '../model/types';
import type Renderer from './index';
import type { ISyntaxRenderOptions } from './types';
import { CLASS_NAMES } from '../../config';
import { sanitizeHyperlink } from '../../utils/url';
import { wikiLinkHref } from '../../utils/wikiLink';
import { sourceDataset } from './linkData';

export default function wikiLink(
    this: Renderer,
    { h, cursor, block, token, outerClass }: ISyntaxRenderOptions & { token: WikiLinkToken },
) {
    const className = this.getClassName(outerClass, block, token, cursor);
    const markerClass = `${className}.${CLASS_NAMES.MU_REMOVE}`;
    const parts = [
        h(`span.${markerClass}`, token.raw.slice(0, 2)),
    ];

    if (token.alias) {
        // The alias is the only preview-visible part; the target and its `|`
        // separator stay in the DOM (hidden) so source offsets and editing of
        // the whole `[[target|alias]]` span keep working.
        parts.push(h(`span.${markerClass}`, token.target));
        parts.push(h(`span.${markerClass}`, '|'));
        parts.push(h('span', token.alias));
    }
    else {
        parts.push(h('span', token.target));
    }

    parts.push(h(`span.${markerClass}`, ']]'));

    return [
        h(
            `span.${CLASS_NAMES.MU_INLINE_RULE}.${CLASS_NAMES.MU_LINK}.${CLASS_NAMES.MU_WIKI_LINK}`,
            {
                props: { href: sanitizeHyperlink(wikiLinkHref(token.target)) },
                dataset: sourceDataset(token),
                // `attrs`, not `dataset`: this survives HTML serialization too.
                attrs: { 'data-wiki-target': token.target },
            },
            parts,
        ),
    ];
}
