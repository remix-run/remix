import * as select from "@remix-run/ui/select";
import { clientEntry, css, unsafeHTML } from "remix/component";
import type { Handle } from "remix/component";

export type InstallTabsPanel = {
  value: string;
  label: string;
  // Highlighted code block HTML for this package manager's script.
  html: string;
};

export const InstallTabs = clientEntry(
  import.meta.url,
  function InstallTabs(handle: Handle<{ panels: InstallTabsPanel[] }>) {
    let selected = handle.props.panels[0]?.value;

    return () => {
      let { panels } = handle.props;

      return (
        <div
          class="docs-code-tabs"
          mix={css({
            position: "relative",
            margin: "var(--rmx-space-lg) 0",
          })}
        >
          <div
            mix={css({
              display: "flex",
              alignItems: "center",
              border: "var(--rmx-space-px) solid var(--rmx-color-border-subtle)",
              borderRadius: "var(--rmx-radius-md) var(--rmx-radius-md) 0 0",
              background: "var(--rmx-surface-lvl2)",
            })}
          >
            <select.Context defaultLabel={panels[0]?.label} defaultValue={panels[0]?.value}>
              <button
                type="button"
                aria-label="Package manager"
                mix={[
                  select.trigger(),
                  select.onSelectChange((event) => {
                    selected = event.value ?? selected;
                    handle.update();
                  }),
                  css({
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "var(--rmx-space-xs)",
                    padding: "calc(var(--rmx-space-sm) + var(--rmx-space-xs)) var(--rmx-space-lg)",
                    border: 0,
                    // Follows the frame's rounded top-left corner so the focus ring isn't clipped.
                    borderRadius: "calc(var(--rmx-radius-md) - 1px) 0 0 0",
                    background: "none",
                    color: "var(--rmx-color-text-secondary)",
                    fontFamily: "var(--rmx-font-family-mono)",
                    fontSize: "var(--rmx-font-size-sm)",
                    lineHeight: 1.4,
                    cursor: "pointer",
                    "&:hover": {
                      background: activeBackground,
                      color: "var(--rmx-color-text-primary)",
                    },
                    "&:focus-visible": {
                      outline: "2px solid currentColor",
                      outlineOffset: "-2px",
                    },
                  }),
                ]}
              >
                <SelectedLabel />
                <ChevronDownIcon />
              </button>
              <select.Portal>
                <select.PopoverContext>
                  <div
                    mix={[
                      select.popover(),
                      css({
                        margin: 0,
                        padding: 0,
                        overflow: "clip",
                        minWidth: "8rem",
                        border: "1px solid var(--rmx-color-border-subtle)",
                        borderRadius: "var(--rmx-radius-md)",
                        background: "var(--rmx-surface-lvl2)",
                        color: "var(--rmx-color-text-primary)",
                        boxShadow: "0 12px 32px #00000024",
                        fontSize: "var(--rmx-font-size-sm)",
                        opacity: 1,
                        transition: "opacity 140ms ease",
                        '&[data-state="closed"]': { opacity: 0 },
                        "@starting-style": { opacity: 0 },
                        "@media (prefers-reduced-motion: reduce)": {
                          transition: "none",
                        },
                      }),
                    ]}
                  >
                    <div
                      aria-label="Package managers"
                      mix={[
                        select.list(),
                        css({
                          display: "grid",
                          outline: 0,
                        }),
                      ]}
                    >
                      {panels.map((panel) => (
                        <div
                          key={panel.value}
                          mix={[
                            select.option({ label: panel.label, value: panel.value }),
                            css({
                              // The menu opens over the trigger, so match its inline padding to keep the label in place.
                              // Same padding as the trigger, so the selected option covers the trigger exactly.
                              padding: "var(--rmx-space-sm) var(--rmx-space-md)",
                              cursor: "default",
                              '&[data-highlighted="true"]': {
                                background: activeBackground,
                              },
                              '&[aria-selected="true"]': {
                                fontWeight: 600,
                              },
                            }),
                          ]}
                        >
                          {panel.label}
                        </div>
                      ))}
                    </div>
                  </div>
                </select.PopoverContext>
              </select.Portal>
            </select.Context>
          </div>
          {panels.map((panel) => (
            <div
              key={panel.value}
              class="docs-code-tabs-panel"
              hidden={panel.value !== selected}
              innerHTML={unsafeHTML(panel.html)}
            />
          ))}
        </div>
      );
    };
  },
);

function SelectedLabel(handle: Handle) {
  let context = handle.context.get(select.Context);
  return () => <span>{context.displayedLabel}</span>;
}

function ChevronDownIcon() {
  return () => (
    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24">
      <path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" />
    </svg>
  );
}

// Strong enough to read against the header and menu surfaces in light and dark mode.
const activeBackground = "color-mix(in srgb, var(--rmx-color-text-primary) 14%, transparent)";
