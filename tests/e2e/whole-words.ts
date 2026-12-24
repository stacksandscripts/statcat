import type { Page } from '@playwright/test';

/**
 * The words in the page's tables that are drawn over two lines, each with its
 * column, such as `Type: candles`. A line may break between words, or after a
 * hyphen or a slash; not inside a word.
 */
export async function splitWords(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const split = new Set<string>();
    for (const cell of document.querySelectorAll<HTMLElement>('main table .cell-value')) {
      if (!cell.checkVisibility()) continue;
      const texts = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const text = texts.currentNode;
        for (const word of (text.nodeValue ?? '').matchAll(/[\p{L}\p{N}$.,'’]+/gu)) {
          const range = document.createRange();
          range.setStart(text, word.index);
          range.setEnd(text, word.index + word[0].length);
          const lines = new Set(
            Array.from(range.getClientRects())
              .filter((box) => box.width > 0.5)
              .map((box) => Math.round(box.top)),
          );
          if (lines.size > 1) split.add(`${cell.closest('td')?.dataset.label}: ${word[0]}`);
        }
      }
    }
    return [...split];
  });
}
