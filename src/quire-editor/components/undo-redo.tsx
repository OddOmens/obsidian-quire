// The part of Quire's undo/redo buttons the editor uses: the controls it
// reports. In Obsidian, undo and redo are the editor's own ⌘Z and ⌘⇧Z.

export type HistoryControls = {
  undo: () => void
  redo: () => void
  canUndo: boolean
  canRedo: boolean
}
