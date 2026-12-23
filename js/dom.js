// Small page helpers.

export const $ = (selector) => document.querySelector(selector);
export const $$ = (selector) => [...document.querySelectorAll(selector)];

/** Mark one button of a group as the chosen one. */
export function press(buttons, chosen) {
  for (const b of buttons) b.setAttribute('aria-pressed', String(b === chosen));
}

/** Set a field without disturbing the cursor if it already has that value. */
export function setValue(field, value) {
  if (field.value !== String(value)) field.value = value;
}

export function make(tag, props = {}, ...children) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
}
