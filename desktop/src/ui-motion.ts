// Pure rules behind the folding menu groups and the ring-shaped ticker strip, shared with web/app.js and web/tape.js.

/** Groups the user pinned open, and groups the user folded although they hold the current page. */
export type NavFold = { pinned: ReadonlySet<string>; folded: ReadonlySet<string> };

/** Open without the pointer over it: pinned, or holding the current page and not folded by hand. */
export function groupOpen(fold: NavFold, group: string, current: string | undefined): boolean {
  return fold.pinned.has(group) || (current === group && !fold.folded.has(group));
}

/** A click on a group header folds an open group and pins a closed one. */
export function toggleGroup(fold: NavFold, group: string, current: string | undefined): NavFold {
  const pinned = new Set(fold.pinned), folded = new Set(fold.folded);
  if (groupOpen(fold, group, current)) {
    pinned.delete(group);
    if (current === group) folded.add(group);
  } else {
    pinned.add(group);
    folded.delete(group);
  }
  return { pinned, folded };
}

/** Moving to a page opens its group again, even if it was folded by hand earlier. */
export function visitGroup(fold: NavFold, group: string | undefined): NavFold {
  if (!group || !fold.folded.has(group)) return fold;
  const folded = new Set(fold.folded);
  folded.delete(group);
  return { pinned: fold.pinned, folded };
}

/** Copies of one run needed so the strip never shows an empty end: the visible width plus one run, at least two. */
export function tapeCopies(strip: number, run: number): number {
  return run > 0 ? Math.max(2, Math.ceil(strip / run) + 1) : 2;
}

/** Offset of the strip within one run, so the item after the last one is always the first one again. */
export function tapeOffset(offset: number, run: number): number {
  return run > 0 ? ((offset % run) + run) % run : 0;
}
