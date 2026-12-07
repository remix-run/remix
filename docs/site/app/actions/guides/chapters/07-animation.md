---
title: Animation
description: The CSS-first animation model and Remix component helpers for motion that respects rendering state.
---

Motion in a Remix app starts in CSS. Styles from `css(...)` in
[`remix/component`](/api/component/) handle hover, focus, and other browser-owned
states. When motion depends on what a component renders, such as a node entering, leaving, or moving
in a keyed list, the [mixins](/interactivity/#the-mix-prop) and timing helpers in
[`@remix-run/ui/animation`](/api/ui/animation/) take over.

[`@remix-run/ui`](/api/ui/) is currently unstable and versioned independently. It
is not available through the `remix` package, so install it separately:

```sh
npm i remix @remix-run/ui
```

## CSS-first visual states {#css-first-visual-states}

Start with CSS when the browser already owns the state. Hover, focus, active, checked, open, selected, and reduced-motion states do not need JavaScript state unless your render output also depends on them.

```tsx filename=app/ui/pressable-card.tsx
import { css } from "remix/component";
import type { Handle, RemixNode } from "remix/component";

export function PressableCard(handle: Handle<{ children: RemixNode }>) {
  return () => (
    <button
      mix={css({
        border: "1px solid #d6d6d6",
        borderRadius: "16px",
        background: "white",
        cursor: "pointer",
        font: "inherit",
        padding: "1rem",
        transition: "transform 160ms ease, box-shadow 160ms ease",
        "&:hover, &:focus-visible": {
          boxShadow: "0 12px 32px rgba(15, 17, 21, 0.14)",
          transform: "translateY(-2px)",
        },
        "&:active": {
          transform: "translateY(0)",
        },
        "@media (prefers-reduced-motion: reduce)": {
          transition: "none",
        },
      })}
      type="button"
    >
      {handle.props.children}
    </button>
  );
}
```

Use the animation helpers from [`@remix-run/ui/animation`](/api/ui/animation/) when the motion depends on rendering state, such as a node entering, a node exiting, a keyed item moving, or an event that needs an interruptible animation.

This example tracks a pressed state with [`onPressStart` and `onPressEnd`](/api/ui/press/) from `@remix-run/ui/press`. `onPressStart` and `onPressEnd` fire for mouse, touch, pen, and Enter or Space presses, and `onPressEnd` also fires when the press is cancelled by moving off the element, a scroll, Escape, or losing focus. These mixins leave activation on the native click. Add `fastClick()` from `@remix-run/ui/fast-click` separately when early mouse activation is wanted. CSS `:active` can't show a keyboard press.

::frame{src="/examples/07-animation/press-state/"}

## Entrance and exit animations {#entrance-and-exit-animations}

These mixins attach to host nodes, the DOM elements such as `<p>` or `<li>` that a component renders, not to components themselves. `animateEntrance(...)` runs when a host node is inserted. `animateExit(...)` lets a removed node stay in the DOM until its exit animation finishes.

```tsx filename=app/ui/public/notice.tsx
import { clientEntry, css, on } from "remix/component";
import { animateEntrance, animateExit, spring } from "@remix-run/ui/animation";
import type { Handle } from "remix/component";

export const Notice = clientEntry(import.meta.url, function Notice(handle: Handle) {
  let visible = true;

  return () => (
    <div>
      <button
        mix={[
          on("click", () => {
            visible = !visible;
            handle.update();
          }),
        ]}
        type="button"
      >
        Toggle notice
      </button>
      {visible && (
        <p
          key="notice"
          mix={[
            animateEntrance({
              opacity: 0,
              transform: "translateY(8px)",
              ...spring("snappy"),
            }),
            animateExit({
              opacity: 0,
              transform: "translateY(-8px)",
              ...spring("snappy"),
            }),
            css({
              borderRadius: "12px",
              background: "#ecfdf5",
              color: "#065f46",
              padding: "0.75rem 1rem",
            }),
          ]}
        >
          Settings saved.
        </p>
      )}
    </div>
  );
});
```

Keep keys stable when toggling between related elements. A stable key tells Remix which node is entering, exiting, or being replaced.

Pass `true` for the default opacity animation or `false` to disable a mixin without changing the surrounding `mix` array. `animateEntrance({ initial: false })` skips the first insertion for a key but still animates later insertions. If the same keyed element returns before its exit finishes, Remix reclaims that DOM node and animates it back toward its rendered styles.

::frame{src="/examples/07-animation/notice-presence/"}

## Layout animations {#layout-animations}

`animateLayout(...)` measures a host node before and after a render, then animates the visual delta. Use it for sorted lists, expanding cards, and elements that move because layout changed.

```tsx filename=app/ui/public/reorder-list.tsx
import { clientEntry, css, on } from "remix/component";
import { animateLayout, spring } from "@remix-run/ui/animation";
import type { Handle } from "remix/component";

const initialItems = ["Design", "Build", "Review"];

export const ReorderList = clientEntry(import.meta.url, function ReorderList(handle: Handle) {
  let items = initialItems;

  return () => (
    <div>
      <button
        mix={[
          on("click", () => {
            items = [...items].reverse();
            handle.update();
          }),
        ]}
        type="button"
      >
        Reverse
      </button>
      <ul
        mix={css({
          display: "grid",
          gap: "0.5rem",
          listStyle: "none",
          padding: 0,
        })}
      >
        {items.map((item) => (
          <li
            key={item}
            mix={[
              animateLayout({ ...spring("bouncy") }),
              css({
                border: "1px solid #d6d6d6",
                borderRadius: "10px",
                padding: "0.7rem 1rem",
              }),
            ]}
          >
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
});
```

`key` is not optional for layout animation in lists. Without stable keys, the runtime cannot know whether an item moved or a different item replaced it.

Layout animation includes size projection by default, which animates a change in size by scaling the element with a transform. Pass `size: false` when only position should animate and scaling the element's contents would look wrong.

::frame{src="/examples/07-animation/reordering/"}

## Springs, tweens, and easing {#springs-tweens-and-easing}

`spring()` returns an iterator decorated for CSS transitions and the [Web Animations API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Animations_API) (WAAPI), the browser API behind `element.animate()`. Stringify it in CSS, spread it into animation options, or iterate it for custom JavaScript animation.

```tsx filename=app/ui/public/bouncy-switch.tsx
import { clientEntry, css, on } from "remix/component";
import { spring } from "@remix-run/ui/animation";
import type { Handle } from "remix/component";

export const BouncySwitch = clientEntry(import.meta.url, function BouncySwitch(handle: Handle) {
  let enabled = true;

  return () => (
    <button
      aria-pressed={enabled}
      mix={[
        on("click", () => {
          enabled = !enabled;
          handle.update();
        }),
        css({
          border: 0,
          borderRadius: "999px",
          background: "#ff6b35",
          cursor: "pointer",
          padding: "0.25rem",
          width: "5rem",
        }),
      ]}
      type="button"
    >
      <span
        mix={css({
          display: "block",
          width: "2rem",
          height: "2rem",
          borderRadius: "50%",
          background: "white",
          transition: spring.transition("transform", "bouncy"),
        })}
        style={{
          transform: enabled ? "translateX(2.25rem)" : "translateX(0)",
        }}
      />
    </button>
  );
});
```

Use `tween(...)` when you need a time-based value loop rather than CSS or WAAPI timing.

```ts filename=app/ui/public/count-up.ts
import { easings, tween } from "@remix-run/ui/animation";

export function countUp(from: number, to: number, onValue: (value: number) => void) {
  let animation = tween({ from, to, duration: 300, curve: easings.easeOut });
  animation.next();

  function tick(timestamp: number) {
    let result = animation.next(timestamp);
    onValue(result.value);

    if (!result.done) {
      requestAnimationFrame(tick);
    }
  }

  requestAnimationFrame(tick);
}
```

Prefer CSS transitions and animation mixins for ordinary UI. Use `tween` for canvas, custom counters, or values that are not CSS properties.

Pass `velocity` to continue the momentum of a gesture when the animation takes over. A spring's progress runs from 0 to 1, so `velocity` is measured in progress per second. Divide the gesture's speed toward the target, in pixels per second, by the remaining distance in pixels. A positive value starts faster and overshoots more. A negative value starts slower, and a large one moves away from the target first:

```ts
// After a drag release, with speed in pixels per second toward the target
let velocity = releaseSpeed / distanceToTarget;
card.style.transition = `transform ${spring("bouncy", { velocity })}`;
card.style.transform = "translateX(0)";
```

The demo below releases a dragged dot with the velocity of the drag.

::frame{src="/examples/07-animation/spring-drag-release/"}

::frame{src="/examples/07-animation/bouncy-switch/"}

## Interruptible interactions {#interruptible-interactions}

Event handlers receive an [`AbortSignal`](https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal) that aborts when the same event fires again or the element is removed, and animation mixins cancel or replace in-flight work when the DOM changes again. If a user toggles a notice twice quickly, the notice animates back toward its rendered styles from wherever its exit had reached, instead of finishing the exit first.

For custom imperative animations, keep the current animation in [setup scope](/rendering-ui/#handle-props-setup-render-and-updates) and cancel it before starting the next one:

```tsx filename=app/ui/public/ripple-button.tsx
import { clientEntry, css, on, ref } from "remix/component";
import { spring } from "@remix-run/ui/animation";
import type { Handle } from "remix/component";

export const RippleButton = clientEntry(import.meta.url, function RippleButton(_handle: Handle) {
  let node: HTMLButtonElement;
  let currentAnimation: Animation | undefined;

  return () => (
    <button
      mix={[
        ref((element) => (node = element)),
        on("pointerdown", () => {
          currentAnimation?.cancel();
          currentAnimation = node.animate(
            [{ transform: "scale(0.96)" }, { transform: "scale(1)" }],
            { ...spring("snappy") },
          );
        }),
        css({
          border: 0,
          borderRadius: "999px",
          background: "#9911ff",
          color: "white",
          cursor: "pointer",
          font: "inherit",
          fontWeight: "700",
          padding: "0.8rem 1.1rem",
        }),
      ]}
      type="button"
    >
      Press me
    </button>
  );
});
```

CSS transitions are also interruptible. Changing the target value while a transition is running makes the browser animate from the current visual state to the new one.

## Reduced-motion behavior {#reduced-motion-behavior}

The [`prefers-reduced-motion`](https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion) media query reports whether the user has asked their operating system to minimize motion. Respect it at the CSS boundary first. It works before JavaScript loads, applies to server-rendered frames, and covers static transitions.

```tsx filename=app/ui/motion-safe-panel.tsx
import { css } from "remix/component";
import type { Handle, RemixNode } from "remix/component";

export function MotionSafePanel(handle: Handle<{ children: RemixNode }>) {
  return () => (
    <section
      mix={css({
        opacity: 1,
        transform: "translateY(0)",
        transition: "opacity 180ms ease, transform 180ms ease",
        "@media (prefers-reduced-motion: reduce)": {
          transition: "none",
          transform: "none",
        },
      })}
    >
      {handle.props.children}
    </section>
  );
}
```

For JavaScript-driven motion, check the same media query before starting work:

```ts filename=app/ui/public/motion.ts
export function prefersReducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
```

[`@remix-run/ui/animation`](/api/ui/animation/) exports the same check as `prefersReducedMotion()`. It also returns `false` when `matchMedia` is unavailable, so it is safe to call during server rendering.

Reduced motion does not have to mean no feedback. Prefer shorter fades, instant layout changes, or non-motion state changes when movement is not essential.
