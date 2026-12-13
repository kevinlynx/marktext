import type { MarkedExtension } from 'marked';
import { escapeHTML } from '../../index';
import { wikiLinkHref } from '../../wikiLink';

const WIKI_LINK_RULE = /^\[\[([^[\]\n|]+)(?:\|([^[\]\n]+))?\]\]/;
const WIKI_LINK_START = /\[\[/;

interface IWikiLinkToken {
    type: 'wiki_link';
    raw: string;
    target: string;
    alias: string;
}

export default function wikiLinkExtension(): MarkedExtension {
    return {
        extensions: [
            {
                name: 'wiki_link',
                level: 'inline',
                start(src: string) {
                    const match = WIKI_LINK_START.exec(src);
                    return match ? match.index : undefined;
                },
                tokenizer(src: string): IWikiLinkToken | undefined {
                    const match = WIKI_LINK_RULE.exec(src);
                    if (!match)
                        return;

                    return {
                        type: 'wiki_link',
                        raw: match[0],
                        target: match[1],
                        alias: match[2] ?? '',
                    };
                },
                renderer(token) {
                    const { target, alias } = token as IWikiLinkToken;
                    const text = (alias || target).trim();
                    return `<a class="mu-wikilink" href="${escapeHTML(wikiLinkHref(target))}">${escapeHTML(text)}</a>`;
                },
            },
        ],
    };
}
