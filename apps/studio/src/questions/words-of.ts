type Inline = { readonly kind?: string; readonly value?: string; readonly textAlternative?: string };
type Block = { readonly kind?: string; readonly inlines?: readonly Inline[]; readonly textAlternative?: string };

/**
 * A question's words in one line, for a list: the text as written, and an equation as its description ("a cart of mass m moves at v"), never dropped and never left as markup.
 * An equation with no description is a gap, not a hole in the sentence.
 */
export function wordsOf(stem: { readonly blocks?: readonly unknown[] } | undefined): string {
  const blocks = (stem?.blocks ?? []) as readonly Block[];
  return blocks
    .map((block) => (block.kind === 'PARAGRAPH' ? (block.inlines ?? []).map((inline) => (inline.kind === 'TEXT' ? (inline.value ?? '') : (inline.textAlternative ?? ' … '))).join('') : (block.textAlternative ?? ' … ')))
    .join(' ')
    .replace(/\s+/gu, ' ')
    .trim();
}
