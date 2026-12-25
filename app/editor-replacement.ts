export type EditorReplacementGuard = {
  isEditing: () => boolean;
  isDirty: () => boolean;
  isBusy?: () => boolean;
  discard: () => void;
};

type ReplacementOptions = {
  hasPendingCommands: () => boolean;
  getGuard: () => EditorReplacementGuard | null;
  confirmDiscard: () => Promise<boolean>;
  onPending: () => void;
};

/** A replacement includes new drafts and reloading the current invoice. Read
 * live refs before discarding: a save or a rerender may occur during confirmation. */
export async function requestEditorReplacement(options: ReplacementOptions): Promise<boolean> {
  const blocked = () => {
    if (!options.hasPendingCommands() && !options.getGuard()?.isBusy?.()) return false;
    options.onPending();
    return true;
  };
  if (blocked()) return false;
  const guard = options.getGuard();
  if (!guard || (!guard.isEditing() && !guard.isDirty())) return true;
  if (guard.isDirty() && !await options.confirmDiscard()) return false;
  if (blocked()) return false;
  const current = options.getGuard();
  if (current && (current.isEditing() || current.isDirty())) current.discard();
  return true;
}
