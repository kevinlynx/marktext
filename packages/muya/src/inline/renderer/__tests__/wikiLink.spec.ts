// @vitest-environment happy-dom

import type Format from '../../../block/base/format';
import type Renderer from '../index';
import { describe, expect, it } from 'vitest';
import { CLASS_NAMES } from '../../../config';
import { getLinkInfo } from '../../../utils/getLinkInfo';
import { h, toHTML } from '../../../utils/snabbdom';
import { tokenizer } from '../../lexer';
import wikiLink from '../wikiLink';

function render(source: string, active = false) {
    const [token] = tokenizer(source, { options: { wikiLinkSyntax: true } });
    const renderer = {} as Renderer;
    renderer.getClassName = () => active ? CLASS_NAMES.MU_GRAY : CLASS_NAMES.MU_HIDE;
    const nodes = wikiLink.call(renderer, {
        h,
        token: token as never,
        cursor: {},
        block: { text: source } as Format,
    });
    const container = document.createElement('div');
    container.innerHTML = nodes.map(node => toHTML(node)).join('');
    return container;
}

describe('obsidian wikilink renderer', () => {
    it('keeps the DOM text equal to the raw source', () => {
        for (const source of ['[[Note]]', '[[My Note|Alias]]', '[[Note#Heading]]']) {
            expect(render(source).textContent).toBe(source);
        }
    });

    it('hides the syntax markers while the token is inactive', () => {
        const container = render('[[Note|Alias]]');
        const markers = container.querySelectorAll<HTMLElement>('.mu-remove');
        expect(Array.from(markers).map(node => node.textContent)).toEqual(['[[', 'Note', '|', ']]']);
        for (const marker of markers)
            expect(marker.classList.contains(CLASS_NAMES.MU_HIDE)).toBe(true);
    });

    it('renders the alias visibly and keeps the target in the hidden markers', () => {
        expect(render('[[My Note|the alias]]').textContent).toBe('[[My Note|the alias]]');
        const container = render('[[Note|Alias]]');
        const link = container.querySelector<HTMLElement>(`.${CLASS_NAMES.MU_WIKI_LINK}`)!;
        expect(getLinkInfo(link)).toMatchObject({
            href: 'Note.md',
            wikiTarget: 'Note',
            raw: '[[Note|Alias]]',
        });
    });

    it('exposes the resolved href and dataset on the link wrapper', () => {
        const link = render('[[My Note#Heading]]').querySelector<HTMLElement>(`.${CLASS_NAMES.MU_WIKI_LINK}`)!;
        expect(getLinkInfo(link)).toMatchObject({
            href: 'My%20Note.md#Heading',
            wikiTarget: 'My Note#Heading',
        });
    });

    it('reveals the markers in gray while active', () => {
        const markers = render('[[Note]]', true).querySelectorAll<HTMLElement>('.mu-remove');
        for (const marker of markers)
            expect(marker.classList.contains(CLASS_NAMES.MU_GRAY)).toBe(true);
    });

    it('renders a fragment-only link', () => {
        const link = render('[[#Heading]]').querySelector<HTMLElement>(`.${CLASS_NAMES.MU_WIKI_LINK}`)!;
        expect(getLinkInfo(link)).toMatchObject({ href: '#Heading', wikiTarget: '#Heading' });
    });
});
