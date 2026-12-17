import { useEffect, type RefObject } from 'react'
import { ESCAPE_PRIORITY, useEscapeLayer } from '../hooks/useEscapeLayer'
import { isEditableTarget } from '../utils/editableTarget'

export function shouldYieldFlowKey(event: KeyboardEvent): boolean {
  return (
    event.defaultPrevented ||
    event.altKey ||
    event.isComposing ||
    event.keyCode === 229 ||
    isEditableTarget(event) ||
    (event.target instanceof Element && !!event.target.closest('[contenteditable=true],[role=textbox]')) ||
    !!document.querySelector('[role=dialog][aria-modal=true],[role=menu][data-state=open]')
  )
}

export function useFlowDismissal(
  container: RefObject<HTMLElement>,
  open: boolean,
  dismiss: () => void,
  onEscape = dismiss,
) {
  useEscapeLayer(open, (event) => {
    if (shouldYieldFlowKey(event)) return 'yield'
    onEscape()
  }, ESCAPE_PRIORITY.flyout)
  useEffect(() => {
    if (!open) return
    const leave = (event: FocusEvent | PointerEvent) => {
      if (event.target instanceof Node && !container.current?.contains(event.target)) dismiss()
    }
    document.addEventListener('pointerdown', leave)
    document.addEventListener('focusin', leave)
    return () => {
      document.removeEventListener('pointerdown', leave)
      document.removeEventListener('focusin', leave)
    }
  }, [container, dismiss, open])
}
