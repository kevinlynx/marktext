// @vitest-environment happy-dom

import type { WikiLinkToken } from '../model/types';
import { describe, expect, it } from 'vitest';
import { getClipBoardHtml } from '../../utils/marked/getClipboardHtml';
import { getHighlightHtml } from '../../utils/marked/getHighlightHtml';
import { tokenizer } from '../lexer';
import { generator } from '../serialization';

function types(src: string, wikiLinkSyntax = true) {
    return tokenizer(src, { profile: 'inline', options: { wikiLinkSyntax } })
        .map(token => token.type);
}

function first(src: string) {
    return tokenizer(src, { profile: 'inline', options: { wikiLinkSyntax: true } })[0] as WikiLinkToken;
}

describe('obsidian wikilinks — editor lexer', () => {
    it('parses `[[target]]`', () => {
        const token = first('[[Note]]');
        expect(token.type).toBe('wiki_link');
        expect(token.target).toBe('Note');
        expect(token.alias).toBe('');
    });

    it('parses `[[target|alias]]`', () => {
        const token = first('[[My Note|the alias]]');
        expect(token.target).toBe('My Note');
        expect(token.alias).toBe('the alias');
    });

    it('keeps heading and block fragments inside the target', () => {
        expect(first('[[Note#Heading]]').target).toBe('Note#Heading');
        expect(first('[[Note#^abc123]]').target).toBe('Note#^abc123');
        expect(first('[[#Heading]]').target).toBe('#Heading');
    });

    it('accepts paths in the target', () => {
        expect(first('[[folder/deeper/Note]]').target).toBe('folder/deeper/Note');
    });

    it('sits between text tokens', () => {
        expect(types('See [[Note]] now')).toEqual(['text', 'wiki_link', 'text']);
    });

    it('keeps the brackets literal when the syntax is off', () => {
        expect(types('[[Note]] and [[Note|Alias]]', false)).not.toContain('wiki_link');
    });

    it('does not match malformed links', () => {
        for (const src of ['[[]]', '[[Note]', '[[Note|]]', '[[No[te]]']) {
            expect(types(src)).not.toContain('wiki_link');
        }
    });

    it('does not match across a line break', () => {
        expect(types('[[No\nte]]')).not.toContain('wiki_link');
    });

    it('does not claim escapes or code spans', () => {
        expect(types('\\[[Note]]')).not.toContain('wiki_link');
        expect(types('`[[Note]]`')).toEqual(['inline_code']);
    });

    it('round-trips the source through the generator', () => {
        for (const src of ['[[Note]]', 'a [[Note|Alias]] b', '[[Note#Heading]]', '[[]]']) {
            expect(generator(tokenizer(src, { profile: 'inline', options: { wikiLinkSyntax: true } }))).toBe(src);
        }
    });
});

describe('obsidian wikilinks — HTML export', () => {
    it('renders an anchor with the resolved `.md` destination', () => {
        expect(getHighlightHtml('[[Note]]', { wikiLinkSyntax: true })).toBe(
            '<p><a class="mu-wikilink" href="Note.md">Note</a></p>\n',
        );
    });

    it('renders the alias as the anchor text', () => {
        expect(getHighlightHtml('[[Note|Alias]]', { wikiLinkSyntax: true })).toBe(
            '<p><a class="mu-wikilink" href="Note.md">Alias</a></p>\n',
        );
    });

    it('encodes spaces and keeps the fragment', () => {
        expect(getHighlightHtml('[[My Note#Some Heading]]', { wikiLinkSyntax: true })).toBe(
            '<p><a class="mu-wikilink" href="My%20Note.md#Some%20Heading">My Note#Some Heading</a></p>\n',
        );
    });

    it('leaves an existing extension alone', () => {
        expect(getHighlightHtml('[[Note.markdown]]', { wikiLinkSyntax: true })).toBe(
            '<p><a class="mu-wikilink" href="Note.markdown">Note.markdown</a></p>\n',
        );
    });

    it('keeps the brackets literal when disabled', () => {
        expect(getHighlightHtml('[[Note]]', { wikiLinkSyntax: false })).toBe('<p>[[Note]]</p>\n');
    });

    it('applies to clipboard HTML too', () => {
        expect(getClipBoardHtml('[[Note|Alias]]', { wikiLinkSyntax: true })).toBe(
            '<p><a class="mu-wikilink" href="Note.md">Alias</a></p>\n',
        );
    });
});
