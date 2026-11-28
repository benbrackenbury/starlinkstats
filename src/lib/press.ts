import type { MouseEvent } from "react";

export function pressProps<T extends Element>(
  action: (event: MouseEvent<T>) => void,
) {
  return {
    onClick: (event: MouseEvent<T>) => {
      if (event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
        return;
      }
      action(event);
    },
  };
}
