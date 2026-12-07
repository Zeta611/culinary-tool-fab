const apple = () =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.userAgent);

/** The shortcut modifier as this platform names it: ⌘ on Apple devices, Ctrl elsewhere. */
export const modKey = () => (apple() ? '⌘' : 'Ctrl');

/** A modifier shortcut as this platform writes it: ⇧⌘Z on Apple devices, Ctrl+Shift+Z elsewhere. */
export function shortcut(key: string, { shift = false } = {}) {
  if (apple()) return `${shift ? '⇧' : ''}⌘${key === 'Enter' ? '↵' : key}`;
  return `Ctrl+${shift ? 'Shift+' : ''}${key}`;
}
