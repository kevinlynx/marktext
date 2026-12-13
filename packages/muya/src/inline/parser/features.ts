import type { IInlineFeatures } from './types';

const DEFAULT_FEATURES: Readonly<IInlineFeatures> = {
    cjkEmphasis: true,
    superSubScript: true,
    footnote: false,
    texMathDollars: true,
    texMathGfm: false,
    texMathSingleBackslash: false,
    texMathDoubleBackslash: false,
    highlightSyntax: false,
    inlineDiff: false,
    // Off in the standalone engine so CommonMark/GFM input keeps literal
    // `[[…]]`; the desktop app enables it through its preferences.
    wikiLinkSyntax: false,
};

export function resolveInlineFeatures(options: Partial<IInlineFeatures> = {}): IInlineFeatures {
    return { ...DEFAULT_FEATURES, ...options };
}
