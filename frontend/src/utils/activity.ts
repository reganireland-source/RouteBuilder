/**
 * activity — "is the app waiting on the server?", in one place.
 *
 * Every request in api/client.ts goes through trackedFetch(), which counts requests that are still
 * out. useBusy() turns that count into a yes/no the screen can show, so any slow action (a slice, a
 * search, a save, an import) gets the same "working" signal without each button wiring its own.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

// How many requests are out right now. The snapshot React reads is just this number.
let inFlight = 0
const listeners = new Set<() => void>()
const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb) } }
const snapshot = () => inFlight
function bump(by: number) {
  inFlight += by
  listeners.forEach(cb => cb())
}

// Reads the app makes on its own, on a timer or to keep a status light up to date: the footer's health and feed checks, the ship and hazard
// feeds, the sign-in check, and the progress of an enrichment run, an import or the sample data. Nobody asked for these, so a slow one must
// never blur the page. (Only reads: anything that writes is always a person's action.)
const BACKGROUND_READS = [
  /\/api\/health(\/|\?|$)/, /\/api\/ships/, /\/api\/hazards/, /\/api\/auth\//,
  /\/api\/forecast\/enrichment\/status/, /\/api\/forecast\/import\/jobs\//, /\/api\/forecast\/sample-data/,
]

// The address of a request given as a URL object or a Request object.
function urlOf(input: URL | Request): string {
  return input instanceof URL ? input.href : input.url
}

/** True for a request the app makes by itself (see BACKGROUND_READS). */
export function isBackgroundRead(input: RequestInfo | URL, init?: RequestInit): boolean {
  if ((init?.method ?? 'GET').toUpperCase() !== 'GET') return false
  const url = typeof input === 'string' ? input : urlOf(input)
  return BACKGROUND_READS.some(re => re.test(url))
}

/** Same as fetch(), but counted while it is waiting for the server, so a slow one can show the veil. Background reads are not counted. */
export function trackedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (isBackgroundRead(input, init)) return fetch(input, init)
  bump(1)
  return fetch(input, init).finally(() => bump(-1))
}

// A fast request should not flash the indicator, so it only appears after SHOW_AFTER ms. Once it
// is up it stays at least STAY_FOR ms, otherwise a request that ends just after it appears would
// make it blink.
const SHOW_AFTER = 350
const STAY_FOR = 500

// Is the user typing into a text box right now? That is "live filtering": every keystroke may start
// a lookup, and blurring the page while they type would hide the very box they are typing in. So
// while a text field has focus we stay quiet. The moment they pick a result, press a button or
// choose from a dropdown, focus leaves the text field and the veil is allowed again.
// (Dropdowns, checkboxes and sliders do not count as typing, only fields you type words into.)
const TEXT_TYPES = new Set(['', 'text', 'search', 'number', 'email', 'url', 'tel', 'password'])
function isTextEntry(el: Element | null): boolean {
  if (el instanceof HTMLTextAreaElement) return true
  if (el instanceof HTMLInputElement) return TEXT_TYPES.has(el.type)
  return el instanceof HTMLElement && el.isContentEditable
}
let typing = false
const typingListeners = new Set<() => void>()
function readFocus() {
  // On focusout the next element has not taken focus yet, so look one tick later.
  setTimeout(() => {
    const now = isTextEntry(document.activeElement)
    if (now !== typing) { typing = now; typingListeners.forEach(cb => cb()) }
  }, 0)
}
const subscribeTyping = (cb: () => void) => {
  if (typingListeners.size === 0) {
    document.addEventListener('focusin', readFocus)
    document.addEventListener('focusout', readFocus)
  }
  typingListeners.add(cb)
  return () => {
    typingListeners.delete(cb)
    if (typingListeners.size === 0) {
      document.removeEventListener('focusin', readFocus)
      document.removeEventListener('focusout', readFocus)
    }
  }
}

/** True while requests have been out for a noticeable time, and the user is not typing. */
export function useBusy(): boolean {
  const count = useSyncExternalStore(subscribe, snapshot, snapshot)
  const isTyping = useSyncExternalStore(subscribeTyping, () => typing, () => false)
  const [shown, setShown] = useState(false)
  const since = useRef(0)                      // when the indicator came up
  useEffect(() => {
    if (count > 0) {
      const id = setTimeout(() => { since.current = Date.now(); setShown(true) }, SHOW_AFTER)
      return () => clearTimeout(id)
    }
    // Nothing is out any more. Hide it, but not before it has been up for STAY_FOR.
    const wait = Math.max(0, STAY_FOR - (Date.now() - since.current))
    const id = setTimeout(() => setShown(false), wait)
    return () => clearTimeout(id)
  }, [count > 0])                              // eslint-disable-line react-hooks/exhaustive-deps
  return shown && !isTyping
}
